//! Подключения PostgreSQL и MariaDB для десктопного обозревателя.
//! Пароль живёт только в параметрах команды и в уже открытом соединении.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use mysql_async::prelude::Queryable;
use mysql_async::{OptsBuilder, Params, Pool, SslOpts, TxOpts, Value};
use rustls::RootCertStore;
use serde::Deserialize;
use serde::Serialize;
use tauri::Manager;
use tokio::sync::Mutex;
use tokio_postgres::config::ChannelBinding;
use tokio_postgres::types::ToSql;
use tokio_postgres::{Client, NoTls, SimpleQueryMessage};
use tokio_postgres_rustls::MakeRustlsConnect;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const PAGE_LIMIT: usize = 100;
const EXEC_ROW_CAP: usize = 500;
const DATABASE_CAP: usize = 50;
const STATEMENT_CAP: usize = 200;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Dialect {
    Postgres,
    Maria,
}

pub struct DbState {
    slots: Mutex<HashMap<String, Slot>>,
    pg_tls: Arc<rustls::ClientConfig>,
}

struct Slot {
    dialect: Dialect,
    kind: SlotKind,
}

enum SlotKind {
    Pg(Arc<Mutex<Client>>),
    My(Pool),
}

impl DbState {
    pub fn new() -> Self {
        Self {
            slots: Mutex::new(HashMap::new()),
            pg_tls: Arc::new(pg_tls_config()),
        }
    }
}

fn pg_tls_config() -> rustls::ClientConfig {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DbConfig {
    engine: String,
    host: String,
    port: u16,
    user: String,
    password: String,
    database: String,
    ssl: bool,
}

#[derive(Debug, Deserialize)]
struct CellIn {
    column: String,
    #[serde(rename = "null")]
    is_null: bool,
    text: String,
}

#[derive(Debug, Deserialize)]
struct UpdateIn {
    pk: Vec<CellIn>,
    sets: Vec<CellIn>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApplyIn {
    id: String,
    config: DbConfig,
    database: String,
    schema: String,
    table: String,
    inserts: Vec<Vec<CellIn>>,
    updates: Vec<UpdateIn>,
    deletes: Vec<Vec<CellIn>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SchemaOut {
    name: String,
    tables: Vec<String>,
    views: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseOut {
    name: String,
    error: Option<String>,
    schemas: Vec<SchemaOut>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IntrospectOut {
    databases: Vec<DatabaseOut>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ColumnOut {
    name: String,
    data_type: String,
    nullable: bool,
    generated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TablePageOut {
    columns: Vec<ColumnOut>,
    pk: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    has_next: bool,
    page_size: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApplyOut {
    inserted: u64,
    updated: u64,
    deleted: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExecOut {
    columns: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    truncated: bool,
    affected: Option<u64>,
}

struct ColumnMeta {
    name: String,
    data_type: String,
    cast_type: String,
    nullable: bool,
    generated: bool,
}

#[derive(Debug)]
struct Planned {
    sql: String,
    params: Vec<Option<String>>,
}

fn error_detail(err: &dyn std::error::Error) -> String {
    let mut current = err;
    loop {
        let text = current.to_string();
        if !text.is_empty() && text != "db error" {
            return text;
        }
        match current.source() {
            Some(next) => current = next,
            None => return err.to_string(),
        }
    }
}

fn hide_password(password: &str, msg: String) -> String {
    if password.is_empty() {
        msg
    } else {
        msg.replace(password, "••••")
    }
}

fn scrub(password: &str, err: &dyn std::error::Error) -> String {
    hide_password(password, error_detail(err))
}

fn statement_failure(password: &str, sql: &str, params: &[Option<String>], err: &dyn std::error::Error) -> String {
    let detail = error_detail(err);
    let binds = params
        .iter()
        .enumerate()
        .map(|(index, value)| format!("${}: {}", index + 1, value.as_deref().unwrap_or("NULL")))
        .collect::<Vec<_>>()
        .join("\n");
    let body = if binds.is_empty() {
        format!("{detail}\n\n{sql}")
    } else {
        format!("{detail}\n\n{sql}\n{binds}")
    };
    hide_password(password, body)
}

fn dialect_of(engine: &str) -> Result<Dialect, String> {
    match engine {
        "postgresql" => Ok(Dialect::Postgres),
        "mariadb" => Ok(Dialect::Maria),
        _ => Err("Неизвестный движок".into()),
    }
}

fn validate_config(cfg: &DbConfig) -> Result<Dialect, String> {
    let dialect = dialect_of(&cfg.engine)?;
    if cfg.host.is_empty()
        || cfg.host.len() > 253
        || cfg.host.chars().any(|c| c.is_whitespace() || c == '/' || c == '\\')
    {
        return Err("Некорректный хост".into());
    }
    if cfg.port == 0 {
        return Err("Некорректный порт".into());
    }
    if cfg.user.is_empty() || cfg.user.len() > 128 || cfg.user.chars().any(|c| c == '\0') {
        return Err("Некорректный пользователь".into());
    }
    if cfg.password.len() > 1024 || cfg.password.chars().any(|c| c == '\0') {
        return Err("Некорректный пароль".into());
    }
    if cfg.database.is_empty() || cfg.database.len() > 128 || cfg.database.chars().any(|c| c == '\0') {
        return Err("Некорректная база".into());
    }
    Ok(dialect)
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 80
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Некорректный идентификатор подключения".into());
    }
    Ok(())
}

fn quote_ident(dialect: Dialect, name: &str) -> String {
    match dialect {
        Dialect::Postgres => format!("\"{}\"", name.replace('"', "\"\"")),
        Dialect::Maria => format!("`{}`", name.replace('`', "``")),
    }
}

fn is_safe_cast(t: &str) -> bool {
    !t.is_empty()
        && t.len() <= 80
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '(' | ')' | ',' | '[' | ']'))
}

fn cast_expr(dialect: Dialect, placeholder: &str, cast_type: &str) -> String {
    if !is_safe_cast(cast_type) {
        return placeholder.to_string();
    }
    match dialect {
        // CAST($1 AS integer) делает тип параметра integer, а клиент шлёт text.
        // Внутренний CAST фиксирует text, внешний приводит к типу колонки.
        Dialect::Postgres => format!("CAST(CAST({placeholder} AS text) AS {cast_type})"),
        Dialect::Maria => format!("CAST({placeholder} AS {cast_type})"),
    }
}

fn maria_cast(data_type: &str) -> String {
    match data_type.to_ascii_lowercase().as_str() {
        "tinyint" | "smallint" | "mediumint" | "int" | "integer" | "bigint" | "year" => "SIGNED".into(),
        "decimal" | "numeric" | "dec" | "fixed" => "DECIMAL(65,30)".into(),
        "float" | "double" | "real" => "DOUBLE".into(),
        "bit" => "UNSIGNED".into(),
        "date" => "DATE".into(),
        "datetime" | "timestamp" => "DATETIME".into(),
        "time" => "TIME".into(),
        "json" => "JSON".into(),
        "char" | "varchar" | "tinytext" | "text" | "mediumtext" | "longtext" | "enum" | "set"
        | "binary" | "varbinary" | "tinyblob" | "blob" | "mediumblob" | "longblob" => "CHAR".into(),
        _ => String::new(),
    }
}

fn qualify_table(dialect: Dialect, database: &str, schema: &str, table: &str) -> String {
    match dialect {
        Dialect::Postgres => {
            let schema = if schema.is_empty() { "public" } else { schema };
            format!("{}.{}", quote_ident(dialect, schema), quote_ident(dialect, table))
        }
        Dialect::Maria => format!(
            "{}.{}",
            quote_ident(dialect, database),
            quote_ident(dialect, table)
        ),
    }
}

fn build_page_sql(
    dialect: Dialect,
    qualified: &str,
    columns: &[String],
    order: &[String],
    sort_column: &str,
    sort_desc: bool,
    offset: u32,
    filter: &str,
) -> String {
    let projected = columns
        .iter()
        .map(|name| {
            let quoted = quote_ident(dialect, name);
            match dialect {
                Dialect::Postgres => format!("{quoted}::text"),
                Dialect::Maria => format!("CAST({quoted} AS CHAR)"),
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    let mut parts: Vec<String> = Vec::new();
    if !sort_column.is_empty() {
        let dir = if sort_desc { "DESC" } else { "ASC" };
        parts.push(format!("{} {dir}", quote_ident(dialect, sort_column)));
    }
    for name in order {
        if name == sort_column {
            continue;
        }
        parts.push(quote_ident(dialect, name));
    }
    let order_sql = if parts.is_empty() {
        String::new()
    } else {
        format!(" ORDER BY {}", parts.join(", "))
    };
    let fetch = PAGE_LIMIT + 1;
    let where_sql = {
        let filter = filter.trim();
        if filter.is_empty() {
            String::new()
        } else {
            format!(" WHERE ({filter})")
        }
    };
    format!("SELECT {projected} FROM {qualified}{where_sql}{order_sql} LIMIT {fetch} OFFSET {offset}")
}

struct Placeholder {
    n: usize,
    dialect: Dialect,
}

impl Placeholder {
    fn next(&mut self) -> String {
        self.n += 1;
        match self.dialect {
            Dialect::Postgres => format!("${}", self.n),
            Dialect::Maria => "?".into(),
        }
    }
}

fn lookup_column<'a>(columns: &'a [ColumnMeta], name: &str) -> Result<&'a ColumnMeta, String> {
    columns
        .iter()
        .find(|col| col.name == name)
        .ok_or_else(|| format!("Неизвестная колонка «{name}»"))
}

fn push_value(ph: &mut Placeholder, col: &ColumnMeta, cell: &CellIn, params: &mut Vec<Option<String>>) -> String {
    if cell.is_null {
        params.push(None);
    } else {
        params.push(Some(cell.text.clone()));
    }
    cast_expr(ph.dialect, &ph.next(), &col.cast_type)
}

fn plan_insert(dialect: Dialect, qualified: &str, columns: &[ColumnMeta], row: &[CellIn]) -> Result<Planned, String> {
    if row.len() > 200 {
        return Err("Слишком много колонок".into());
    }
    let mut seen = Vec::new();
    let mut ph = Placeholder { n: 0, dialect };
    let mut params = Vec::new();
    let mut names = Vec::new();
    let mut values = Vec::new();
    for cell in row {
        if seen.contains(&cell.column.as_str()) {
            return Err(format!("Колонка «{}» повторяется", cell.column));
        }
        seen.push(cell.column.as_str());
        let col = lookup_column(columns, &cell.column)?;
        if col.generated {
            return Err(format!("Колонка «{}» только для чтения", col.name));
        }
        names.push(quote_ident(dialect, &col.name));
        values.push(push_value(&mut ph, col, cell, &mut params));
    }
    let sql = if names.is_empty() {
        match dialect {
            Dialect::Postgres => format!("INSERT INTO {qualified} DEFAULT VALUES"),
            Dialect::Maria => format!("INSERT INTO {qualified} () VALUES ()"),
        }
    } else {
        format!(
            "INSERT INTO {qualified} ({}) VALUES ({})",
            names.join(", "),
            values.join(", ")
        )
    };
    Ok(Planned { sql, params })
}

fn plan_where(
    dialect: Dialect,
    columns: &[ColumnMeta],
    pk: &[String],
    cells: &[CellIn],
    ph: &mut Placeholder,
    params: &mut Vec<Option<String>>,
) -> Result<String, String> {
    if pk.is_empty() {
        return Err("У таблицы нет первичного ключа".into());
    }
    if cells.len() != pk.len() || cells.iter().zip(pk.iter()).any(|(cell, name)| cell.column != *name) {
        return Err("Первичный ключ не совпадает".into());
    }
    let mut parts = Vec::new();
    for cell in cells {
        let col = lookup_column(columns, &cell.column)?;
        let quoted = quote_ident(dialect, &col.name);
        if cell.is_null {
            parts.push(format!("{quoted} IS NULL"));
        } else {
            let expr = push_value(ph, col, cell, params);
            parts.push(format!("{quoted} = {expr}"));
        }
    }
    Ok(parts.join(" AND "))
}

fn plan_update(
    dialect: Dialect,
    qualified: &str,
    columns: &[ColumnMeta],
    pk: &[String],
    update: &UpdateIn,
) -> Result<Planned, String> {
    if update.sets.is_empty() {
        return Ok(Planned {
            sql: String::new(),
            params: Vec::new(),
        });
    }
    if update.sets.len() > 200 {
        return Err("Слишком много колонок".into());
    }
    let mut ph = Placeholder { n: 0, dialect };
    let mut params = Vec::new();
    let mut seen = Vec::new();
    let mut sets = Vec::new();
    for cell in &update.sets {
        if seen.contains(&cell.column.as_str()) {
            return Err(format!("Колонка «{}» повторяется", cell.column));
        }
        seen.push(cell.column.as_str());
        let col = lookup_column(columns, &cell.column)?;
        if col.generated {
            return Err(format!("Колонка «{}» только для чтения", col.name));
        }
        let expr = push_value(&mut ph, col, cell, &mut params);
        sets.push(format!("{} = {expr}", quote_ident(dialect, &col.name)));
    }
    let filter = plan_where(dialect, columns, pk, &update.pk, &mut ph, &mut params)?;
    Ok(Planned {
        sql: format!("UPDATE {qualified} SET {} WHERE {filter}", sets.join(", ")),
        params,
    })
}

fn plan_delete(
    dialect: Dialect,
    qualified: &str,
    columns: &[ColumnMeta],
    pk: &[String],
    cells: &[CellIn],
) -> Result<Planned, String> {
    let mut ph = Placeholder { n: 0, dialect };
    let mut params = Vec::new();
    let filter = plan_where(dialect, columns, pk, cells, &mut ph, &mut params)?;
    Ok(Planned {
        sql: format!("DELETE FROM {qualified} WHERE {filter}"),
        params,
    })
}

fn plan_apply(
    dialect: Dialect,
    qualified: &str,
    columns: &[ColumnMeta],
    pk: &[String],
    inserts: &[Vec<CellIn>],
    updates: &[UpdateIn],
    deletes: &[Vec<CellIn>],
) -> Result<Vec<Planned>, String> {
    let total = inserts.len() + updates.len() + deletes.len();
    if total > STATEMENT_CAP {
        return Err("Слишком много изменений за один раз".into());
    }
    let mut out = Vec::new();
    for row in inserts {
        out.push(plan_insert(dialect, qualified, columns, row)?);
    }
    for update in updates {
        let planned = plan_update(dialect, qualified, columns, pk, update)?;
        if !planned.sql.is_empty() {
            out.push(planned);
        }
    }
    for row in deletes {
        out.push(plan_delete(dialect, qualified, columns, pk, row)?);
    }
    Ok(out)
}

fn slot_key(id: &str, database: &str) -> String {
    format!("{id}\0{database}")
}

fn pg_config(cfg: &DbConfig, database: &str) -> tokio_postgres::Config {
    let mut config = tokio_postgres::Config::new();
    config
        .host(&cfg.host)
        .port(cfg.port)
        .user(&cfg.user)
        .password(&cfg.password)
        .dbname(database)
        .application_name("i-coder")
        .connect_timeout(CONNECT_TIMEOUT)
        .channel_binding(ChannelBinding::Disable);
    config
}

async fn connect_pg(tls: &Arc<rustls::ClientConfig>, cfg: &DbConfig, database: &str) -> Result<Client, String> {
    let config = pg_config(cfg, database);
    let client = if cfg.ssl {
        let connector = MakeRustlsConnect::new(tls.as_ref().clone());
        let (client, connection) = config.connect(connector).await.map_err(|err| scrub(&cfg.password, &err))?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        client
    } else {
        let (client, connection) = config
            .connect(NoTls)
            .await
            .map_err(|err| scrub(&cfg.password, &err))?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        client
    };
    let _ = client.batch_execute("SET statement_timeout = '30s'").await;
    Ok(client)
}

fn mysql_opts(cfg: &DbConfig, database: &str) -> OptsBuilder {
    let mut opts = OptsBuilder::default()
        .ip_or_hostname(cfg.host.clone())
        .tcp_port(cfg.port)
        .user(Some(cfg.user.clone()))
        .pass(Some(cfg.password.clone()))
        .db_name(Some(database.to_string()))
        .prefer_socket(false);
    if cfg.ssl {
        opts = opts.ssl_opts(Some(SslOpts::default()));
    }
    opts
}

fn mysql_pool(cfg: &DbConfig, database: &str) -> Pool {
    Pool::new(mysql_opts(cfg, database))
}

async fn take_conn(pool: &Pool, password: &str) -> Result<mysql_async::Conn, String> {
    let conn = match tokio::time::timeout(CONNECT_TIMEOUT, pool.get_conn()).await {
        Err(_) => return Err("Таймаут соединения".into()),
        Ok(result) => result.map_err(|err| scrub(password, &err))?,
    };
    Ok(conn)
}

async fn mysql_conn(cfg: &DbConfig, database: &str) -> Result<mysql_async::Conn, String> {
    let pool = mysql_pool(cfg, database);
    take_conn(&pool, &cfg.password).await
}

async fn tune_maria(conn: &mut mysql_async::Conn) {
    let _ = conn.query_drop("SET SESSION max_execution_time = 30000").await;
}

fn mysql_params(values: &[Option<String>]) -> Params {
    Params::Positional(
        values
            .iter()
            .map(|value| match value {
                Some(text) => Value::Bytes(text.clone().into_bytes()),
                None => Value::NULL,
            })
            .collect(),
    )
}

fn cell_from_bytes(value: Option<Vec<u8>>) -> Option<String> {
    value.map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

async fn pg_slot(state: &DbState, id: &str, cfg: &DbConfig, database: &str) -> Result<Arc<Mutex<Client>>, String> {
    let key = slot_key(id, database);
    let existing = {
        let guard = state.slots.lock().await;
        match guard.get(&key) {
            Some(Slot {
                dialect: Dialect::Postgres,
                kind: SlotKind::Pg(client),
            }) => Some(client.clone()),
            _ => None,
        }
    };
    if let Some(client) = existing {
        let closed = client.lock().await.is_closed();
        if !closed {
            return Ok(client);
        }
    }
    let client = Arc::new(Mutex::new(connect_pg(&state.pg_tls, cfg, database).await?));
    state.slots.lock().await.insert(
        key,
        Slot {
            dialect: Dialect::Postgres,
            kind: SlotKind::Pg(client.clone()),
        },
    );
    Ok(client)
}

async fn my_slot(state: &DbState, id: &str, cfg: &DbConfig, database: &str) -> Result<Pool, String> {
    let key = slot_key(id, database);
    if let Some(Slot {
        dialect: Dialect::Maria,
        kind: SlotKind::My(pool),
    }) = state.slots.lock().await.get(&key)
    {
        return Ok(pool.clone());
    }
    let pool = mysql_pool(cfg, database);
    {
        let mut conn = take_conn(&pool, &cfg.password).await?;
        tune_maria(&mut conn).await;
    }
    state.slots.lock().await.insert(
        key,
        Slot {
            dialect: Dialect::Maria,
            kind: SlotKind::My(pool.clone()),
        },
    );
    Ok(pool)
}

async fn drop_slots(slots: HashMap<String, Slot>) {
    for (_, slot) in slots {
        if let SlotKind::My(pool) = slot.kind {
            pool.disconnect().await.ok();
        }
    }
}

fn schema_name(dialect: Dialect, schema: &str) -> String {
    match dialect {
        Dialect::Postgres if schema.is_empty() => "public".into(),
        _ => schema.to_string(),
    }
}

async fn load_pg_meta(client: &Client, schema: &str, table: &str) -> Result<(Vec<ColumnMeta>, Vec<String>), String> {
    let rows = client
        .query(
            "SELECT a.attname::text,
                    format_type(a.atttypid, a.atttypmod),
                    NOT a.attnotnull,
                    (a.attgenerated <> '') OR (a.attidentity <> '')
             FROM pg_catalog.pg_attribute a
             JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'v')
               AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum",
            &[&schema, &table],
        )
        .await
        .map_err(|err| err.to_string())?;
    if rows.is_empty() {
        return Err("Таблица не найдена".into());
    }
    let mut columns = Vec::new();
    for row in &rows {
        let name: String = row.get(0);
        let data_type: String = row.get(1);
        let nullable: bool = row.get(2);
        let generated: bool = row.get(3);
        let cast_type = if is_safe_cast(&data_type) {
            data_type.clone()
        } else {
            String::new()
        };
        columns.push(ColumnMeta {
            name,
            data_type,
            cast_type,
            nullable,
            generated,
        });
    }
    let pk_rows = client
        .query(
            "SELECT a.attname::text
             FROM pg_catalog.pg_index i
             JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
             WHERE i.indisprimary AND n.nspname = $1 AND c.relname = $2
             ORDER BY array_position(i.indkey, a.attnum)",
            &[&schema, &table],
        )
        .await
        .map_err(|err| err.to_string())?;
    let pk = pk_rows.into_iter().map(|row| row.get(0)).collect();
    Ok((columns, pk))
}

async fn load_my_meta(
    conn: &mut mysql_async::Conn,
    database: &str,
    table: &str,
) -> Result<(Vec<ColumnMeta>, Vec<String>), String> {
    let rows: Vec<(String, String, String, String)> = conn
        .exec_map(
            "SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, EXTRA
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
             ORDER BY ORDINAL_POSITION",
            (database, table),
            |(name, data_type, column_type, nullable, extra): (String, String, String, String, String)| {
                (name, data_type, column_type, format!("{nullable}\0{extra}"))
            },
        )
        .await
        .map_err(|err| err.to_string())?;
    if rows.is_empty() {
        return Err("Таблица не найдена".into());
    }
    let mut columns = Vec::new();
    for (name, data_type, column_type, rest) in rows {
        let (nullable, extra) = rest.split_once('\0').unwrap_or((rest.as_str(), ""));
        let extra_up = extra.to_ascii_uppercase();
        let generated = extra_up.contains("GENERATED") || extra_up.contains("AUTO_INCREMENT");
        columns.push(ColumnMeta {
            name,
            data_type: column_type,
            cast_type: maria_cast(&data_type),
            nullable: nullable.eq_ignore_ascii_case("YES"),
            generated,
        });
    }
    let pk: Vec<String> = conn
        .exec_map(
            "SELECT COLUMN_NAME
             FROM information_schema.KEY_COLUMN_USAGE
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
             ORDER BY ORDINAL_POSITION",
            (database, table),
            |name: String| name,
        )
        .await
        .map_err(|err| err.to_string())?;
    Ok((columns, pk))
}

fn column_out(columns: &[ColumnMeta]) -> Vec<ColumnOut> {
    columns
        .iter()
        .map(|col| ColumnOut {
            name: col.name.clone(),
            data_type: col.data_type.clone(),
            nullable: col.nullable,
            generated: col.generated,
        })
        .collect()
}

fn order_columns(columns: &[ColumnMeta], pk: &[String]) -> Vec<String> {
    if !pk.is_empty() {
        return pk.to_vec();
    }
    columns.first().map(|col| vec![col.name.clone()]).unwrap_or_default()
}

/// Empty column keeps the primary-key order. A named column must exist; direction is only asc or desc.
fn checked_sort(columns: &[ColumnMeta], column: &str, dir: &str) -> Result<(String, bool), String> {
    let column = column.trim();
    if column.is_empty() {
        return Ok((String::new(), false));
    }
    if column.len() > 128 || column.contains('\0') || !columns.iter().any(|col| col.name == column) {
        return Err("Неизвестная колонка сортировки".into());
    }
    let desc = match dir {
        "desc" => true,
        "asc" => false,
        _ => return Err("Некорректное направление сортировки".into()),
    };
    Ok((column.to_string(), desc))
}

async fn pg_page(
    client: &Client,
    cfg: &DbConfig,
    database: &str,
    schema: &str,
    table: &str,
    offset: u32,
    filter: &str,
    sort_column: &str,
    sort_dir: &str,
) -> Result<TablePageOut, String> {
    let schema = schema_name(Dialect::Postgres, schema);
    let (columns, pk) = load_pg_meta(client, &schema, table).await.map_err(|err| hide_password(&cfg.password, err))?;
    let names: Vec<String> = columns.iter().map(|col| col.name.clone()).collect();
    let order = order_columns(&columns, &pk);
    let (sort_column, sort_desc) = checked_sort(&columns, sort_column, sort_dir)?;
    let sql = build_page_sql(
        Dialect::Postgres,
        &qualify_table(Dialect::Postgres, database, &schema, table),
        &names,
        &order,
        &sort_column,
        sort_desc,
        offset,
        filter,
    );
    let fetched = client.query(&sql, &[]).await.map_err(|err| statement_failure(&cfg.password, &sql, &[], &err))?;
    let mut rows = Vec::new();
    for row in &fetched {
        let mut cells = Vec::with_capacity(names.len());
        for idx in 0..names.len() {
            cells.push(row.get(idx));
        }
        rows.push(cells);
    }
    let has_next = rows.len() > PAGE_LIMIT;
    if has_next {
        rows.truncate(PAGE_LIMIT);
    }
    Ok(TablePageOut {
        columns: column_out(&columns),
        pk,
        rows,
        has_next,
        page_size: PAGE_LIMIT,
    })
}

async fn my_page(
    conn: &mut mysql_async::Conn,
    cfg: &DbConfig,
    database: &str,
    table: &str,
    offset: u32,
    filter: &str,
    sort_column: &str,
    sort_dir: &str,
) -> Result<TablePageOut, String> {
    let (columns, pk) = load_my_meta(conn, database, table)
        .await
        .map_err(|err| hide_password(&cfg.password, err))?;
    let names: Vec<String> = columns.iter().map(|col| col.name.clone()).collect();
    let order = order_columns(&columns, &pk);
    let (sort_column, sort_desc) = checked_sort(&columns, sort_column, sort_dir)?;
    let sql = build_page_sql(
        Dialect::Maria,
        &qualify_table(Dialect::Maria, database, "", table),
        &names,
        &order,
        &sort_column,
        sort_desc,
        offset,
        filter,
    );
    let fetched: Vec<mysql_async::Row> = conn
        .query(sql.clone())
        .await
        .map_err(|err| statement_failure(&cfg.password, &sql, &[], &err))?;
    let mut rows = Vec::new();
    for row in &fetched {
        let mut cells = Vec::with_capacity(names.len());
        for idx in 0..names.len() {
            let value: Option<Vec<u8>> = row.get(idx).unwrap_or(None);
            cells.push(cell_from_bytes(value));
        }
        rows.push(cells);
    }
    let has_next = rows.len() > PAGE_LIMIT;
    if has_next {
        rows.truncate(PAGE_LIMIT);
    }
    Ok(TablePageOut {
        columns: column_out(&columns),
        pk,
        rows,
        has_next,
        page_size: PAGE_LIMIT,
    })
}

async fn pg_apply(client: &mut Client, cfg: &DbConfig, req: &ApplyIn) -> Result<ApplyOut, String> {
    let schema = schema_name(Dialect::Postgres, &req.schema);
    let (columns, pk) = load_pg_meta(client, &schema, &req.table)
        .await
        .map_err(|err| hide_password(&cfg.password, err))?;
    let qualified = qualify_table(Dialect::Postgres, &req.database, &schema, &req.table);
    let planned = plan_apply(Dialect::Postgres, &qualified, &columns, &pk, &req.inserts, &req.updates, &req.deletes)?;
    let tx = client.transaction().await.map_err(|err| scrub(&cfg.password, &err))?;
    let mut inserted = 0;
    let mut updated = 0;
    let mut deleted = 0;
    for (idx, stmt) in planned.iter().enumerate() {
        let refs: Vec<&(dyn ToSql + Sync)> = stmt.params.iter().map(|value| value as _).collect();
        let affected = tx
            .execute(stmt.sql.as_str(), &refs[..])
            .await
            .map_err(|err| statement_failure(&cfg.password, &stmt.sql, &stmt.params, &err))?;
        if idx < req.inserts.len() {
            inserted += affected;
        } else if idx < req.inserts.len() + req.updates.iter().filter(|update| !update.sets.is_empty()).count() {
            updated += affected;
        } else {
            deleted += affected;
        }
    }
    tx.commit().await.map_err(|err| scrub(&cfg.password, &err))?;
    Ok(ApplyOut {
        inserted,
        updated,
        deleted,
    })
}

async fn my_apply(conn: &mut mysql_async::Conn, cfg: &DbConfig, req: &ApplyIn) -> Result<ApplyOut, String> {
    let (columns, pk) = load_my_meta(conn, &req.database, &req.table)
        .await
        .map_err(|err| hide_password(&cfg.password, err))?;
    let qualified = qualify_table(Dialect::Maria, &req.database, "", &req.table);
    let planned = plan_apply(Dialect::Maria, &qualified, &columns, &pk, &req.inserts, &req.updates, &req.deletes)?;
    let mut tx = conn
        .start_transaction(TxOpts::default())
        .await
        .map_err(|err| scrub(&cfg.password, &err))?;
    let mut inserted = 0;
    let mut updated = 0;
    let mut deleted = 0;
    let update_count = req.updates.iter().filter(|update| !update.sets.is_empty()).count();
    for (idx, stmt) in planned.iter().enumerate() {
        tx.exec_drop(stmt.sql.as_str(), mysql_params(&stmt.params))
            .await
            .map_err(|err| statement_failure(&cfg.password, &stmt.sql, &stmt.params, &err))?;
        let affected = tx.affected_rows();
        if idx < req.inserts.len() {
            inserted += affected;
        } else if idx < req.inserts.len() + update_count {
            updated += affected;
        } else {
            deleted += affected;
        }
    }
    tx.commit().await.map_err(|err| scrub(&cfg.password, &err))?;
    Ok(ApplyOut {
        inserted,
        updated,
        deleted,
    })
}

fn take_exec_rows(columns: &mut Vec<String>, rows: &mut Vec<Vec<Option<String>>>, truncated: &mut bool, name: &str, cells: Vec<Option<String>>) {
    if columns.is_empty() {
        // Имя колонки приходит с первой строкой только если columns ещё не заполнены снаружи.
        let _ = name;
    }
    if rows.len() >= EXEC_ROW_CAP {
        *truncated = true;
        return;
    }
    rows.push(cells);
}

async fn pg_exec(client: &Client, cfg: &DbConfig, sql: &str) -> Result<ExecOut, String> {
    if sql.trim().is_empty() {
        return Err("Пустой запрос".into());
    }
    if sql.len() > 1_000_000 {
        return Err("Слишком длинный запрос".into());
    }
    let messages = client.simple_query(sql).await.map_err(|err| scrub(&cfg.password, &err))?;
    let mut columns = Vec::new();
    let mut rows = Vec::new();
    let mut truncated = false;
    let mut affected = None;
    let mut closed = false;
    for message in messages {
        match message {
            SimpleQueryMessage::Row(row) => {
                if closed {
                    columns.clear();
                    rows.clear();
                    truncated = false;
                    closed = false;
                }
                if columns.is_empty() {
                    columns = row.columns().iter().map(|col| col.name().to_string()).collect();
                }
                let cells = (0..row.len()).map(|idx| row.get(idx).map(|value| value.to_string())).collect();
                take_exec_rows(&mut columns, &mut rows, &mut truncated, "", cells);
            }
            SimpleQueryMessage::CommandComplete(count) => {
                affected = Some(count);
                closed = true;
            }
            _ => {}
        }
    }
    if !columns.is_empty() {
        affected = None;
    }
    Ok(ExecOut {
        columns,
        rows,
        truncated,
        affected,
    })
}

async fn my_exec(conn: &mut mysql_async::Conn, cfg: &DbConfig, sql: &str) -> Result<ExecOut, String> {
    if sql.trim().is_empty() {
        return Err("Пустой запрос".into());
    }
    if sql.len() > 1_000_000 {
        return Err("Слишком длинный запрос".into());
    }
    conn.query_drop("SET SQL_SELECT_LIMIT = 501")
        .await
        .map_err(|err| scrub(&cfg.password, &err))?;
    let built = async {
        let mut result = conn.query_iter(sql).await.map_err(|err| scrub(&cfg.password, &err))?;
        let columns = result
            .columns_ref()
            .iter()
            .map(|col| col.name_str().into_owned())
            .collect::<Vec<_>>();
        let affected = if columns.is_empty() {
            Some(result.affected_rows())
        } else {
            None
        };
        let fetched: Vec<mysql_async::Row> = result.collect().await.map_err(|err| scrub(&cfg.password, &err))?;
        let mut rows = Vec::new();
        let mut truncated = false;
        for row in &fetched {
            if rows.len() >= EXEC_ROW_CAP {
                truncated = true;
                break;
            }
            let mut cells = Vec::with_capacity(columns.len());
            for idx in 0..columns.len() {
                let value: Option<Vec<u8>> = row.get(idx).unwrap_or(None);
                cells.push(cell_from_bytes(value));
            }
            rows.push(cells);
        }
        if fetched.len() > EXEC_ROW_CAP {
            truncated = true;
        }
        Ok(ExecOut {
            columns,
            rows,
            truncated,
            affected,
        })
    }
    .await;
    let _ = conn.query_drop("SET SQL_SELECT_LIMIT = DEFAULT").await;
    built
}

async fn pg_introspect(tls: &Arc<rustls::ClientConfig>, cfg: &DbConfig) -> Result<IntrospectOut, String> {
    let client = connect_pg(tls, cfg, &cfg.database).await?;
    let names: Vec<String> = client
        .query(
            "SELECT datname FROM pg_catalog.pg_database
             WHERE datallowconn AND NOT datistemplate
             ORDER BY datname
             LIMIT 51",
            &[],
        )
        .await
        .map_err(|err| scrub(&cfg.password, &err))?
        .into_iter()
        .map(|row| row.get(0))
        .collect();
    drop(client);
    let truncated = names.len() > DATABASE_CAP;
    let names = if truncated { names[..DATABASE_CAP].to_vec() } else { names };
    let mut databases = Vec::new();
    for name in names {
        match connect_pg(tls, cfg, &name).await {
            Err(err) => databases.push(DatabaseOut {
                name,
                error: Some(err),
                schemas: Vec::new(),
            }),
            Ok(client) => {
                let listed = client
                    .query(
                        "SELECT n.nspname, c.relname, c.relkind::text
                         FROM pg_catalog.pg_class c
                         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                         WHERE c.relkind IN ('r', 'v')
                           AND n.nspname <> 'pg_catalog'
                           AND n.nspname <> 'information_schema'
                           AND n.nspname NOT LIKE 'pg_toast%'
                           AND n.nspname NOT LIKE 'pg_temp%'
                         ORDER BY 1, 3, 2",
                        &[],
                    )
                    .await;
                drop(client);
                match listed {
                    Err(err) => databases.push(DatabaseOut {
                        name,
                        error: Some(scrub(&cfg.password, &err)),
                        schemas: Vec::new(),
                    }),
                    Ok(rows) => {
                        let mut schemas: Vec<SchemaOut> = Vec::new();
                        for row in rows {
                            let schema: String = row.get(0);
                            let relname: String = row.get(1);
                            let relkind: String = row.get(2);
                            if schemas.last().map(|item| item.name.as_str()) != Some(schema.as_str()) {
                                schemas.push(SchemaOut {
                                    name: schema,
                                    tables: Vec::new(),
                                    views: Vec::new(),
                                });
                            }
                            if let Some(last) = schemas.last_mut() {
                                if relkind == "v" {
                                    last.views.push(relname);
                                } else {
                                    last.tables.push(relname);
                                }
                            }
                        }
                        databases.push(DatabaseOut {
                            name,
                            error: None,
                            schemas,
                        });
                    }
                }
            }
        }
    }
    Ok(IntrospectOut { databases, truncated })
}

async fn my_introspect(cfg: &DbConfig) -> Result<IntrospectOut, String> {
    let mut conn = mysql_conn(cfg, &cfg.database).await?;
    tune_maria(&mut conn).await;
    let names: Vec<String> = conn
        .exec(
            "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA
             WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
             ORDER BY SCHEMA_NAME",
            (),
        )
        .await
        .map_err(|err| scrub(&cfg.password, &err))?;
    let truncated = names.len() > DATABASE_CAP;
    let names = if truncated { names[..DATABASE_CAP].to_vec() } else { names };
    let tables: Vec<(String, String)> = conn
        .exec(
            "SELECT TABLE_SCHEMA, TABLE_NAME
             FROM information_schema.TABLES
             WHERE TABLE_TYPE = 'BASE TABLE'
               AND TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
             ORDER BY TABLE_SCHEMA, TABLE_NAME",
            (),
        )
        .await
        .map_err(|err| scrub(&cfg.password, &err))?;
    let mut by_db: HashMap<String, Vec<String>> = HashMap::new();
    for (schema, table) in tables {
        by_db.entry(schema).or_default().push(table);
    }
    let databases = names
        .into_iter()
        .map(|name| {
            let tables = by_db.remove(&name).unwrap_or_default();
            DatabaseOut {
                name,
                error: None,
                schemas: vec![SchemaOut {
                    name: String::new(),
                    tables,
                    views: Vec::new(),
                }],
            }
        })
        .collect();
    Ok(IntrospectOut { databases, truncated })
}

#[tauri::command]
pub async fn db_test(config: DbConfig) -> Result<(), String> {
    let dialect = validate_config(&config)?;
    match dialect {
        Dialect::Postgres => {
            let tls = Arc::new(pg_tls_config());
            let client = connect_pg(&tls, &config, &config.database).await?;
            client
                .query_one("SELECT 1", &[])
                .await
                .map_err(|err| scrub(&config.password, &err))?;
            Ok(())
        }
        Dialect::Maria => {
            let mut conn = mysql_conn(&config, &config.database).await?;
            conn.query_drop("SELECT 1")
                .await
                .map_err(|err| scrub(&config.password, &err))?;
            Ok(())
        }
    }
}

#[tauri::command]
pub async fn db_introspect(state: tauri::State<'_, DbState>, config: DbConfig) -> Result<IntrospectOut, String> {
    let dialect = validate_config(&config)?;
    match dialect {
        Dialect::Postgres => pg_introspect(&state.pg_tls, &config).await,
        Dialect::Maria => my_introspect(&config).await,
    }
}

#[tauri::command]
pub async fn db_table_page(
    state: tauri::State<'_, DbState>,
    id: String,
    config: DbConfig,
    database: String,
    schema: String,
    table: String,
    offset: u32,
    filter: String,
    sort_column: String,
    sort_dir: String,
) -> Result<TablePageOut, String> {
    let dialect = validate_config(&config)?;
    validate_id(&id)?;
    if database.is_empty() || table.is_empty() || database.len() > 128 || table.len() > 128 {
        return Err("Некорректная таблица".into());
    }
    if offset > 1_000_000 {
        return Err("Слишком большой номер страницы".into());
    }
    if filter.len() > 10_000 {
        return Err("Слишком длинный фильтр".into());
    }
    if filter.contains('\0') {
        return Err("Некорректный фильтр".into());
    }
    let sort_key = sort_column.trim();
    if !sort_key.is_empty() && sort_dir != "asc" && sort_dir != "desc" {
        return Err("Некорректное направление сортировки".into());
    }
    match dialect {
        Dialect::Postgres => {
            let slot = pg_slot(&state, &id, &config, &database).await?;
            let client = slot.lock().await;
            pg_page(&client, &config, &database, &schema, &table, offset, &filter, sort_key, &sort_dir).await
        }
        Dialect::Maria => {
            let pool = my_slot(&state, &id, &config, &database).await?;
            let mut conn = take_conn(&pool, &config.password).await?;
            tune_maria(&mut conn).await;
            my_page(&mut conn, &config, &database, &table, offset, &filter, sort_key, &sort_dir).await
        }
    }
}

#[tauri::command]
pub async fn db_apply_changes(state: tauri::State<'_, DbState>, request: ApplyIn) -> Result<ApplyOut, String> {
    let dialect = validate_config(&request.config)?;
    validate_id(&request.id)?;
    if request.database.is_empty() || request.table.is_empty() {
        return Err("Некорректная таблица".into());
    }
    match dialect {
        Dialect::Postgres => {
            let slot = pg_slot(&state, &request.id, &request.config, &request.database).await?;
            let mut client = slot.lock().await;
            pg_apply(&mut client, &request.config, &request).await
        }
        Dialect::Maria => {
            let pool = my_slot(&state, &request.id, &request.config, &request.database).await?;
            let mut conn = take_conn(&pool, &request.config.password).await?;
            tune_maria(&mut conn).await;
            my_apply(&mut conn, &request.config, &request).await
        }
    }
}

#[tauri::command]
pub async fn db_exec(
    state: tauri::State<'_, DbState>,
    id: String,
    config: DbConfig,
    database: String,
    sql: String,
) -> Result<ExecOut, String> {
    let dialect = validate_config(&config)?;
    validate_id(&id)?;
    if database.is_empty() || database.len() > 128 {
        return Err("Некорректная база".into());
    }
    match dialect {
        Dialect::Postgres => {
            let slot = pg_slot(&state, &id, &config, &database).await?;
            let client = slot.lock().await;
            pg_exec(&client, &config, &sql).await
        }
        Dialect::Maria => {
            let pool = my_slot(&state, &id, &config, &database).await?;
            let mut conn = take_conn(&pool, &config.password).await?;
            tune_maria(&mut conn).await;
            my_exec(&mut conn, &config, &sql).await
        }
    }
}

#[tauri::command]
pub async fn db_close(state: tauri::State<'_, DbState>, id: String) -> Result<(), String> {
    validate_id(&id)?;
    let prefix = format!("{id}\0");
    let mut removed = HashMap::new();
    {
        let mut slots = state.slots.lock().await;
        let keys: Vec<String> = slots.keys().filter(|key| key.starts_with(&prefix)).cloned().collect();
        for key in keys {
            if let Some(slot) = slots.remove(&key) {
                removed.insert(key, slot);
            }
        }
    }
    drop_slots(removed).await;
    Ok(())
}

pub fn shutdown_all(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<DbState>() else {
        return;
    };
    if let Ok(mut slots) = state.slots.try_lock() {
        slots.clear();
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(name: &str, cast_type: &str, generated: bool) -> ColumnMeta {
        ColumnMeta {
            name: name.into(),
            data_type: cast_type.into(),
            cast_type: cast_type.into(),
            nullable: true,
            generated,
        }
    }

    fn cell(column: &str, text: &str) -> CellIn {
        CellIn {
            column: column.into(),
            is_null: false,
            text: text.into(),
        }
    }

    fn null_cell(column: &str) -> CellIn {
        CellIn {
            column: column.into(),
            is_null: true,
            text: String::new(),
        }
    }

    #[test]
    fn quotes_idents() {
        assert_eq!(quote_ident(Dialect::Postgres, "a\"b"), "\"a\"\"b\"");
        assert_eq!(quote_ident(Dialect::Maria, "a`b"), "`a``b`");
    }

    #[test]
    fn page_sql_orders_by_primary_key() {
        let sql = build_page_sql(
            Dialect::Postgres,
            "\"public\".\"users\"",
            &["id".into(), "name".into()],
            &["id".into()],
            "",
            false,
            100,
            "",
        );
        assert!(sql.contains("\"id\"::text"));
        assert!(sql.contains("ORDER BY \"id\""));
        assert!(sql.contains("LIMIT 101 OFFSET 100"));
        assert!(!sql.contains("WHERE"));
        let maria = build_page_sql(Dialect::Maria, "`app`.`users`", &["id".into()], &["id".into()], "", false, 0, " id = 1 ");
        assert!(maria.contains("WHERE (id = 1)"));
        assert!(maria.contains("CAST(`id` AS CHAR)"));
        assert!(maria.contains("LIMIT 101 OFFSET 0"));
    }

    #[test]
    fn page_sql_puts_user_sort_before_primary_key() {
        let sql = build_page_sql(
            Dialect::Postgres,
            "\"public\".\"users\"",
            &["id".into(), "name".into()],
            &["id".into()],
            "name",
            true,
            0,
            "",
        );
        assert!(sql.contains("ORDER BY \"name\" DESC, \"id\""));
        let same = build_page_sql(
            Dialect::Postgres,
            "\"public\".\"users\"",
            &["id".into(), "name".into()],
            &["id".into(), "name".into()],
            "id",
            false,
            0,
            "",
        );
        assert!(same.contains("ORDER BY \"id\" ASC, \"name\""));
        assert!(!same.contains("\"id\" ASC, \"id\""));
    }

    #[test]
    fn update_binds_original_pk_and_cast() {
        let columns = vec![col("id", "integer", false), col("name", "text", false)];
        let planned = plan_update(
            Dialect::Postgres,
            "\"public\".\"users\"",
            &columns,
            &["id".into()],
            &UpdateIn {
                pk: vec![cell("id", "7")],
                sets: vec![cell("name", "ann")],
            },
        )
        .unwrap();
        assert_eq!(
            planned.sql,
            "UPDATE \"public\".\"users\" SET \"name\" = CAST(CAST($1 AS text) AS text) WHERE \"id\" = CAST(CAST($2 AS text) AS integer)"
        );
        assert_eq!(planned.params, vec![Some("ann".into()), Some("7".into())]);
    }

    #[test]
    fn delete_uses_null_pk_without_parameter() {
        let columns = vec![col("id", "integer", false)];
        let planned = plan_delete(
            Dialect::Maria,
            "`app`.`users`",
            &columns,
            &["id".into()],
            &[null_cell("id")],
        )
        .unwrap();
        assert_eq!(planned.sql, "DELETE FROM `app`.`users` WHERE `id` IS NULL");
        assert!(planned.params.is_empty());
    }

    #[test]
    fn rejects_unknown_and_generated_columns() {
        let columns = vec![col("id", "integer", true), col("name", "text", false)];
        let unknown = plan_insert(
            Dialect::Postgres,
            "\"public\".\"users\"",
            &columns,
            &[cell("nope", "x")],
        );
        assert!(unknown.unwrap_err().contains("Неизвестная колонка"));
        let generated = plan_insert(
            Dialect::Postgres,
            "\"public\".\"users\"",
            &columns,
            &[cell("id", "1")],
        );
        assert!(generated.unwrap_err().contains("только для чтения"));
    }

    #[test]
    fn unsafe_cast_is_not_interpolated() {
        let columns = vec![col("id", "int); DROP TABLE users; --", false)];
        let planned = plan_insert(Dialect::Postgres, "\"public\".\"users\"", &columns, &[cell("id", "1")]).unwrap();
        assert!(!planned.sql.to_lowercase().contains("drop"));
        assert!(planned.sql.contains("$1"));
        assert!(!is_safe_cast("int); DROP TABLE users; --"));
    }

    #[test]
    fn statement_failure_includes_sql_and_hides_password() {
        #[derive(Debug)]
        struct DbWrap {
            source: std::io::Error,
        }
        impl std::fmt::Display for DbWrap {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("db error")
            }
        }
        impl std::error::Error for DbWrap {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(&self.source)
            }
        }
        let err = DbWrap {
            source: std::io::Error::other("null value in column \"id\""),
        };
        let text = statement_failure(
            "secret",
            "INSERT INTO \"public\".\"users\" (\"id\") VALUES (CAST(CAST($1 AS text) AS integer))",
            &[None, Some("secret".into())],
            &err,
        );
        assert!(text.starts_with("null value in column \"id\""));
        assert!(text.contains("INSERT INTO \"public\".\"users\""));
        assert!(text.contains("$1: NULL"));
        assert!(text.contains("$2: ••••"));
        assert!(!text.contains("secret"));
        assert!(!text.contains("db error"));
    }

    #[test]
    fn insert_default_values_when_row_is_empty() {
        let planned = plan_insert(Dialect::Postgres, "\"public\".\"users\"", &[], &[]).unwrap();
        assert_eq!(planned.sql, "INSERT INTO \"public\".\"users\" DEFAULT VALUES");
        let maria = plan_insert(Dialect::Maria, "`app`.`users`", &[], &[]).unwrap();
        assert_eq!(maria.sql, "INSERT INTO `app`.`users` () VALUES ()");
    }
}

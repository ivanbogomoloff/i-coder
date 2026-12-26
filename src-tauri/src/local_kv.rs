use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::Manager;

pub struct LocalKvState {
    conn: Mutex<Option<Connection>>,
}

impl LocalKvState {
    pub fn new() -> Self {
        Self {
            conn: Mutex::new(None),
        }
    }
}

fn restrict_file(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|err| err.to_string())?;
    }
    let conn = Connection::open(path).map_err(|err| err.to_string())?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|err| err.to_string())?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|err| err.to_string())?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS kv (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );",
    )
    .map_err(|err| err.to_string())?;
    restrict_file(path);
    restrict_file(&PathBuf::from(format!("{}-wal", path.display())));
    restrict_file(&PathBuf::from(format!("{}-shm", path.display())));
    Ok(conn)
}

pub fn init(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("local.sqlite");
    let conn = open_db(&path).map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err))?;
    let state = app.state::<LocalKvState>();
    *state
        .conn
        .lock()
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err.to_string()))? =
        Some(conn);
    Ok(())
}

fn with_conn<T>(
    state: &LocalKvState,
    f: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let guard = state.conn.lock().map_err(|err| err.to_string())?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| "локальное хранилище не открыто".to_string())?;
    f(conn)
}

fn kv_get(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT value FROM kv WHERE key = ?1", params![key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(|err| err.to_string())
}

fn kv_set(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO kv(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|err| err.to_string())?;
    Ok(())
}

fn kv_delete(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM kv WHERE key = ?1", params![key])
        .map_err(|err| err.to_string())?;
    Ok(())
}

fn kv_keys(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT key FROM kv ORDER BY key")
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get(0))
        .map_err(|err| err.to_string())?;
    let mut keys = Vec::new();
    for row in rows {
        keys.push(row.map_err(|err| err.to_string())?);
    }
    Ok(keys)
}

fn kv_dump(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT key, value FROM kv")
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|err| err.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| err.to_string())?);
    }
    Ok(out)
}

fn kv_clear(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM kv", [])
        .map_err(|err| err.to_string())?;
    Ok(())
}

pub fn read_key(app: &tauri::AppHandle, key: &str) -> Result<Option<String>, String> {
    let state = app.state::<LocalKvState>();
    with_conn(&state, |conn| kv_get(conn, key))
}

#[tauri::command]
pub fn local_kv_get(
    state: tauri::State<LocalKvState>,
    key: String,
) -> Result<Option<String>, String> {
    with_conn(&state, |conn| kv_get(conn, &key))
}

#[tauri::command]
pub fn local_kv_set(
    state: tauri::State<LocalKvState>,
    key: String,
    value: String,
) -> Result<(), String> {
    with_conn(&state, |conn| kv_set(conn, &key, &value))
}

#[tauri::command]
pub fn local_kv_delete(state: tauri::State<LocalKvState>, key: String) -> Result<(), String> {
    with_conn(&state, |conn| kv_delete(conn, &key))
}

#[tauri::command]
pub fn local_kv_keys(state: tauri::State<LocalKvState>) -> Result<Vec<String>, String> {
    with_conn(&state, kv_keys)
}

#[tauri::command]
pub fn local_kv_dump(state: tauri::State<LocalKvState>) -> Result<Vec<(String, String)>, String> {
    with_conn(&state, kv_dump)
}

#[tauri::command]
pub fn local_kv_clear(state: tauri::State<LocalKvState>) -> Result<(), String> {
    with_conn(&state, kv_clear)
}

#[cfg(test)]
mod tests {
    use super::{kv_clear, kv_delete, kv_dump, kv_get, kv_keys, kv_set, open_db};

    #[test]
    fn stores_reads_and_clears_values() {
        let dir = std::env::temp_dir().join(format!(
            "icoder-local-kv-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("local.sqlite");
        let conn = open_db(&path).unwrap();
        kv_set(&conn, "ai-coder:settings", "{\"version\":1}").unwrap();
        kv_set(&conn, "handle:recentProjects", "[]").unwrap();
        assert_eq!(
            kv_get(&conn, "ai-coder:settings").unwrap().as_deref(),
            Some("{\"version\":1}")
        );
        assert_eq!(
            kv_keys(&conn).unwrap(),
            vec!["ai-coder:settings", "handle:recentProjects"]
        );
        kv_delete(&conn, "ai-coder:settings").unwrap();
        assert_eq!(kv_get(&conn, "ai-coder:settings").unwrap(), None);
        assert_eq!(kv_dump(&conn).unwrap().len(), 1);
        kv_clear(&conn).unwrap();
        assert!(kv_keys(&conn).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

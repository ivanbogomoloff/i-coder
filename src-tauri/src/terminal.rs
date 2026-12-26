//! Встроенный терминал (desktop). Два вида сеансов:
//! - пользовательские: терминал во вкладке, ввод человека пишется в PTY через локальный
//!   WebSocket (`input_socket`). `terminal_write` остаётся запасным путём;
//! - агентский (`agent: true`): в PTY команды агента попадают только через `agent_run_command`,
//!   который сначала проверяет команду (`policy::check`) и при риске ждёт подтверждения человека.
//!
//! Вывод PTY стримится во фронт через `Channel` (сырые байты). Для агента параллельно
//! копируется в буфер ожидания маркера, поэтому результат команды возвращается модели.
//! Кнопка «Стоп» зовёт `agent_cancel_command`: Ctrl+C, затем SIGTERM и SIGKILL
//! группе переднего плана. Оболочка сеанса остаётся.

mod input_socket;
mod policy;

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command as ProcessCommand, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

/// Сколько байт вывода команды отдаём модели. Длинный лог режется: начало и хвост.
const OUTPUT_LIMIT: usize = 10_000;
/// Начало длинного лога, чтобы не потерять первую ошибку сборки.
const OUTPUT_HEAD: usize = 1_000;
/// Первое ожидание команды. Если она ещё идёт, процесс не убиваем и отдаём модели опрос.
const FIRST_WAIT: Duration = Duration::from_secs(60);
/// Ожидание одного `<poll_command/>`.
const POLL_WAIT: Duration = Duration::from_secs(30);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);
const APPROVAL_TIMEOUT_ERROR: &str = "Превышено время ожидания подтверждения";
/// После Ctrl+C ждём, пока процесс сам выйдет и оболочка напечатает маркер.
const CANCEL_INTR_WAIT: Duration = Duration::from_millis(1500);
/// Если SIGINT не помог — SIGTERM, затем SIGKILL группе переднего плана, не оболочке.
const CANCEL_TERM_WAIT: Duration = Duration::from_millis(500);
const CANCEL_KILL_WAIT: Duration = Duration::from_millis(500);
const MAX_COMMAND_BYTES: usize = 4_000;
/// Сколько ждём стартовый маркер оболочки. Логин-оболочка сначала читает rc.
const HOOK_TIMEOUT: Duration = Duration::from_secs(15);
/// После маркера ждём тишины, чтобы забрать повторный precmd из rc.
const HOOK_SETTLE: Duration = Duration::from_millis(200);
/// OSC 633, как в shell integration: невидим в xterm, отделяет эхо команды от вывода.
const OSC_MARK: &str = "\u{1b}]633;IC:";
const OSC_BEL: char = '\u{7}';
const SHELL_EXITED: &str = "Shell exited before the command finished.";
/// Неинтерактивная проверка синтаксиса до записи в PTY.
const SYNTAX_CHECK_TIMEOUT: Duration = Duration::from_secs(3);
/// PowerShell на холодном старте дольше bash, особенно Windows PowerShell 5.1.
#[cfg(windows)]
const POWERSHELL_SYNTAX_TIMEOUT: Duration = Duration::from_secs(8);

pub struct Session {
    cwd: PathBuf,
    agent: bool,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    /// Пока агент ждёт результат, сюда копируется весь вывод PTY.
    capture: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>,
    /// Команды агента в одном сеансе идут по одной.
    run_lock: Arc<AsyncMutex<()>>,
    /// Текущий cwd оболочки, обновляется из маркера после каждой команды агента.
    last_cwd: Mutex<String>,
    /// Какая команда сейчас выполняется и какую из них просит остановить кнопка «Стоп».
    run_ctl: Mutex<RunCtl>,
    /// bash/zsh/fish печатает OSC-маркер из хука приглашения. Иначе маркер дописывается следующей строкой.
    marker_hook: AtomicBool,
    /// Маркер C (конец эха) ожидается: zsh, fish и bash 4.4+.
    expects_c: AtomicBool,
    /// Интерактивный fish: многострочный скрипт оборачивается в `begin`/`end`, не в `{ }`.
    fish_shell: AtomicBool,
    /// PowerShell: многострочный скрипт оборачивается в `. { }`, маркер без хука — не POSIX printf.
    powershell_shell: AtomicBool,
    /// Оболочка сеанса уже завершилась. Следующую команду в этот PTY не пишем.
    shell_gone: AtomicBool,
    /// Nonce внутри OSC-маркеров этого сеанса. Пустой у пользовательского терминала.
    marker_nonce: String,
    /// Последний уже обработанный номер маркера D.
    last_seq: AtomicU64,
    /// Прошлая команда завершилась без маркера D. Перед следующей его нужно дочитать.
    needs_sync: AtomicBool,
    /// Временный каталог init-скриптов оболочки. Удаляется вместе с сеансом.
    integration_dir: Mutex<Option<PathBuf>>,
    /// Сырой вывод старта оболочки и последней команды. Нужен тестам видимости терминала.
    boot_log: Mutex<String>,
    last_raw: Mutex<String>,
    /// Команда ещё выполняется после первого ожидания. Следующий шаг — `agent_poll_command`.
    pending: Mutex<Option<PendingRun>>,
}

/// Незавершённый запуск: буфер, канал вывода и исходная команда для ответа модели.
struct PendingRun {
    command: String,
    started: Instant,
    buf: Vec<u8>,
    rx: mpsc::Receiver<Vec<u8>>,
    require_c: bool,
}

impl Drop for Session {
    fn drop(&mut self) {
        let dir = self.integration_dir.lock().ok().and_then(|mut guard| guard.take());
        if let Some(dir) = dir {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// Связка «этот вызов agent_run_command» — «отмена с тем же token».
/// Чужой или опоздавший token следующую команду не трогает.
#[derive(Default)]
struct RunCtl {
    token: String,
    /// Команда уже пишется в PTY и ждёт маркер.
    active: bool,
    cancel_token: String,
}

#[derive(Default)]
pub struct TerminalState {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    approvals: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    counter: AtomicU64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExitEvent {
    id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TerminalOpenResult {
    pub(crate) id: String,
    pub(crate) input_url: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ApprovalRequest {
    id: String,
    session_id: String,
    command: String,
    reasons: Vec<String>,
}

/// Итог команды агента. PTY склеивает stdout и stderr, поэтому весь вывод в `output`.
/// `stderr` заполняется только сообщениями хоста: таймаут, отказ пользователя.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunResult {
    output: String,
    stderr: String,
    cwd: String,
    exit_code: i32,
    timed_out: bool,
    truncated: bool,
    /// Команда ещё выполняется. Процесс не остановлен, нужен `<poll_command/>`.
    still_running: bool,
    /// Сколько секунд команда уже выполняется.
    elapsed_sec: u64,
}

/// Код отказа: команда не запущена.
const EXIT_REFUSED: i32 = 1;
/// Синтаксис не прошёл проверку хоста (`bash -n` или PowerShell parser): команда не запускалась.
const EXIT_SYNTAX: i32 = 2;
/// Код остановки пользователем (как у процесса, завершённого SIGINT).
const EXIT_CANCELLED: i32 = 130;

fn current_cwd(session: &Session) -> String {
    lock(&session.last_cwd)
        .map(|c| c.clone())
        .unwrap_or_else(|_| session.cwd.to_string_lossy().into_owned())
}

/// Результат без запуска команды: отказ пользователя.
fn refused(message: &str, cwd: String) -> AgentRunResult {
    AgentRunResult {
        output: String::new(),
        stderr: message.to_string(),
        cwd,
        exit_code: EXIT_REFUSED,
        timed_out: false,
        truncated: false,
        still_running: false,
        elapsed_sec: 0,
    }
}

fn unparsed_failed(cwd: String) -> AgentRunResult {
    AgentRunResult {
        output: String::new(),
        stderr: "The command could not be parsed for the safety check. The command was not run. Rewrite it as a simpler command or a heredoc body and send a new <run_command>. Do not retry the same text.".to_string(),
        cwd,
        exit_code: EXIT_SYNTAX,
        timed_out: false,
        truncated: false,
        still_running: false,
        elapsed_sec: 0,
    }
}

fn syntax_check_label() -> &'static str {
    #[cfg(windows)]
    {
        "PowerShell parser"
    }
    #[cfg(not(windows))]
    {
        "bash -n"
    }
}

fn syntax_failed(detail_stderr: &str, cwd: String) -> AgentRunResult {
    let detail = detail_stderr.trim();
    let label = syntax_check_label();
    let stderr = if detail.is_empty() {
        format!(
            "Syntax check failed ({label}). The command was not run. Fix the command and send a corrected <run_command>. Do not retry the same text."
        )
    } else {
        format!(
            "Syntax check failed ({label}). The command was not run. Fix the command and send a corrected <run_command>. Do not retry the same text.\n{detail}"
        )
    };
    AgentRunResult {
        output: String::new(),
        stderr,
        cwd,
        exit_code: EXIT_SYNTAX,
        timed_out: false,
        truncated: false,
        still_running: false,
        elapsed_sec: 0,
    }
}

#[cfg(not(windows))]
fn bash_for_syntax_check() -> Option<&'static str> {
    for path in ["/bin/bash", "/usr/bin/bash"] {
        if Path::new(path).is_file() {
            return Some(path);
        }
    }
    None
}

fn wait_syntax_child(mut child: std::process::Child, timeout: Duration) -> Option<String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    return None;
                }
                let mut err = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    let _ = stderr.read_to_string(&mut err);
                }
                return Some(err);
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(_) => return None,
        }
    }
}

/// `None` — синтаксис ок или проверку пропускаем (нет оболочки / не удалось запустить / таймаут).
/// `Some(stderr)` — проверка вернула ошибку; команду в PTY не пишем.
fn syntax_check_stderr(command: &str) -> Option<String> {
    #[cfg(windows)]
    {
        return powershell_syntax_check_stderr(command);
    }
    #[cfg(not(windows))]
    {
        let bash = bash_for_syntax_check()?;
        let child = ProcessCommand::new(bash)
            .args(["--noprofile", "--norc", "-n", "-c", command])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .ok()?;
        wait_syntax_child(child, SYNTAX_CHECK_TIMEOUT)
    }
}

#[cfg(windows)]
fn powershell_syntax_check_stderr(command: &str) -> Option<String> {
    let shell = default_shell();
    let script = "$c = $env:ICODER_SYNTAX_CMD; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($c, [ref]$null, [ref]$e); if ($e -and $e.Count -gt 0) { $e | ForEach-Object { $_.Message }; exit 1 }";
    let mut cmd = ProcessCommand::new(&shell);
    cmd.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
    ])
    .env("ICODER_SYNTAX_CMD", command)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let child = cmd.spawn().ok()?;
    wait_syntax_child(child, POWERSHELL_SYNTAX_TIMEOUT)
}

fn lock<T>(m: &Mutex<T>) -> Result<MutexGuard<'_, T>, String> {
    m.lock().map_err(|_| "Внутренняя ошибка терминала".to_string())
}

fn new_id(state: &TerminalState) -> String {
    let n = state.counter.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:x}{n:x}")
}

fn find_session(state: &TerminalState, id: &str) -> Result<Arc<Session>, String> {
    lock(&state.sessions)?
        .get(id)
        .cloned()
        .ok_or_else(|| "Терминал не найден".to_string())
}

pub(crate) fn default_shell() -> String {
    #[cfg(windows)]
    {
        windows_powershell()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| Path::new(s).is_absolute())
            .unwrap_or_else(|| "/bin/sh".into())
    }
}

/// PowerShell 7 (`pwsh`), иначе Windows PowerShell 5.1. Один выбор на процесс.
#[cfg(windows)]
fn windows_powershell() -> String {
    static CACHE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    CACHE.get_or_init(find_windows_powershell).clone()
}

#[cfg(windows)]
fn find_windows_powershell() -> String {
    if let Some(found) = find_windows_exe("pwsh.exe") {
        return found;
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        let root = PathBuf::from(program_files).join("PowerShell");
        for edition in ["7", "7-preview"] {
            let candidate = root.join(edition).join("pwsh.exe");
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    if let Some(found) = find_windows_exe("powershell.exe") {
        return found;
    }
    let system_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    PathBuf::from(system_root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe")
        .to_string_lossy()
        .into_owned()
}

#[cfg(windows)]
fn find_windows_exe(name: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

/// Аргументы пользовательского PowerShell: без логотипа, UTF-8, профиль читается.
#[cfg(windows)]
fn windows_user_shell_args() -> Vec<String> {
    vec![
        "-NoLogo".into(),
        "-NoExit".into(),
        "-Command".into(),
        "$utf8 = New-Object System.Text.UTF8Encoding $false; [Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8; if ($PSVersionTable.PSVersion.Major -lt 6) { cmd /c 'chcp 65001 >nul' }".into(),
    ]
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(1, 500),
        cols: cols.clamp(1, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn is_utf8_locale(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("utf-8") || lower.contains("utf8")
}

fn default_utf8_locale() -> &'static str {
    if cfg!(target_os = "macos") {
        "en_US.UTF-8"
    } else {
        "C.UTF-8"
    }
}

/// Переменные, которые нужно выставить, чтобы оболочка и tty считали ввод UTF-8.
/// Уже заданные UTF-8 значения не меняются. `LC_ALL` трогаем только если он задан и это не UTF-8.
fn utf8_locale_overrides(
    lang: Option<&str>,
    lc_all: Option<&str>,
    lc_ctype: Option<&str>,
) -> Vec<(&'static str, &'static str)> {
    if lc_all.is_some_and(is_utf8_locale) {
        return Vec::new();
    }
    let locale = default_utf8_locale();
    let mut out = Vec::new();
    if lc_all.is_some_and(|value| !is_utf8_locale(value)) {
        out.push(("LC_ALL", locale));
    }
    if !lang.is_some_and(is_utf8_locale) {
        out.push(("LANG", locale));
    }
    // Незаданный LC_CTYPE наследует LANG. Подменяем его, только если он задан не в UTF-8
    // или LANG тоже не UTF-8 и наследовать нечего.
    if !lc_ctype.is_some_and(is_utf8_locale) && (lc_ctype.is_some() || !lang.is_some_and(is_utf8_locale)) {
        out.push(("LC_CTYPE", locale));
    }
    out
}

#[cfg(unix)]
fn apply_utf8_locale(cmd: &mut CommandBuilder) {
    let lang = std::env::var("LANG").ok();
    let lc_all = std::env::var("LC_ALL").ok();
    let lc_ctype = std::env::var("LC_CTYPE").ok();
    for (key, value) in utf8_locale_overrides(lang.as_deref(), lc_all.as_deref(), lc_ctype.as_deref()) {
        cmd.env(key, value);
    }
}

/// Стирание в каноническом режиме — по символу, а не по байту.
#[cfg(unix)]
fn enable_utf8_input(master: &dyn MasterPty) {
    let Some(fd) = master.as_raw_fd() else {
        return;
    };
    let mut termios: libc::termios = unsafe { std::mem::zeroed() };
    if unsafe { libc::tcgetattr(fd, &mut termios) } != 0 {
        return;
    }
    termios.c_iflag |= libc::IUTF8;
    unsafe {
        libc::tcsetattr(fd, libc::TCSANOW, &termios);
    }
}

/// Переменные, которые runtime AppImage указывает на свой mount.
/// Системный node/npm иначе грузит libffi из `/tmp/.mount_*`.
#[cfg(any(test, target_os = "linux"))]
const APPIMAGE_LIBRARY_VARS: &[&str] = &[
    "LD_LIBRARY_PATH",
    "GI_TYPELIB_PATH",
    "GSETTINGS_SCHEMA_DIR",
    "GIO_MODULE_DIR",
    "GST_PLUGIN_SYSTEM_PATH",
    "GST_PLUGIN_SYSTEM_PATH_1_0",
    "GDK_PIXBUF_MODULE_FILE",
    "QT_PLUGIN_PATH",
];

/// Сегмент search-path внутри каталога AppImage или классического mount `/tmp/.mount_*`.
#[cfg(any(test, target_os = "linux"))]
fn segment_is_appimage_path(segment: &str, appdir: &str) -> bool {
    let segment = segment.trim_end_matches('/');
    if segment.is_empty() {
        return false;
    }
    if segment.starts_with("/tmp/.mount_") {
        return true;
    }
    if appdir.is_empty() {
        return false;
    }
    segment == appdir || segment.starts_with(&format!("{appdir}/"))
}

/// Убирает из значения (путь или список через `:`) каталоги AppImage.
/// `None` — полезных сегментов не осталось, переменную нужно снять.
#[cfg(any(test, target_os = "linux"))]
fn filter_appdir_paths(value: &str, appdir: &str) -> Option<String> {
    let appdir = appdir.trim_end_matches('/');
    let kept: Vec<&str> = value
        .split(':')
        .filter(|segment| !segment_is_appimage_path(segment, appdir))
        .collect();
    if kept.iter().all(|segment| segment.is_empty()) {
        return None;
    }
    Some(kept.join(":"))
}

/// Правки окружения оболочки. Пустой список — процесс не AppImage, переменные не трогаем.
/// `None` в паре означает `env_remove`.
#[cfg(any(test, target_os = "linux"))]
fn appimage_env_edits(
    appimage: Option<&str>,
    appdir: Option<&str>,
    current: &[(&str, &str)],
) -> Vec<(String, Option<String>)> {
    let appimage_set = appimage.is_some_and(|value| !value.is_empty());
    let appdir_raw = appdir.unwrap_or("");
    if !appimage_set && appdir_raw.is_empty() {
        return Vec::new();
    }
    let mut edits = Vec::new();
    for (key, value) in current {
        if !APPIMAGE_LIBRARY_VARS.contains(key) {
            continue;
        }
        match filter_appdir_paths(value, appdir_raw) {
            Some(filtered) if filtered != *value => {
                edits.push(((*key).to_string(), Some(filtered)))
            }
            Some(_) => {}
            None => edits.push(((*key).to_string(), None)),
        }
    }
    edits
}

#[cfg(target_os = "linux")]
fn apply_appimage_host_env(cmd: &mut CommandBuilder) {
    let appimage = std::env::var("APPIMAGE").ok();
    let appdir = std::env::var("APPDIR").ok();
    let owned: Vec<(String, String)> = APPIMAGE_LIBRARY_VARS
        .iter()
        .filter_map(|key| {
            std::env::var(key)
                .ok()
                .map(|value| ((*key).to_string(), value))
        })
        .collect();
    let current: Vec<(&str, &str)> = owned
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    for (key, value) in appimage_env_edits(appimage.as_deref(), appdir.as_deref(), &current) {
        match value {
            Some(filtered) => cmd.env(key, filtered),
            None => cmd.env_remove(key),
        }
    }
}

/// Окружение агентского PTY: без пейджера, без TUI-прогресса и без записи в историю пользователя.
fn agent_quiet_env() -> Vec<(&'static str, &'static str)> {
    let mut env = vec![
        // git blame и man не должны открывать пейджер: он читает stdin PTY и забирает маркер.
        ("GIT_PAGER", "cat"),
        ("PAGER", "cat"),
        ("MANPAGER", "cat"),
        ("GIT_TERMINAL_PROMPT", "0"),
        // Docker BuildKit и CLI без таблиц прогресса и ANSI-заливки.
        ("BUILDKIT_PROGRESS", "plain"),
        ("COMPOSE_PROGRESS", "plain"),
        ("DOCKER_CLI_HINTS", "false"),
        ("CI", "1"),
        ("NO_COLOR", "1"),
        // Laravel CLI и похожие установщики включают неинтерактивный режим. В PTY не пишем export.
        ("AI_AGENT", "i-coder"),
    ];
    // Команды агента не попадают в HISTFILE пользователя. На Windows истории PowerShell нет в HISTFILE.
    #[cfg(unix)]
    env.push(("HISTFILE", "/dev/null"));
    env
}

/// Запускает оболочку в PTY и читает её вывод в отдельном потоке.
fn spawn_session(
    cwd: &Path,
    cols: u16,
    rows: u16,
    agent: bool,
    shell: &str,
    shell_args: &[&str],
    user_rc_dir: Option<&Path>,
    on_data: Option<Channel>,
    on_exit: Option<Box<dyn FnOnce() + Send>>,
) -> Result<Arc<Session>, String> {
    let nonce = new_nonce();
    let launch = if agent {
        prepare_shell_integration(shell, shell_args, &nonce, user_rc_dir)
    } else {
        plain_launch(shell_args)
    };
    let pair = native_pty_system()
        .openpty(pty_size(cols, rows))
        .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(shell);
    for arg in &launch.args {
        cmd.arg(arg);
    }
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    if agent {
        for (key, value) in agent_quiet_env() {
            cmd.env(key, value);
        }
        cmd.env("ICODER_NONCE", &nonce);
        for (key, value) in &launch.env {
            cmd.env(key, value);
        }
    }
    #[cfg(unix)]
    {
        apply_utf8_locale(&mut cmd);
        enable_utf8_input(pair.master.as_ref());
        // AppImage кладёт свой libffi в LD_LIBRARY_PATH, и системный node грузит его оттуда.
        #[cfg(target_os = "linux")]
        apply_appimage_host_env(&mut cmd);
    }
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let capture: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>> = Arc::new(Mutex::new(None));
    let (startup_tx, startup_rx) = mpsc::channel::<Vec<u8>>();
    if agent && launch.dir.is_some() {
        if let Ok(mut guard) = capture.lock() {
            *guard = Some(startup_tx);
        }
    }
    spawn_reader(reader, capture.clone(), on_data, on_exit);

    let child = match pair.slave.spawn_command(cmd) {
        Ok(child) => child,
        Err(error) => {
            if let Some(dir) = &launch.dir {
                let _ = fs::remove_dir_all(dir);
            }
            return Err(error.to_string());
        }
    };
    drop(pair.slave);

    let session = Arc::new(Session {
        cwd: cwd.to_path_buf(),
        agent,
        master: Mutex::new(pair.master),
        writer: Mutex::new(writer),
        child: Mutex::new(child),
        capture,
        run_lock: Arc::new(AsyncMutex::new(())),
        last_cwd: Mutex::new(cwd.to_string_lossy().into_owned()),
        run_ctl: Mutex::new(RunCtl::default()),
        marker_hook: AtomicBool::new(false),
        expects_c: AtomicBool::new(launch.expects_c),
        fish_shell: AtomicBool::new(matches!(prompt_shell(shell), Some(PromptShell::Fish))),
        powershell_shell: AtomicBool::new(matches!(prompt_shell(shell), Some(PromptShell::PowerShell))),
        shell_gone: AtomicBool::new(false),
        marker_nonce: if agent { nonce } else { String::new() },
        last_seq: AtomicU64::new(0),
        needs_sync: AtomicBool::new(false),
        integration_dir: Mutex::new(launch.dir),
        boot_log: Mutex::new(String::new()),
        last_raw: Mutex::new(String::new()),
        pending: Mutex::new(None),
    });
    if agent && session.integration_dir.lock().ok().and_then(|guard| guard.clone()).is_some() {
        if let Some(seq) = wait_for_startup_marker(&session, &startup_rx) {
            session.last_seq.store(seq, Ordering::Release);
            session.marker_hook.store(true, Ordering::Release);
        }
        let _ = lock(&session.capture).map(|mut guard| *guard = None);
    }
    Ok(session)
}

fn new_nonce() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:x}{:x}", std::process::id())
}

#[derive(Clone, Copy)]
enum PromptShell {
    Bash,
    Zsh,
    Fish,
    PowerShell,
}

fn prompt_shell(shell: &str) -> Option<PromptShell> {
    let name = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    match name.to_ascii_lowercase().as_str() {
        "bash" => Some(PromptShell::Bash),
        "zsh" => Some(PromptShell::Zsh),
        "fish" => Some(PromptShell::Fish),
        "pwsh" | "pwsh.exe" | "powershell" | "powershell.exe" => Some(PromptShell::PowerShell),
        _ => None,
    }
}

struct DoneMarker {
    /// Индекс начала OSC-последовательности.
    start: usize,
    seq: u64,
    code: i32,
    cwd: String,
}

/// Как запускать оболочку агента: аргументы, переменные и каталог init-скриптов.
struct ShellLaunch {
    args: Vec<String>,
    env: Vec<(String, String)>,
    dir: Option<PathBuf>,
    /// true, когда оболочка печатает маркер C перед выполнением команды.
    expects_c: bool,
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// `-f`, `--norc` и похожие флаги тестов: хуки ставим, пользовательский rc не читаем.
fn clean_user_rc(shell_args: &[&str]) -> bool {
    shell_args.iter().any(|arg| {
        matches!(
            *arg,
            "-f" | "--norc" | "--noprofile" | "--no-rcs" | "--no-config" | "--no-global-rcs"
        )
    })
}

fn user_dot_dir(shell_args: &[&str], override_dir: Option<&Path>) -> Option<PathBuf> {
    if clean_user_rc(shell_args) {
        return None;
    }
    if let Some(dir) = override_dir {
        return Some(dir.to_path_buf());
    }
    if let Some(dir) = std::env::var_os("ZDOTDIR") {
        return Some(PathBuf::from(dir));
    }
    std::env::var_os("HOME").map(PathBuf::from)
}

#[cfg(unix)]
fn write_private(path: &Path, body: &str) -> Result<(), String> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(body.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn write_private(path: &Path, body: &str) -> Result<(), String> {
    std::fs::write(path, body).map_err(|e| e.to_string())
}

fn plain_launch(shell_args: &[&str]) -> ShellLaunch {
    ShellLaunch {
        args: shell_args.iter().map(|arg| (*arg).to_string()).collect(),
        env: Vec::new(),
        dir: None,
        expects_c: false,
    }
}

/// Init-скрипты оболочки. В PTY не пишется ни одной служебной строки: xterm показывает только команды агента.
fn prepare_shell_integration(
    shell: &str,
    shell_args: &[&str],
    nonce: &str,
    user_rc_dir: Option<&Path>,
) -> ShellLaunch {
    let Some(kind) = prompt_shell(shell) else {
        return plain_launch(shell_args);
    };
    let dir = std::env::temp_dir().join(format!("icoder-shell-{nonce}"));
    if fs::create_dir_all(&dir).is_err() {
        return plain_launch(shell_args);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    let user = user_dot_dir(shell_args, user_rc_dir);
    let built = match kind {
        PromptShell::Zsh => prepare_zsh(&dir, user.as_deref(), clean_user_rc(shell_args)),
        PromptShell::Bash => prepare_bash(&dir, user.is_some()),
        PromptShell::Fish => prepare_fish(&dir, user.is_some()),
        PromptShell::PowerShell => prepare_powershell(&dir),
    };
    if let Err(error) = built {
        let _ = fs::remove_dir_all(&dir);
        eprintln!("shell integration skipped: {error}");
        return plain_launch(shell_args);
    }
    let mut env = Vec::new();
    if let Some(user) = user {
        env.push(("ICODER_USER_RC".to_string(), user.to_string_lossy().into_owned()));
    }
    let args = match kind {
        PromptShell::Zsh => {
            env.push(("ZDOTDIR".to_string(), dir.to_string_lossy().into_owned()));
            if clean_user_rc(shell_args) {
                vec!["--no-global-rcs".to_string()]
            } else {
                vec!["-l".to_string()]
            }
        }
        PromptShell::Bash => {
            let init = dir.join("bashrc").to_string_lossy().into_owned();
            if clean_user_rc(shell_args) {
                vec!["--noprofile".to_string(), "--rcfile".to_string(), init, "-i".to_string()]
            } else {
                vec!["--rcfile".to_string(), init, "-i".to_string()]
            }
        }
        PromptShell::Fish => {
            let init = dir.join("init.fish").to_string_lossy().into_owned();
            let source = format!("source {}", shell_quote(&init));
            if clean_user_rc(shell_args) {
                vec!["--no-config".to_string(), "-C".to_string(), source]
            } else {
                vec!["-l".to_string(), "-C".to_string(), source]
            }
        }
        PromptShell::PowerShell => {
            let init = dir.join("init.ps1").to_string_lossy().replace('\'', "''");
            vec![
                "-NoLogo".to_string(),
                "-NoProfile".to_string(),
                "-ExecutionPolicy".to_string(),
                "Bypass".to_string(),
                "-NoExit".to_string(),
                "-Command".to_string(),
                format!(". '{init}'"),
            ]
        }
    };
    let expects_c = match kind {
        PromptShell::Zsh | PromptShell::Fish | PromptShell::PowerShell => true,
        PromptShell::Bash => bash_supports_ps0(shell),
    };
    ShellLaunch { args, env, dir: Some(dir), expects_c }
}

fn prepare_zsh(dir: &Path, _user: Option<&Path>, _clean: bool) -> Result<(), String> {
    // Функции живут в .zshenv: он выполняется и для login, и без него.
    // Хук precmd стоит первым и возвращает исходный $?, чтобы Starship и другие rc его не затёрли.
    let zshenv = r#"
export ICODER_ZDOTDIR="$ZDOTDIR"
if [[ -n "${ICODER_USER_RC:-}" && -f "$ICODER_USER_RC/.zshenv" ]]; then
  source "$ICODER_USER_RC/.zshenv"
fi
export ZDOTDIR="$ICODER_ZDOTDIR"
export AI_AGENT=i-coder
__ic_pre() {
  printf '\033]633;IC:%s:C\007' "$ICODER_NONCE"
}
__ic_post() {
  local ec=$?
  HISTFILE=/dev/null
  unsetopt banghist
  export AI_AGENT=i-coder
  ICODER_SEQ=$(( ${ICODER_SEQ:-0} + 1 ))
  printf '\033]633;IC:%s:D:%d:%d:%s\007' "$ICODER_NONCE" "$ICODER_SEQ" "$ec" "$PWD"
  return $ec
}
__ic_install() {
  typeset -g PROMPT_EOL_MARK=''
  typeset -g HISTFILE=/dev/null
  unsetopt banghist
  export AI_AGENT=i-coder
  typeset -ga preexec_functions
  typeset -ga precmd_functions
  if [[ "${preexec_functions[1]:-}" != __ic_pre ]]; then
    preexec_functions=(__ic_pre ${preexec_functions[@]})
  fi
  if [[ "${precmd_functions[1]:-}" != __ic_post ]]; then
    precmd_functions=(__ic_post ${precmd_functions[@]})
  fi
}
"#;
    let zprofile = r#"
if [[ -n "${ICODER_USER_RC:-}" && -f "$ICODER_USER_RC/.zprofile" ]]; then
  source "$ICODER_USER_RC/.zprofile"
fi
export ZDOTDIR="$ICODER_ZDOTDIR"
"#;
    let zshrc = r#"
if [[ -n "${ICODER_USER_RC:-}" && -f "$ICODER_USER_RC/.zshrc" ]]; then
  source "$ICODER_USER_RC/.zshrc"
fi
export ZDOTDIR="$ICODER_ZDOTDIR"
__ic_install
if [[ ! -o login && -n "${ICODER_USER_RC:-}" ]]; then
  export ZDOTDIR="$ICODER_USER_RC"
fi
"#;
    let zlogin = r#"
if [[ -n "${ICODER_USER_RC:-}" && -f "$ICODER_USER_RC/.zlogin" ]]; then
  source "$ICODER_USER_RC/.zlogin"
fi
export ZDOTDIR="$ICODER_ZDOTDIR"
__ic_install
if [[ -n "${ICODER_USER_RC:-}" ]]; then
  export ZDOTDIR="$ICODER_USER_RC"
fi
"#;
    write_private(&dir.join(".zshenv"), zshenv)?;
    write_private(&dir.join(".zprofile"), zprofile)?;
    write_private(&dir.join(".zshrc"), zshrc)?;
    write_private(&dir.join(".zlogin"), zlogin)?;
    Ok(())
}

fn bash_supports_ps0(shell: &str) -> bool {
    let Ok(output) = ProcessCommand::new(shell)
        .args(["-c", "printf '%s.%s' \"${BASH_VERSINFO[0]}\" \"${BASH_VERSINFO[1]}\""])
        .output()
    else {
        return false;
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut parts = text.trim().split('.');
    let major: u32 = parts.next().and_then(|part| part.parse().ok()).unwrap_or(0);
    let minor: u32 = parts.next().and_then(|part| part.parse().ok()).unwrap_or(0);
    major > 4 || (major == 4 && minor >= 4)
}

fn prepare_bash(dir: &Path, _source_user: bool) -> Result<(), String> {
    // --rcfile подменяет ~/.bashrc. Профили читаем сами, хук ставим после них.
    // PS0 есть с bash 4.4; в bash 3.2 переменная просто игнорируется, маркер C не печатается.
    let bashrc = r#"
if [ -n "${ICODER_USER_RC:-}" ]; then
  if [ -f /etc/profile ]; then . /etc/profile; fi
  if [ -f "$HOME/.bash_profile" ]; then
    . "$HOME/.bash_profile"
  elif [ -f "$HOME/.bash_login" ]; then
    . "$HOME/.bash_login"
  elif [ -f "$HOME/.profile" ]; then
    . "$HOME/.profile"
  fi
  if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi
fi
__ic_post() {
  local ec=$?
  HISTFILE=/dev/null
  set +H
  export AI_AGENT=i-coder
  ICODER_SEQ=$(( ${ICODER_SEQ:-0} + 1 ))
  printf '\033]633;IC:%s:D:%d:%d:%s\007' "$ICODER_NONCE" "$ICODER_SEQ" "$ec" "$PWD"
  return $ec
}
PS0="$(printf '\033]633;IC:%s:C\007' "$ICODER_NONCE")"
HISTFILE=/dev/null
set +H
export AI_AGENT=i-coder
if declare -p PROMPT_COMMAND 2>/dev/null | grep -q 'declare -a'; then
  PROMPT_COMMAND=(__ic_post "${PROMPT_COMMAND[@]}")
else
  PROMPT_COMMAND="__ic_post${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
fi
"#;
    write_private(&dir.join("bashrc"), bashrc)?;
    Ok(())
}

fn prepare_fish(dir: &Path, _source_user: bool) -> Result<(), String> {
    // fish -l уже прочитал конфиг пользователя до -C. Здесь только хуки и стартовый маркер.
    let init = r#"
set -g fish_history ''
set -g ICODER_SEQ 0
set -gx AI_AGENT i-coder
function __ic_pre --on-event fish_preexec
    printf '\033]633;IC:%s:C\007' $ICODER_NONCE
end
function __ic_post --on-event fish_postexec
    set -l ec $status
    set -gx AI_AGENT i-coder
    set -g ICODER_SEQ (math $ICODER_SEQ + 1)
    printf '\033]633;IC:%s:D:%d:%d:%s\007' $ICODER_NONCE $ICODER_SEQ $ec $PWD
end
set -g ICODER_SEQ 1
printf '\033]633;IC:%s:D:1:0:%s\007' $ICODER_NONCE $PWD
"#;
    write_private(&dir.join("init.fish"), init)?;
    Ok(())
}

fn prepare_powershell(dir: &Path) -> Result<(), String> {
    // Профиль пользователя агент не читает: хуки и UTF-8 ставим сами.
    // Маркер C печатает обёртка PSConsoleHostReadLine, маркер D — prompt.
    // PSReadLine в Windows PowerShell 5.1 грузится уже после -Command и может
    // перезаписать PSConsoleHostReadLine, поэтому хук ставится снова из prompt.
    let init = r#"
$utf8 = New-Object System.Text.UTF8Encoding $false
try {
  [Console]::InputEncoding = $utf8
  [Console]::OutputEncoding = $utf8
  $OutputEncoding = $utf8
} catch {}
try { if ($PSVersionTable.PSVersion.Major -lt 6) { cmd /c 'chcp 65001 >nul' } } catch {}
try { Set-PSReadLineOption -HistorySaveStyle SaveNothing } catch {}
$global:ICODER_SEQ = 1
function global:__IcEmit([string]$Body) {
  [Console]::Out.Write(([char]27).ToString() + ']633;IC:' + $Body + ([char]7).ToString())
}
$global:__IcOrigReadLine = $null
function global:__IcReadLineHook {
  if ($global:__IcOrigReadLine) {
    $line = & $global:__IcOrigReadLine
  } else {
    $line = [Console]::In.ReadLine()
  }
  if ($null -ne $line -and $line.Length -gt 0) {
    __IcEmit ($env:ICODER_NONCE + ':C')
  }
  return $line
}
function global:__IcEnsureReadLineHook {
  $current = $null
  if (Test-Path Function:\PSConsoleHostReadLine) {
    $current = ${function:PSConsoleHostReadLine}
  }
  if ($null -ne $current -and $current.ToString() -like '*__IcEmit*') {
    return
  }
  if ($null -ne $current) {
    $global:__IcOrigReadLine = $current
  }
  Set-Item -Path Function:\global:PSConsoleHostReadLine -Value ${function:__IcReadLineHook}
}
function global:prompt {
  __IcEnsureReadLineHook
  try { Set-PSReadLineOption -HistorySaveStyle SaveNothing } catch {}
  $ok = $?
  $native = $LASTEXITCODE
  $ec = 0
  if ($null -ne $native) { $ec = [int]$native }
  if (-not $ok -and $ec -eq 0) { $ec = 1 }
  $global:LASTEXITCODE = 0
  $global:ICODER_SEQ = [int]$global:ICODER_SEQ + 1
  $cwd = (Get-Location).Path
  __IcEmit ($env:ICODER_NONCE + ':D:' + $global:ICODER_SEQ + ':' + $ec + ':' + $cwd)
  return "PS $cwd> "
}
__IcEnsureReadLineHook
__IcEmit ($env:ICODER_NONCE + ':D:1:0:' + (Get-Location).Path)
"#;
    write_private(&dir.join("init.ps1"), init)?;
    Ok(())
}

/// Интерактивный PTY выполняет одну законченную команду на приглашение.
/// Heredoc и команды после терминатора иначе дают маркер D после первой команды,
/// и захват закрывается до хвоста скрипта. `{ }` / `begin` оставляют `cd` в том же шелле.
fn wrap_multiline_command(command: &str, fish: bool, powershell: bool) -> String {
    let command = command.trim_end_matches(['\r', '\n']);
    if !command.contains('\n') {
        return command.to_string();
    }
    if powershell {
        format!(". {{\n{command}\n}}")
    } else if fish {
        format!("begin\n{command}\nend")
    } else {
        format!("{{\n{command}\n}}")
    }
}

/// Enter для PTY: PowerShell принимает строку по CR, Unix-оболочка — по LF.
fn pty_enter(powershell: bool) -> &'static str {
    if powershell {
        "\r"
    } else {
        "\n"
    }
}

/// Текст команды для записи в PTY. У PowerShell внутренние LF становятся CR,
/// иначе PSReadLine оставляет незакрытый блок на приглашении `>>`.
fn pty_command_text(command: &str, powershell: bool) -> String {
    let command = command.trim_end_matches(['\r', '\n']);
    if powershell {
        command.replace("\r\n", "\n").replace('\n', "\r")
    } else {
        command.to_string()
    }
}

/// Хук уже стоит: в PTY уходит только команда. Иначе маркер D печатает следующая строка, без префикса в самой команде.
fn command_line(command: &str, nonce: &str, seq: u64, hook: bool, powershell: bool) -> String {
    let command = pty_command_text(command, powershell);
    let enter = pty_enter(powershell);
    if hook {
        return format!("{command}{enter}");
    }
    if powershell {
        return format!(
            "{command}{enter}$__ic_ok=$?; $__ic_n=$LASTEXITCODE; $__ic_ec= if ($null -ne $__ic_n) {{ [int]$__ic_n }} elseif ($__ic_ok) {{ 0 }} else {{ 1 }}; [Console]::Out.Write(([char]27).ToString() + ']633;IC:{nonce}:D:{seq}:' + $__ic_ec + ':' + (Get-Location).Path + ([char]7).ToString()){enter}"
        );
    }
    format!("{command}\nprintf '\\033]633;IC:{nonce}:D:{seq}:%d:%s\\007' \"$?\" \"$PWD\"\n")
}

/// Ждёт стартовый маркер D и возвращает наибольший уже напечатанный номер.
fn wait_for_startup_marker(session: &Session, rx: &mpsc::Receiver<Vec<u8>>) -> Option<u64> {
    let started = Instant::now();
    let mut last_data = Instant::now();
    let mut buf: Vec<u8> = Vec::new();
    let mut best: Option<u64> = None;
    let seq = loop {
        let text = String::from_utf8_lossy(&buf);
        if let Some(seq) = highest_done_seq(&text, &session.marker_nonce) {
            best = Some(seq);
        }
        drop(text);
        if best.is_some() && last_data.elapsed() >= HOOK_SETTLE {
            break best;
        }
        if started.elapsed() >= HOOK_TIMEOUT || child_exit_code(session).is_some() {
            break best;
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(chunk) => {
                buf.extend_from_slice(&chunk);
                last_data = Instant::now();
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break best,
        }
    };
    if let Ok(mut boot) = session.boot_log.lock() {
        *boot = String::from_utf8_lossy(&buf).into_owned();
    }
    seq
}

fn spawn_reader(
    mut reader: Box<dyn Read + Send>,
    capture: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>,
    on_data: Option<Channel>,
    on_exit: Option<Box<dyn FnOnce() + Send>>,
) {
    thread::spawn(move || {
        let mut buf = vec![0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = buf[..n].to_vec();
                    if let Ok(guard) = capture.lock() {
                        if let Some(tx) = guard.as_ref() {
                            let _ = tx.send(chunk.clone());
                        }
                    }
                    if let Some(on_data) = &on_data {
                        let _ = on_data.send(InvokeResponseBody::Raw(chunk));
                    }
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        if let Some(on_exit) = on_exit {
            on_exit();
        }
    });
}

fn kill_session(session: &Session) {
    if let Ok(mut child) = session.child.lock() {
        let _ = child.kill();
    }
}

/// Открывает терминал. `agent: true` разрешает `agent_run_command` для этого сеанса.
#[tauri::command]
pub fn terminal_open(
    app: AppHandle,
    state: State<'_, TerminalState>,
    cwd: String,
    cols: u16,
    rows: u16,
    agent: bool,
    on_data: Channel,
) -> Result<TerminalOpenResult, String> {
    let path = PathBuf::from(&cwd);
    if !path.is_absolute() || !path.is_dir() {
        return Err("Нужна существующая папка проекта".into());
    }
    let id = new_id(&state);
    let exit_id = id.clone();
    let exit_app = app.clone();
    let exit_input_id = exit_id.clone();
    #[cfg(windows)]
    let windows_args = windows_user_shell_args();
    #[cfg(windows)]
    let shell_args: Vec<&str> = windows_args.iter().map(String::as_str).collect();
    #[cfg(not(windows))]
    let shell_args: Vec<&str> = vec!["-l"];
    let session = spawn_session(
        &path,
        cols,
        rows,
        agent,
        &default_shell(),
        &shell_args,
        None,
        Some(on_data),
        Some(Box::new(move || {
            input_socket::disconnect_session(&exit_input_id);
            if let Ok(mut sessions) = exit_app.state::<TerminalState>().sessions.lock() {
                sessions.remove(&exit_id);
            }
            let _ = exit_app.emit("terminal-exit", ExitEvent { id: exit_id });
        })),
    )?;
    lock(&state.sessions)?.insert(id.clone(), session.clone());
    let input_url = match input_socket::shared_server() {
        Some(server) => {
            let writing = session;
            server.register(
                id.clone(),
                Arc::new(move |data| {
                    write_session_bytes(&writing, data).map_err(|message| {
                        std::io::Error::new(std::io::ErrorKind::Other, message)
                    })
                }),
            );
            server.url_for(&id)
        }
        None => String::new(),
    };
    Ok(TerminalOpenResult { id, input_url })
}

fn write_session_bytes(session: &Session, data: &[u8]) -> Result<(), String> {
    let mut writer = lock(&session.writer)?;
    writer.write_all(data).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

/// Ввод человека в пользовательский терминал. Агент сюда не ходит.
/// Запасной путь, если локальный сокет не открылся.
#[tauri::command]
pub fn terminal_write(id: String, data: String, state: State<'_, TerminalState>) -> Result<(), String> {
    let session = find_session(&state, &id)?;
    write_session_bytes(&session, data.as_bytes())
}

#[tauri::command]
pub fn terminal_resize(id: String, cols: u16, rows: u16, state: State<'_, TerminalState>) -> Result<(), String> {
    let session = find_session(&state, &id)?;
    let master = lock(&session.master)?;
    master.resize(pty_size(cols, rows)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_close(id: String, state: State<'_, TerminalState>) -> Result<(), String> {
    input_socket::disconnect_session(&id);
    let removed = lock(&state.sessions)?.remove(&id);
    if let Some(session) = removed {
        kill_session(&session);
    }
    Ok(())
}

/// Закрывает все сеансы, например при смене проекта.
#[tauri::command]
pub fn terminal_close_all(state: State<'_, TerminalState>) -> Result<(), String> {
    input_socket::disconnect_all();
    let sessions: Vec<Arc<Session>> = lock(&state.sessions)?.drain().map(|(_, s)| s).collect();
    for session in sessions {
        kill_session(&session);
    }
    Ok(())
}

/// Ответ пользователя на карточку подтверждения из чата.
#[tauri::command]
pub fn terminal_approval_respond(id: String, approved: bool, state: State<'_, TerminalState>) -> Result<(), String> {
    let tx = lock(&state.approvals)?
        .remove(&id)
        .ok_or_else(|| "Нет активного запроса на подтверждение".to_string())?;
    let _ = tx.send(approved);
    Ok(())
}

/// Команда агента. Путь агента в PTY: проверка политики, подтверждение при риске, выполнение с маркером.
/// `run_token` связывает этот запуск с `agent_cancel_command`: кнопка «Стоп» бьёт только его.
#[tauri::command]
pub async fn agent_run_command(
    app: AppHandle,
    state: State<'_, TerminalState>,
    session_id: String,
    command: String,
    run_token: String,
) -> Result<AgentRunResult, String> {
    let command = command.trim().to_string();
    if command.is_empty() {
        return Err("Пустая команда".into());
    }
    if command.len() > MAX_COMMAND_BYTES {
        return Err("Слишком длинная команда".into());
    }
    if command.contains('\0') {
        return Err("Команда содержит недопустимый символ".into());
    }

    let session = find_session(&state, &session_id)?;
    if !session.agent {
        return Err("Команды агента выполняются только в терминале агента".into());
    }

    if let Some(err) = syntax_check_stderr(&command) {
        return Ok(syntax_failed(&err, current_cwd(&session)));
    }
    if has_pending(&session) {
        if run_is_cancelled(&session) {
            let run_lock = session.run_lock.clone();
            let _guard = run_lock.lock().await;
            let leftover = session.clone();
            let finished = tokio::task::spawn_blocking(move || poll_marked(&leftover, POLL_WAIT))
                .await
                .map_err(|e| e.to_string())??;
            leave_command(&session);
            if finished.still_running {
                return Ok(refused(
                    "The previous command is still running. Do not start another command. Tell the user you are waiting, then emit <poll_command/>.",
                    current_cwd(&session),
                ));
            }
        } else {
            return Ok(refused(
                "The previous command is still running. Do not start another command. Tell the user you are waiting, then emit <poll_command/>.",
                current_cwd(&session),
            ));
        }
    }

    enter_command(&session, &run_token);
    let _leave = LeaveCommand(session.clone());

    let cwd = current_cwd(&session);
    match policy::check(&command, &session.cwd, Path::new(&cwd)) {
        policy::Verdict::Allow => {}
        policy::Verdict::Ask(reasons) => {
            match request_approval(&app, &state, &session_id, &command, reasons).await {
                Ok(true) => {}
                Ok(false) => {
                    return Ok(refused("Команда отклонена пользователем", current_cwd(&session)));
                }
                Err(message) if message == APPROVAL_TIMEOUT_ERROR => {
                    return Ok(refused(
                        "Превышено время ожидания подтверждения. Не повторяй эту команду без явного ответа пользователя.",
                        current_cwd(&session),
                    ));
                }
                Err(message) => return Err(message),
            }
        }
        policy::Verdict::Unparsed => {
            return Ok(unparsed_failed(current_cwd(&session)));
        }
    }

    let run_lock = session.run_lock.clone();
    let _guard = run_lock.lock().await;
    tokio::task::spawn_blocking(move || run_marked(&session, &command))
        .await
        .map_err(|e| e.to_string())?
}

/// Опрос незавершённой команды. Ждёт до 30 секунд и не пишет новую команду в PTY.
#[tauri::command]
pub async fn agent_poll_command(
    state: State<'_, TerminalState>,
    session_id: String,
    run_token: String,
) -> Result<AgentRunResult, String> {
    let session = find_session(&state, &session_id)?;
    if !session.agent {
        return Err("Команды агента выполняются только в терминале агента".into());
    }
    if !has_pending(&session) {
        return Ok(refused(
            "No command is running. Emit <run_command> instead of <poll_command/>.",
            current_cwd(&session),
        ));
    }
    if let Ok(mut ctl) = session.run_ctl.lock() {
        if !run_token.is_empty() {
            ctl.token = run_token;
        }
    }
    let run_lock = session.run_lock.clone();
    let _guard = run_lock.lock().await;
    let result = tokio::task::spawn_blocking(move || poll_marked(&session, POLL_WAIT))
        .await
        .map_err(|e| e.to_string())??;
    if !result.still_running {
        let session = find_session(&state, &session_id)?;
        leave_command(&session);
    }
    Ok(result)
}

/// Кнопка «Стоп»: мягко завершает команду с тем же `run_token`, оболочку сеанса не закрывает.
#[tauri::command]
pub fn agent_cancel_command(
    session_id: String,
    run_token: String,
    state: State<'_, TerminalState>,
) -> Result<(), String> {
    let Ok(session) = find_session(&state, &session_id) else {
        return Ok(());
    };
    if request_cancel(&session, &run_token) {
        write_intr(&session);
    }
    Ok(())
}

struct LeaveCommand(Arc<Session>);

impl Drop for LeaveCommand {
    fn drop(&mut self) {
        if has_pending(&self.0) {
            return;
        }
        leave_command(&self.0);
    }
}

fn has_pending(session: &Session) -> bool {
    session
        .pending
        .lock()
        .map(|guard| guard.is_some())
        .unwrap_or(false)
}

fn enter_command(session: &Session, token: &str) {
    if let Ok(mut ctl) = session.run_ctl.lock() {
        ctl.token = token.to_string();
        ctl.active = false;
    }
}

fn leave_command(session: &Session) {
    if let Ok(mut ctl) = session.run_ctl.lock() {
        ctl.token.clear();
        ctl.active = false;
    }
}

/// true — команда уже в PTY, нужно послать Ctrl+C. Иначе отмена запоминается и команда не стартует.
fn request_cancel(session: &Session, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let Ok(mut ctl) = session.run_ctl.lock() else {
        return false;
    };
    ctl.cancel_token = token.to_string();
    ctl.token == token && ctl.active
}

fn begin_run(session: &Session) -> bool {
    let Ok(mut ctl) = session.run_ctl.lock() else {
        return false;
    };
    if !ctl.token.is_empty() && ctl.cancel_token == ctl.token {
        return false;
    }
    ctl.active = true;
    true
}

fn end_run(session: &Session) {
    if let Ok(mut ctl) = session.run_ctl.lock() {
        ctl.active = false;
    }
}

fn run_is_cancelled(session: &Session) -> bool {
    session
        .run_ctl
        .lock()
        .map(|ctl| !ctl.token.is_empty() && ctl.cancel_token == ctl.token)
        .unwrap_or(false)
}

fn write_intr(session: &Session) {
    if let Ok(mut writer) = session.writer.lock() {
        let _ = writer.write_all(b"\x03");
        let _ = writer.flush();
    }
}

/// SIGTERM/SIGKILL группе переднего плана. Группу самой оболочки не трогаем.
fn signal_foreground(session: &Session, sig: i32) {
    #[cfg(unix)]
    {
        let pgrp = {
            let Ok(master) = session.master.lock() else {
                return;
            };
            let Some(pgrp) = master.process_group_leader() else {
                return;
            };
            pgrp
        };
        let shell = {
            let Ok(child) = session.child.lock() else {
                return;
            };
            child.process_id().map(|pid| pid as i32).unwrap_or(0)
        };
        if pgrp <= 0 || pgrp == shell {
            return;
        }
        unsafe {
            libc::kill(-pgrp, sig);
        }
    }
    #[cfg(windows)]
    {
        let _ = sig;
        kill_windows_command_tree(session);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (session, sig);
    }
}

/// Завершает потомков оболочки, саму оболочку сеанса не трогает.
#[cfg(windows)]
fn kill_windows_command_tree(session: &Session) {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};

    let shell = {
        let Ok(child) = session.child.lock() else {
            return;
        };
        child.process_id().unwrap_or(0)
    };
    if shell == 0 {
        return;
    }

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut pairs: Vec<(u32, u32)> = Vec::new();
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                pairs.push((entry.th32ProcessID, entry.th32ParentProcessID));
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);

        let mut targets: Vec<u32> = Vec::new();
        let mut stack = vec![shell];
        while let Some(parent) = stack.pop() {
            for (pid, ppid) in &pairs {
                if *ppid == parent && *pid != shell && !targets.contains(pid) {
                    targets.push(*pid);
                    stack.push(*pid);
                }
            }
        }
        for pid in targets {
            let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if handle.is_null() {
                continue;
            }
            let _ = TerminateProcess(handle, 1);
            CloseHandle(handle);
        }
    }
}

fn cancelled_result(session: &Session, output: String, truncated: bool, cwd: Option<String>) -> AgentRunResult {
    let cwd = cwd.unwrap_or_else(|| current_cwd(session));
    if let Ok(mut last) = lock(&session.last_cwd) {
        *last = cwd.clone();
    }
    AgentRunResult {
        output,
        stderr: "Command cancelled by the user.".to_string(),
        cwd,
        exit_code: EXIT_CANCELLED,
        timed_out: false,
        truncated,
        still_running: false,
        elapsed_sec: 0,
    }
}

async fn request_approval(
    app: &AppHandle,
    state: &TerminalState,
    session_id: &str,
    command: &str,
    reasons: Vec<String>,
) -> Result<bool, String> {
    let id = new_id(state);
    let (tx, rx) = oneshot::channel();
    lock(&state.approvals)?.insert(id.clone(), tx);

    let request = ApprovalRequest {
        id: id.clone(),
        session_id: session_id.to_string(),
        command: command.to_string(),
        reasons,
    };
    if let Err(e) = app.emit("terminal-approval-request", request) {
        lock(&state.approvals)?.remove(&id);
        return Err(e.to_string());
    }

    let result = tokio::time::timeout(APPROVAL_TIMEOUT, rx).await;
    lock(&state.approvals)?.remove(&id);
    match result {
        Ok(Ok(approved)) => Ok(approved),
        Ok(Err(_)) => Ok(false),
        Err(_) => Err(APPROVAL_TIMEOUT_ERROR.into()),
    }
}

enum Outcome {
    Done {
        output_start: usize,
        output_end: usize,
        code: i32,
        cwd: String,
        seq: u64,
        strip_echo: bool,
        cancelled: bool,
    },
    Exited { code: i32 },
    Cancelled,
}

enum CancelPhase {
    None,
    Intr(Instant),
    Term(Instant),
    Kill(Instant),
}

struct EndRun<'a>(&'a Session);

impl Drop for EndRun<'_> {
    fn drop(&mut self) {
        if has_pending(self.0) {
            return;
        }
        end_run(self.0);
    }
}

enum WaitEnd {
    Outcome(Outcome),
    StillRunning,
}

/// Пишет команду и маркер с кодом возврата, ждёт маркер в выводе.
fn run_marked(session: &Session, command: &str) -> Result<AgentRunResult, String> {
    run_marked_wait(session, command, FIRST_WAIT)
}

fn run_marked_wait(session: &Session, command: &str, wait: Duration) -> Result<AgentRunResult, String> {
    if !begin_run(session) {
        return Ok(cancelled_result(session, String::new(), false, None));
    }
    let _end = EndRun(session);

    if session.shell_gone.load(Ordering::Acquire) {
        return Err("Терминал агента уже завершён, откройте его заново".into());
    }
    if child_exit_code(session).is_some() {
        return Err("Терминал агента уже завершён, откройте его заново".into());
    }

    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    *lock(&session.capture)? = Some(tx);
    drain_stale_marker(session, &rx);

    let hook = session.marker_hook.load(Ordering::Acquire);
    let seq = session.last_seq.load(Ordering::Acquire).saturating_add(1);
    let powershell = session.powershell_shell.load(Ordering::Acquire);
    let pty_command = wrap_multiline_command(
        command,
        session.fish_shell.load(Ordering::Acquire),
        powershell,
    );
    let line = command_line(&pty_command, &session.marker_nonce, seq, hook, powershell);
    {
        let mut writer = lock(&session.writer)?;
        writer.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
    }

    let started = Instant::now();
    let mut buf: Vec<u8> = Vec::new();
    let require_c = hook && session.expects_c.load(Ordering::Acquire);
    match wait_for_marker(session, &rx, &mut buf, Instant::now() + wait, require_c)? {
        WaitEnd::StillRunning => {
            let text = String::from_utf8_lossy(&buf).into_owned();
            if let Ok(mut raw) = session.last_raw.lock() {
                *raw = text.clone();
            }
            let (output, truncated) = finish_output(&text, Some(command));
            *lock(&session.pending)? = Some(PendingRun {
                command: command.to_string(),
                started,
                buf,
                rx,
                require_c,
            });
            Ok(still_running_result(session, output, truncated, started))
        }
        WaitEnd::Outcome(outcome) => finish_wait(session, command, &buf, outcome),
    }
}

fn poll_marked(session: &Session, wait: Duration) -> Result<AgentRunResult, String> {
    poll_marked_wait(session, wait)
}

fn poll_marked_wait(session: &Session, wait: Duration) -> Result<AgentRunResult, String> {
    let mut pending = lock(&session.pending)?
        .take()
        .ok_or_else(|| "No command is running".to_string())?;
    let _end = EndRun(session);
    match wait_for_marker(
        session,
        &pending.rx,
        &mut pending.buf,
        Instant::now() + wait,
        pending.require_c,
    ) {
        Err(err) => {
            *lock(&session.pending)? = Some(pending);
            Err(err)
        }
        Ok(WaitEnd::StillRunning) => {
            let text = String::from_utf8_lossy(&pending.buf).into_owned();
            if let Ok(mut raw) = session.last_raw.lock() {
                *raw = text.clone();
            }
            let (output, truncated) = finish_output(&text, Some(&pending.command));
            let started = pending.started;
            *lock(&session.pending)? = Some(pending);
            Ok(still_running_result(session, output, truncated, started))
        }
        Ok(WaitEnd::Outcome(outcome)) => {
            let command = pending.command.clone();
            finish_wait(session, &command, &pending.buf, outcome)
        }
    }
}

fn wait_for_marker(
    session: &Session,
    rx: &mpsc::Receiver<Vec<u8>>,
    buf: &mut Vec<u8>,
    deadline: Instant,
    require_c: bool,
) -> Result<WaitEnd, String> {
    let mut cancel_phase = CancelPhase::None;
    let mut last_data = Instant::now();
    loop {
        if let Some(done) = completed_marker(session, buf, require_c, last_data) {
            return Ok(WaitEnd::Outcome(done));
        }
        if matches!(cancel_phase, CancelPhase::Kill(at) if at.elapsed() >= CANCEL_KILL_WAIT) {
            return Ok(WaitEnd::Outcome(Outcome::Cancelled));
        }
        if run_is_cancelled(session) || !matches!(cancel_phase, CancelPhase::None) {
            cancel_phase = advance_cancel(session, cancel_phase);
        } else if Instant::now() < deadline {
            // keep waiting
        } else if matches!(cancel_phase, CancelPhase::None) {
            // D без C уже в буфере: строка отвергнута до preexec, ждём тишину, а не still_running.
            if !(require_c && rejected_line_marker(session, buf).is_some() && last_data.elapsed() < HOOK_SETTLE)
            {
                return Ok(WaitEnd::StillRunning);
            }
        }
        if let Some(code) = child_exit_code(session) {
            drain_capture(rx, buf);
            if let Some(done) = completed_marker(session, buf, require_c, last_data) {
                return Ok(WaitEnd::Outcome(done));
            }
            if require_c {
                if let Some(marker) = rejected_line_marker(session, buf) {
                    let text = String::from_utf8_lossy(buf);
                    return Ok(WaitEnd::Outcome(done_outcome(
                        &text,
                        &session.marker_nonce,
                        &marker,
                        run_is_cancelled(session),
                    )));
                }
            }
            return Ok(WaitEnd::Outcome(Outcome::Exited { code }));
        }
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(chunk) => {
                buf.extend_from_slice(&chunk);
                last_data = Instant::now();
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                drain_capture(rx, buf);
                if let Some(done) = completed_marker(session, buf, require_c, Instant::now() - HOOK_SETTLE)
                {
                    return Ok(WaitEnd::Outcome(done));
                }
                let code = child_exit_code(session).unwrap_or(1);
                return Ok(WaitEnd::Outcome(Outcome::Exited { code }));
            }
        }
    }
}

/// Маркер D этой команды. Если оболочка ждёт C, D без C принимаем только после тишины: строка отвергнута до preexec.
fn completed_marker(
    session: &Session,
    buf: &[u8],
    require_c: bool,
    last_data: Instant,
) -> Option<Outcome> {
    let text = String::from_utf8_lossy(buf);
    let min_seq = session.last_seq.load(Ordering::Acquire);
    if let Some(marker) = find_done_marker(&text, &session.marker_nonce, min_seq, require_c) {
        return Some(done_outcome(
            &text,
            &session.marker_nonce,
            &marker,
            run_is_cancelled(session),
        ));
    }
    if !require_c || last_data.elapsed() < HOOK_SETTLE {
        return None;
    }
    let marker = rejected_line_marker(session, buf)?;
    Some(done_outcome(
        &text,
        &session.marker_nonce,
        &marker,
        run_is_cancelled(session),
    ))
}

/// D новее last_seq без предшествующего C: history expansion, parse error и похожий отказ до preexec.
fn rejected_line_marker(session: &Session, buf: &[u8]) -> Option<DoneMarker> {
    let text = String::from_utf8_lossy(buf);
    if session.powershell_shell.load(Ordering::Acquire) && powershell_input_continues(&text) {
        return None;
    }
    let min_seq = session.last_seq.load(Ordering::Acquire);
    let marker = find_done_marker(&text, &session.marker_nonce, min_seq, false)?;
    if find_command_start(&text, &session.marker_nonce, marker.start).is_some() {
        return None;
    }
    Some(marker)
}

/// PowerShell ждёт продолжение ввода: последняя непустая строка — приглашение `>>`.
fn powershell_input_continues(text: &str) -> bool {
    let plain = apply_carriage_returns(&strip_ansi(text));
    plain.lines().rev().find(|line| !line.trim().is_empty()).is_some_and(|line| {
        let trimmed = line.trim_start();
        trimmed == ">>" || trimmed.starts_with(">> ")
    })
}

fn finish_wait(
    session: &Session,
    command: &str,
    buf: &[u8],
    outcome: Outcome,
) -> Result<AgentRunResult, String> {
    *lock(&session.capture)? = None;
    let text = String::from_utf8_lossy(buf).into_owned();
    if let Ok(mut raw) = session.last_raw.lock() {
        *raw = text.clone();
    }

    match outcome {
        Outcome::Done {
            output_start,
            output_end,
            code,
            cwd,
            seq,
            strip_echo,
            cancelled,
        } => {
            session.last_seq.store(seq, Ordering::Release);
            session.needs_sync.store(false, Ordering::Release);
            if let Ok(mut last) = lock(&session.last_cwd) {
                *last = cwd.clone();
            }
            let end = output_end.min(text.len());
            let start = output_start.min(end);
            let echo = if strip_echo { Some(command) } else { None };
            let (output, truncated) = finish_output(&text[start..end], echo);
            if cancelled {
                return Ok(cancelled_result(session, output, truncated, Some(cwd)));
            }
            Ok(AgentRunResult {
                output,
                stderr: String::new(),
                cwd,
                exit_code: code,
                timed_out: false,
                truncated,
                still_running: false,
                elapsed_sec: 0,
            })
        }
        Outcome::Cancelled => {
            session.needs_sync.store(true, Ordering::Release);
            let (output, truncated) = finish_output(&text, Some(command));
            Ok(cancelled_result(session, output, truncated, None))
        }
        Outcome::Exited { code } => {
            session.needs_sync.store(false, Ordering::Release);
            let (output, truncated) = finish_output(&text, Some(command));
            Ok(AgentRunResult {
                output,
                stderr: SHELL_EXITED.to_string(),
                cwd: current_cwd(session),
                exit_code: code,
                timed_out: false,
                truncated,
                still_running: false,
                elapsed_sec: 0,
            })
        }
    }
}

fn still_running_result(
    session: &Session,
    output: String,
    truncated: bool,
    started: Instant,
) -> AgentRunResult {
    let elapsed_sec = started.elapsed().as_secs();
    AgentRunResult {
        output,
        stderr: format!(
            "Command is still running after {elapsed_sec} seconds. It was not stopped. Tell the user in the chat that you are waiting because the script is still running, and say how long it has already run. Then emit <poll_command/> to check the result. Do not start another command and do not treat this as a failure."
        ),
        cwd: current_cwd(session),
        exit_code: 0,
        timed_out: false,
        truncated,
        still_running: true,
        elapsed_sec,
    }
}

/// Дочитывает опоздавший маркер прошлой команды, чтобы он не стал результатом следующей.
fn drain_stale_marker(session: &Session, rx: &mpsc::Receiver<Vec<u8>>) {
    if !session.needs_sync.load(Ordering::Acquire) {
        return;
    }
    let started = Instant::now();
    let mut last_data = Instant::now();
    let mut buf: Vec<u8> = Vec::new();
    let min_seq = session.last_seq.load(Ordering::Acquire);
    loop {
        let text = String::from_utf8_lossy(&buf);
        if let Some(marker) = find_done_marker(&text, &session.marker_nonce, min_seq, false) {
            session.last_seq.store(marker.seq, Ordering::Release);
            session.needs_sync.store(false, Ordering::Release);
            return;
        }
        drop(text);
        if started.elapsed() >= Duration::from_secs(1) {
            break;
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(chunk) => {
                buf.extend_from_slice(&chunk);
                last_data = Instant::now();
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if last_data.elapsed() >= Duration::from_millis(300) {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    session.needs_sync.store(false, Ordering::Release);
}

fn drain_capture(rx: &mpsc::Receiver<Vec<u8>>, buf: &mut Vec<u8>) {
    while let Ok(chunk) = rx.try_recv() {
        buf.extend_from_slice(&chunk);
    }
}

/// Код выхода оболочки, если она уже завершилась. 0 заменяем на 1: для модели это сбой сеанса.
fn child_exit_code(session: &Session) -> Option<i32> {
    let Ok(mut child) = session.child.lock() else {
        return None;
    };
    match child.try_wait() {
        Ok(Some(status)) => {
            session.shell_gone.store(true, Ordering::Release);
            let code = status.exit_code() as i32;
            Some(if code == 0 { 1 } else { code })
        }
        _ => None,
    }
}

/// Ctrl+C, затем SIGTERM и SIGKILL только чужой группе переднего плана.
fn advance_cancel(session: &Session, phase: CancelPhase) -> CancelPhase {
    match phase {
        CancelPhase::None => {
            write_intr(session);
            CancelPhase::Intr(Instant::now())
        }
        CancelPhase::Intr(at) if at.elapsed() >= CANCEL_INTR_WAIT => {
            #[cfg(unix)]
            signal_foreground(session, libc::SIGTERM);
            #[cfg(windows)]
            signal_foreground(session, 0);
            #[cfg(not(any(unix, windows)))]
            let _ = session;
            CancelPhase::Term(Instant::now())
        }
        CancelPhase::Term(at) if at.elapsed() >= CANCEL_TERM_WAIT => {
            #[cfg(unix)]
            signal_foreground(session, libc::SIGKILL);
            #[cfg(windows)]
            signal_foreground(session, 0);
            #[cfg(not(any(unix, windows)))]
            let _ = session;
            CancelPhase::Kill(Instant::now())
        }
        other => other,
    }
}

/// Ищет OSC-маркер `D` новее `min_seq`. Если `require_c`, маркер без предшествующего `C` — это хвост прошлой команды.
fn find_done_marker(text: &str, nonce: &str, min_seq: u64, require_c: bool) -> Option<DoneMarker> {
    scan_done_markers(text, nonce).into_iter().find(|marker| {
        marker.seq > min_seq && (!require_c || find_command_start(text, nonce, marker.start).is_some())
    })
}

fn highest_done_seq(text: &str, nonce: &str) -> Option<u64> {
    scan_done_markers(text, nonce).into_iter().map(|marker| marker.seq).max()
}

fn scan_done_markers(text: &str, nonce: &str) -> Vec<DoneMarker> {
    let needle = format!("{OSC_MARK}{nonce}:D:");
    let mut out = Vec::new();
    let mut search_from = 0;
    while let Some(rel) = text[search_from..].find(&needle) {
        let start = search_from + rel;
        let rest = &text[start + needle.len()..];
        let Some((seq, code, cwd)) = parse_done_tail(rest) else {
            search_from = start + needle.len();
            continue;
        };
        out.push(DoneMarker { start, seq, code, cwd });
        search_from = start + needle.len();
    }
    out
}

/// `seq:ec:cwd` до BEL. Каталог может содержать двоеточия.
fn parse_done_tail(rest: &str) -> Option<(u64, i32, String)> {
    let seq_len = rest.bytes().take_while(|byte| byte.is_ascii_digit()).count();
    if seq_len == 0 {
        return None;
    }
    let seq: u64 = rest[..seq_len].parse().ok()?;
    let rest = rest[seq_len..].strip_prefix(':')?;
    let ec_len = rest.bytes().take_while(|byte| byte.is_ascii_digit() || *byte == b'-').count();
    if ec_len == 0 {
        return None;
    }
    let code: i32 = rest[..ec_len].parse().ok()?;
    let rest = rest[ec_len..].strip_prefix(':')?;
    let bel = rest.find(OSC_BEL)?;
    let cwd = &rest[..bel];
    if cwd.contains('\n') {
        return None;
    }
    Some((seq, code, cwd.to_string()))
}

/// Индекс сразу после маркера C, ближайшего к `before`.
fn find_command_start(text: &str, nonce: &str, before: usize) -> Option<usize> {
    let needle = format!("{OSC_MARK}{nonce}:C{OSC_BEL}");
    let region = text.get(..before)?;
    region.rfind(&needle).map(|at| at + needle.len())
}

fn done_outcome(text: &str, nonce: &str, marker: &DoneMarker, cancelled: bool) -> Outcome {
    let (output_start, strip_echo) = match find_command_start(text, nonce, marker.start) {
        Some(start) => (start, false),
        None => (0, true),
    };
    Outcome::Done {
        output_start,
        output_end: marker.start,
        code: marker.code,
        cwd: marker.cwd.clone(),
        seq: marker.seq,
        strip_echo,
        cancelled,
    }
}

/// Убирает эхо команды, служебные строки, ANSI-коды, TUI-мусор и ограничивает размер.
/// `echo` задан, только когда маркера C не было: тогда первая строка снимается лишь при точном совпадении с командой.
fn finish_output(raw: &str, echo: Option<&str>) -> (String, bool) {
    let plain = apply_carriage_returns(&strip_ansi(raw));
    let mut lines: Vec<&str> = plain.split('\n').filter(|line| !line.contains("633;IC:")).collect();
    if let Some(command) = echo {
        let cmd = command.trim();
        if !cmd.is_empty() && !cmd.contains('\n') && lines.first().is_some_and(|line| line.trim() == cmd) {
            lines.remove(0);
        }
    }
    let compacted = compact_lines(&lines.join("\n"));
    truncate_tail(compacted.trim_matches('\n'))
}

/// `\r` начинает новый кадр строки. В вывод попадает последний кадр, а не самый длинный.
/// Пустой кадр и короткое приглашение (`%`) не затирают уже напечатанный текст.
fn apply_carriage_returns(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut line: Vec<char> = Vec::new();
    let mut committed: Vec<char> = Vec::new();
    let mut col = 0usize;
    let commit = |line: &[char], committed: &mut Vec<char>| {
        if !is_prompt_artifact(line) {
            committed.clear();
            committed.extend_from_slice(line);
        }
    };
    for c in input.chars() {
        if c == '\n' {
            commit(&line, &mut committed);
            out.extend(committed.iter());
            out.push('\n');
            line.clear();
            committed.clear();
            col = 0;
            continue;
        }
        if c == '\r' {
            commit(&line, &mut committed);
            line.clear();
            col = 0;
            continue;
        }
        if col < line.len() {
            line[col] = c;
        } else {
            line.push(c);
        }
        col += 1;
    }
    commit(&line, &mut committed);
    out.extend(committed.iter());
    out
}

fn is_prompt_artifact(line: &[char]) -> bool {
    let trimmed: String = line.iter().collect::<String>().trim().to_string();
    if trimmed.is_empty() {
        return true;
    }
    // `>>` — приглашение продолжения PowerShell, не пустой prompt. Иначе зависший ввод пропадает из вывода.
    if trimmed == ">>" {
        return false;
    }
    trimmed.chars().count() <= 2 && trimmed.chars().all(|c| matches!(c, '%' | '#' | '$' | '>' | '~'))
}

/// Хвостовые пробелы, серии из 4+ пробелов, подряд идущие одинаковые и пустые строки.
fn compact_lines(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut blank = false;
    for line in text.split('\n') {
        let cleaned = collapse_spaces(line.trim_end());
        if cleaned.is_empty() {
            if blank || out.is_empty() {
                continue;
            }
            blank = true;
            out.push(String::new());
            continue;
        }
        blank = false;
        if out.last().is_some_and(|prev| prev == &cleaned) {
            continue;
        }
        out.push(cleaned);
    }
    while out.last().is_some_and(|line| line.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// Серия из четырёх и более пробелов (выравнивание TUI) схлопывается в один пробел.
fn collapse_spaces(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut run = 0usize;
    for c in line.chars() {
        if c == ' ' {
            run += 1;
            continue;
        }
        push_space_run(&mut out, run);
        run = 0;
        out.push(c);
    }
    push_space_run(&mut out, run);
    out
}

fn push_space_run(out: &mut String, run: usize) {
    if run == 0 {
        return;
    }
    if run >= 4 {
        out.push(' ');
    } else {
        for _ in 0..run {
            out.push(' ');
        }
    }
}

fn truncate_tail(text: &str) -> (String, bool) {
    if text.len() <= OUTPUT_LIMIT {
        return (text.to_string(), false);
    }
    let head_end = char_boundary_at_or_before(text, OUTPUT_HEAD);
    let tail_budget = OUTPUT_LIMIT.saturating_sub(OUTPUT_HEAD);
    let mut tail_start = text.len().saturating_sub(tail_budget);
    while tail_start < text.len() && !text.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    if tail_start < head_end {
        tail_start = head_end;
    }
    (
        format!(
            "{}\n[вывод обрезан, показаны начало и конец]\n{}",
            &text[..head_end],
            &text[tail_start..]
        ),
        true,
    )
}

/// Ближайшая граница символа, не дальше `index`.
fn char_boundary_at_or_before(text: &str, index: usize) -> usize {
    let mut at = index.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

/// Удаляет CSI, OSC и прочие escape-последовательности, а также управляющие символы кроме перевода строки и табуляции.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    for d in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&d) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(d) = chars.next() {
                        if d == '\u{7}' {
                            break;
                        }
                        if d == '\u{1b}' {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
                out.push('\n');
            } else {
                out.push('\r');
            }
            continue;
        }
        if c == '\n' || c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

/// Закрывает все терминалы и отменяет ожидающие подтверждения. Вызывается при выходе из приложения.
pub fn shutdown_all(app: &AppHandle) {
    let state = app.state::<TerminalState>();
    if let Ok(mut approvals) = state.approvals.lock() {
        approvals.clear();
    }
    let sessions: Vec<Arc<Session>> = match state.sessions.lock() {
        Ok(mut map) => map.drain().map(|(_, s)| s).collect(),
        Err(_) => Vec::new(),
    };
    for session in sessions {
        kill_session(&session);
    }
}

#[cfg(test)]
mod tests {
    use super::{find_done_marker, finish_output, strip_ansi, truncate_tail, OUTPUT_LIMIT};
    use std::path::Path;

    fn osc_d(nonce: &str, seq: u64, code: i32, cwd: &str) -> String {
        format!("\u{1b}]633;IC:{nonce}:D:{seq}:{code}:{cwd}\u{7}")
    }

    #[test]
    fn strips_csi_osc_and_controls() {
        let raw = "\u{1b}[1;32mok\u{1b}[0m\r\n\u{1b}]0;title\u{7}done\u{7}";
        assert_eq!(strip_ansi(raw), "ok\ndone");
    }

    #[test]
    fn finds_marker_with_code_and_cwd() {
        let text = format!("hello\n{}\nrest", osc_d("abc", 2, 0, "/Users/me/proj"));
        let marker = find_done_marker(&text, "abc", 0, false).expect("marker");
        assert_eq!((marker.seq, marker.code, marker.cwd), (2, 0, "/Users/me/proj".to_string()));
        let windows = osc_d("abc", 4, 0, r"C:\Users\me\proj");
        let marker = find_done_marker(&windows, "abc", 0, false).expect("windows cwd");
        assert_eq!(marker.cwd, r"C:\Users\me\proj");
        let failed = osc_d("abc", 3, 127, "/tmp");
        let marker = find_done_marker(&failed, "abc", 0, false).expect("failed");
        assert_eq!((marker.code, marker.cwd), (127, "/tmp".to_string()));
        assert!(find_done_marker(&failed, "abc", 3, false).is_none());
    }

    #[test]
    fn ignores_echoed_format_string_and_stale_marker_without_command_start() {
        let text = "printf '\\033]633;IC:abc:D:%d:%d:%s\\007' \"$ICODER_SEQ\" \"$?\" \"$PWD\"";
        assert!(find_done_marker(text, "abc", 0, false).is_none());
        assert!(find_done_marker(&osc_d("other", 1, 0, "/x"), "abc", 0, false).is_none());
        assert!(find_done_marker(&osc_d("abc", 2, 0, "/tmp"), "abc", 1, true).is_none());
        let with_c = format!("\u{1b}]633;IC:abc:C\u{7}out{}", osc_d("abc", 2, 1, "/tmp"));
        let marker = find_done_marker(&with_c, "abc", 1, true).expect("c then d");
        assert_eq!(marker.code, 1);
    }

    #[test]
    fn partial_marker_is_not_a_match() {
        assert!(find_done_marker("\u{1b}]633;IC:abc:D:1", "abc", 0, false).is_none());
        assert!(find_done_marker("\u{1b}]633;IC:abc:D:1:0:/Users/me", "abc", 0, false).is_none());
    }

    #[test]
    fn finish_output_drops_exact_echo_and_keeps_a_diagnostic() {
        let raw = "ls -la\r\nfile.txt\nprintf '\\033]633;IC:abc:D:1:%d:%s\\007'\n";
        let (out, truncated) = finish_output(raw, Some("ls -la"));
        assert_eq!(out, "file.txt");
        assert!(!truncated);
        let (kept, _) = finish_output("zsh: command not found: ls\n", Some("ls"));
        assert_eq!(kept, "zsh: command not found: ls");
        let (continued, _) = finish_output(">>\n", None);
        assert_eq!(continued, ">>");
        let (continued_cmd, _) = finish_output(">> php -v\n", None);
        assert_eq!(continued_cmd, ">> php -v");
    }

    #[test]
    fn powershell_continuation_prompt_blocks_done_without_c() {
        assert!(super::powershell_input_continues("PS C:\\www> php -v\r\n>> "));
        assert!(super::powershell_input_continues(">> php -v; git --version"));
        assert!(!super::powershell_input_continues("PS C:\\www\\laravel-demo> "));
        assert!(!super::powershell_input_continues("git version 2.47.0\n"));
    }

    #[test]
    fn truncation_keeps_head_and_tail() {
        let text = "a".repeat(OUTPUT_LIMIT + 10) + "END";
        let (out, truncated) = truncate_tail(&text);
        assert!(truncated);
        assert!(out.starts_with(&"a".repeat(super::OUTPUT_HEAD)));
        assert!(out.contains("[вывод обрезан, показаны начало и конец]"));
        assert!(out.ends_with("END"));
    }

    #[test]
    fn truncation_respects_char_boundaries() {
        let text = "я".repeat(OUTPUT_LIMIT);
        let (out, truncated) = truncate_tail(&text);
        assert!(truncated);
        assert!(out.ends_with('я'));
        assert!(out.starts_with('я'));
    }

    #[test]
    fn carriage_return_keeps_the_last_progress_segment() {
        let raw = "progress 10%\rprogress 50%\rprogress 100%\ndone\n";
        let (out, truncated) = finish_output(raw, None);
        assert!(!truncated);
        assert_eq!(out, "progress 100%\ndone");
        let (kept, _) = finish_output("cat\r", None);
        assert_eq!(kept, "cat");
        let (error, _) = finish_output("transferring context 12345 bytes\rerror: not found\n", None);
        assert_eq!(error, "error: not found");
    }

    #[test]
    fn buildkit_padding_and_duplicate_frames_are_collapsed() {
        let pad = " ".repeat(40);
        let frame = format!(" => transferring context: 2B{pad}0.0s   ");
        let raw = format!("{frame}\n{frame}\n\n\nfailed to solve\n");
        let (out, truncated) = finish_output(&raw, None);
        assert!(!truncated);
        assert_eq!(out, " => transferring context: 2B 0.0s\n\nfailed to solve");
        assert!(out.len() < raw.len() / 2);
    }

    #[test]
    fn short_indent_spaces_stay_and_long_runs_collapse() {
        let (short, _) = finish_output("   code\n", None);
        assert_eq!(short, "   code");
        let (long, _) = finish_output("    code\n", None);
        assert_eq!(long, " code");
    }

    #[test]
    fn filter_appdir_paths_drops_mount_and_keeps_host_libs() {
        let appdir = "/tmp/.mount_i-codeAoCkll";
        let value = format!("{appdir}/usr/lib:/opt/foo:{appdir}/usr/lib/x86_64-linux-gnu");
        assert_eq!(
            super::filter_appdir_paths(&value, appdir).as_deref(),
            Some("/opt/foo")
        );
        assert_eq!(
            super::filter_appdir_paths("/run/user/1000/app/usr/lib:/usr/lib", "/run/user/1000/app")
                .as_deref(),
            Some("/usr/lib")
        );
        assert_eq!(
            super::filter_appdir_paths("/opt/myapp-extra/lib", "/opt/myapp").as_deref(),
            Some("/opt/myapp-extra/lib")
        );
    }

    #[test]
    fn filter_appdir_paths_removes_var_when_nothing_left() {
        assert_eq!(
            super::filter_appdir_paths(
                "/tmp/.mount_i-codeAoCkll/usr/lib",
                "/tmp/.mount_i-codeAoCkll",
            ),
            None
        );
        assert_eq!(super::filter_appdir_paths("/tmp/.mount_other/usr/lib", ""), None);
        assert_eq!(
            super::filter_appdir_paths("/opt/app/usr/lib/gdk-pixbuf/loaders.cache", "/opt/app/"),
            None
        );
    }

    #[test]
    fn appimage_env_edits_skip_outside_appimage_and_filter_library_vars() {
        let polluted = [("LD_LIBRARY_PATH", "/tmp/.mount_x/usr/lib:/opt/foo")];
        assert!(super::appimage_env_edits(None, None, &polluted).is_empty());
        assert!(super::appimage_env_edits(Some(""), Some(""), &polluted).is_empty());

        let current = [
            ("LD_LIBRARY_PATH", "/tmp/.mount_i-code/usr/lib:/opt/foo"),
            ("PATH", "/tmp/.mount_i-code/usr/bin:/usr/bin"),
            ("GI_TYPELIB_PATH", "/tmp/.mount_i-code/usr/lib/girepository-1.0"),
            ("HOME", "/home/ivan"),
        ];
        let edits = super::appimage_env_edits(
            Some("/home/ivan/i-coder.AppImage"),
            Some("/tmp/.mount_i-code"),
            &current,
        );
        assert_eq!(
            edits,
            vec![
                ("LD_LIBRARY_PATH".to_string(), Some("/opt/foo".to_string())),
                ("GI_TYPELIB_PATH".to_string(), None),
            ]
        );

        let host_only = [("LD_LIBRARY_PATH", "/opt/foo")];
        assert!(
            super::appimage_env_edits(Some("/x.AppImage"), Some("/tmp/.mount_x"), &host_only)
                .is_empty()
        );
    }

    #[test]
    fn agent_quiet_env_disables_tui_progress() {
        let env = super::agent_quiet_env();
        assert!(env.contains(&("BUILDKIT_PROGRESS", "plain")));
        assert!(env.contains(&("CI", "1")));
        assert!(env.contains(&("NO_COLOR", "1")));
        assert!(env.contains(&("GIT_PAGER", "cat")));
        assert!(env.contains(&("COMPOSE_PROGRESS", "plain")));
        assert!(env.contains(&("DOCKER_CLI_HINTS", "false")));
        #[cfg(unix)]
        assert!(env.contains(&("HISTFILE", "/dev/null")));
        assert!(env.contains(&("AI_AGENT", "i-coder")));
    }

    #[test]
    fn finish_output_drops_fallback_printf_and_exact_echo() {
        let raw = "docker-compose up -d\nContainer blog  Created\nprintf '\\033]633;IC:abc:D:1:%d:%s\\007' \"$?\" \"$PWD\"\n";
        let (out, truncated) = finish_output(raw, Some("docker-compose up -d"));
        assert!(!truncated);
        assert_eq!(out, "Container blog  Created");
        assert!(!out.contains("ICODER"));
        assert!(!out.contains("633;IC:"));
    }

    #[test]
    fn utf8_locale_keeps_existing_utf8_and_replaces_posix() {
        let locale = if cfg!(target_os = "macos") { "en_US.UTF-8" } else { "C.UTF-8" };
        assert_eq!(
            super::utf8_locale_overrides(None, None, None),
            vec![("LANG", locale), ("LC_CTYPE", locale)]
        );
        assert!(super::utf8_locale_overrides(Some("ru_RU.UTF-8"), None, None).is_empty());
        assert_eq!(
            super::utf8_locale_overrides(Some("C"), None, None),
            vec![("LANG", locale), ("LC_CTYPE", locale)]
        );
        assert_eq!(
            super::utf8_locale_overrides(None, Some("C"), None),
            vec![("LC_ALL", locale), ("LANG", locale), ("LC_CTYPE", locale)]
        );
        assert!(super::utf8_locale_overrides(Some("C"), Some("ru_RU.UTF-8"), Some("C")).is_empty());
    }

    #[test]
    fn refusal_is_exit_one_with_stderr_and_no_output() {
        let r = super::refused("Команда отклонена пользователем", "/p".into());
        assert_eq!(r.exit_code, 1);
        assert_eq!(r.stderr, "Команда отклонена пользователем");
        assert!(r.output.is_empty());
        assert_eq!(r.cwd, "/p");
    }

    /// Ctrl+C останавливает sleep, сеанс оболочки остаётся и принимает следующую команду.
    #[cfg(unix)]
    #[test]
    fn cancel_stops_sleep_and_keeps_the_shell() {
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, "/bin/sh", &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());

        super::enter_command(&session, "warm");
        let ready = super::run_marked(&session, "echo ready").expect("warm");
        super::leave_command(&session);
        assert!(ready.exit_code == 0 && ready.output.contains("ready"), "{ready:?}");

        super::enter_command(&session, "sleep-run");
        let worker = session.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(super::run_marked(&worker, "sleep 30"));
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            let active = session.run_ctl.lock().map(|ctl| ctl.active).unwrap_or(false);
            if active {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        std::thread::sleep(std::time::Duration::from_millis(400));
        let started = std::time::Instant::now();
        if super::request_cancel(&session, "sleep-run") {
            super::write_intr(&session);
        }
        let result = rx
            .recv_timeout(std::time::Duration::from_secs(8))
            .expect("cancel hung")
            .expect("run");
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "cancel took {:?}", started.elapsed());
        assert_eq!(result.exit_code, super::EXIT_CANCELLED, "{result:?}");
        assert!(result.stderr.contains("cancelled"), "{}", result.stderr);
        super::leave_command(&session);

        super::enter_command(&session, "after");
        let again = super::run_marked(&session, "echo still-alive").expect("shell died");
        super::leave_command(&session);
        assert_eq!(again.exit_code, 0, "{again:?}");
        assert!(again.output.contains("still-alive"), "{again:?}");
    }

    /// После короткого ожидания долгая команда жива; опрос забирает завершение.
    #[cfg(unix)]
    #[test]
    fn long_command_yields_then_poll_collects_the_exit() {
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, "/bin/sh", &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());

        super::enter_command(&session, "warm");
        let ready = super::run_marked(&session, "echo ready").expect("warm");
        super::leave_command(&session);
        assert!(ready.exit_code == 0 && ready.output.contains("ready"), "{ready:?}");

        super::enter_command(&session, "long-run");
        let first = super::run_marked_wait(&session, "sleep 2; echo done-late", std::time::Duration::from_millis(250))
            .expect("yield");
        assert!(first.still_running, "{first:?}");
        assert!(!first.timed_out, "{first:?}");
        assert!(super::has_pending(&session), "pending run missing");

        let finished = super::poll_marked_wait(&session, std::time::Duration::from_secs(5)).expect("poll");
        super::leave_command(&session);
        assert!(!finished.still_running, "{finished:?}");
        assert_eq!(finished.exit_code, 0, "{finished:?}");
        assert!(finished.output.contains("done-late"), "{finished:?}");
        assert!(!super::has_pending(&session), "pending run stayed");
    }

    /// Стоп во время ожидания опроса останавливает команду и оставляет оболочку.
    #[cfg(unix)]
    #[test]
    fn cancel_stops_a_pending_command() {
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, "/bin/sh", &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());

        super::enter_command(&session, "warm");
        let ready = super::run_marked(&session, "echo ready").expect("warm");
        super::leave_command(&session);
        assert!(ready.exit_code == 0 && ready.output.contains("ready"), "{ready:?}");

        super::enter_command(&session, "pending-sleep");
        let first = super::run_marked_wait(&session, "sleep 30", std::time::Duration::from_millis(250)).expect("yield");
        assert!(first.still_running, "{first:?}");
        if super::request_cancel(&session, "pending-sleep") {
            super::write_intr(&session);
        }
        let stopped = super::poll_marked_wait(&session, std::time::Duration::from_secs(8)).expect("cancel poll");
        super::leave_command(&session);
        assert_eq!(stopped.exit_code, super::EXIT_CANCELLED, "{stopped:?}");
        assert!(stopped.stderr.contains("cancelled"), "{}", stopped.stderr);

        super::enter_command(&session, "after");
        let again = super::run_marked(&session, "echo still-alive").expect("shell died");
        super::leave_command(&session);
        assert_eq!(again.exit_code, 0, "{again:?}");
        assert!(again.output.contains("still-alive"), "{again:?}");
    }

    #[cfg(unix)]
    #[test]
    fn shell_prints_cyrillic() {
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, "/bin/sh", &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());

        super::enter_command(&session, "cyr");
        let result = super::run_marked(&session, "printf 'привет\\n'").expect("printf");
        super::leave_command(&session);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.output.contains("привет"), "{result:?}");
        assert!(!result.output.contains('\u{FFFD}'), "{result:?}");
    }

    #[test]
    fn fallback_marker_is_on_the_next_line() {
        let line = super::command_line("echo hi", "abc", 4, false, false);
        assert_eq!(line.matches('\n').count(), 2);
        assert!(line.starts_with("echo hi\nprintf "));
        assert!(line.contains("633;IC:abc:D:4:%d:%s"));
        assert!(!line.contains("ICODER_TOKEN"));
        let ps = super::command_line("Write-Output hi", "abc", 4, false, true);
        assert!(ps.starts_with("Write-Output hi\r"));
        assert!(!ps.contains('\n'));
        assert!(ps.contains("633;IC:abc:D:4:"));
        assert!(ps.contains("Get-Location"));
        assert!(!ps.contains("printf "));
    }

    #[test]
    fn prompt_shell_recognizes_powershell() {
        assert!(matches!(
            super::prompt_shell("pwsh.exe"),
            Some(super::PromptShell::PowerShell)
        ));
        assert!(matches!(
            super::prompt_shell("powershell.exe"),
            Some(super::PromptShell::PowerShell)
        ));
        assert!(matches!(
            super::prompt_shell(r"C:\Program Files\PowerShell\7\pwsh.exe"),
            Some(super::PromptShell::PowerShell)
        ));
    }

    #[test]
    fn multiline_marker_is_on_its_own_line() {
        let cmd = "python3 - <<'EOF'\nprint(1)\nEOF";
        let line = super::command_line(cmd, "abc", 2, false, false);
        assert!(line.contains("EOF\nprintf "));
        assert!(!line.contains("EOF; printf"));
        assert!(!line.contains("ICODER_TOKEN"));
    }

    #[test]
    fn hook_command_is_the_command_itself() {
        let line = super::command_line("echo hi # comment", "abc", 1, true, false);
        assert_eq!(line, "echo hi # comment\n");
        let ps = super::command_line("Write-Output hi", "abc", 1, true, true);
        assert_eq!(ps, "Write-Output hi\r");
        let wrapped = super::wrap_multiline_command("Write-Output a\nWrite-Output b", false, true);
        let multi = super::command_line(&wrapped, "abc", 1, true, true);
        assert_eq!(multi, ". {\rWrite-Output a\rWrite-Output b\r}\r");
    }

    #[test]
    fn multiline_script_is_one_compound_command() {
        let cmd = "python3 - <<'EOF'\nprint(1)\nEOF\necho tail";
        assert_eq!(
            super::wrap_multiline_command(cmd, false, false),
            "{\npython3 - <<'EOF'\nprint(1)\nEOF\necho tail\n}"
        );
        assert_eq!(
            super::wrap_multiline_command(cmd, true, false),
            "begin\npython3 - <<'EOF'\nprint(1)\nEOF\necho tail\nend"
        );
        assert_eq!(
            super::wrap_multiline_command(cmd, false, true),
            ". {\npython3 - <<'EOF'\nprint(1)\nEOF\necho tail\n}"
        );
        assert_eq!(super::wrap_multiline_command("echo hi", false, false), "echo hi");
    }

    #[cfg(unix)]
    #[test]
    fn syntax_check_accepts_valid_and_rejects_broken() {
        if super::bash_for_syntax_check().is_none() {
            return;
        }
        assert!(super::syntax_check_stderr("echo hi").is_none());
        assert!(super::syntax_check_stderr("if true; then echo hi").is_some());
        let quote_err = super::syntax_check_stderr("echo 'hi").expect("unclosed quote");
        assert!(!quote_err.trim().is_empty(), "{quote_err}");

        let marker = std::env::temp_dir().join(format!("icoder-syntax-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let cmd = format!("echo $(touch {})", marker.display());
        assert!(super::syntax_check_stderr(&cmd).is_none());
        assert!(!marker.exists(), "bash -n must not run command substitutions");
    }

    #[cfg(unix)]
    #[test]
    fn syntax_failed_message_asks_to_fix() {
        let result = super::syntax_failed("bash: line 1: syntax error", "/tmp".into());
        assert_eq!(result.exit_code, super::EXIT_SYNTAX);
        assert!(result.stderr.contains("Syntax check failed (bash -n)"));
        assert!(result.stderr.contains("Fix the command"));
        assert!(result.stderr.contains("bash: line 1: syntax error"));
        assert!(result.output.is_empty());
    }

    #[test]
    fn unparsed_command_is_not_run() {
        let result = super::unparsed_failed("/tmp".into());
        assert_eq!(result.exit_code, super::EXIT_SYNTAX);
        assert!(result.stderr.contains("could not be parsed"));
        assert!(result.stderr.contains("was not run"));
        assert!(result.output.is_empty());
        assert_eq!(
            super::policy::check("echo \"unterminated", Path::new("/home/user/project"), Path::new("/home/user/project")),
            super::policy::Verdict::Unparsed
        );
    }

    #[cfg(unix)]
    #[test]
    fn shell_exit_returns_output_without_waiting() {
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, "/bin/sh", &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());

        super::enter_command(&session, "exit-run");
        let started = std::time::Instant::now();
        let result = super::run_marked(&session, "echo bye; exit 3").expect("exit");
        super::leave_command(&session);
        assert!(started.elapsed() < std::time::Duration::from_secs(3), "exit took {:?}", started.elapsed());
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("Shell exited"), "{result:?}");
        assert!(!result.timed_out, "{result:?}");
    }

    #[cfg(unix)]
    #[test]
    fn agent_prompt_hook_reports_pager_and_comment() {
        let shells = [
            ("/bin/bash", &["--noprofile", "--norc"][..]),
            ("/usr/bin/bash", &["--noprofile", "--norc"][..]),
            ("/bin/zsh", &["-f"][..]),
            ("/usr/bin/zsh", &["-f"][..]),
        ];
        let mut seen_bash = false;
        let mut seen_zsh = false;
        for (shell, args) in shells {
            if !std::path::Path::new(shell).is_file() {
                continue;
            }
            let bash = shell.ends_with("bash");
            if (bash && seen_bash) || (!bash && seen_zsh) {
                continue;
            }
            if bash {
                seen_bash = true;
            } else {
                seen_zsh = true;
            }
            check_prompt_hook(shell, args);
        }
    }

    #[cfg(unix)]
    fn check_prompt_hook(shell: &str, args: &[&str]) {
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, shell, args, None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());
        assert!(
            session.marker_hook.load(std::sync::atomic::Ordering::Acquire),
            "hook was not installed for {shell}"
        );

        super::enter_command(&session, "pager");
        let pager = super::run_marked(&session, "printf '%s' \"$GIT_PAGER\"").expect("pager");
        super::leave_command(&session);
        assert!(pager.output.contains("cat"), "{shell}: {pager:?}");
        assert_eq!(pager.exit_code, 0, "{shell}: {pager:?}");

        super::enter_command(&session, "comment");
        let commented = super::run_marked(&session, "echo hi # comment").expect("comment");
        super::leave_command(&session);
        assert_eq!(commented.exit_code, 0, "{shell}: {commented:?}");
        assert!(commented.output.contains("hi"), "{shell}: {commented:?}");
        assert!(!commented.output.contains("ICODER"), "{shell}: {commented:?}");
    }

    #[cfg(unix)]
    #[test]
    fn heredoc_command_completes_with_marker() {
        let python = ["/usr/bin/python3", "/bin/python3", "/usr/local/bin/python3"]
            .into_iter()
            .find(|p| std::path::Path::new(p).is_file());
        let Some(python) = python else {
            return;
        };
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, "/bin/sh", &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());

        let cmd = format!("{python} - <<'EOF'\nprint('heredoc-ok')\nEOF");
        super::enter_command(&session, "heredoc");
        let result = super::run_marked(&session, &cmd).expect("heredoc");
        super::leave_command(&session);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.output.contains("heredoc-ok"), "{result:?}");
    }

    #[cfg(unix)]
    #[test]
    fn heredoc_then_followup_command_keeps_tail_output() {
        let python = ["/usr/bin/python3", "/bin/python3", "/usr/local/bin/python3"]
            .into_iter()
            .find(|p| std::path::Path::new(p).is_file());
        let Some(python) = python else {
            return;
        };
        let shells: &[(&str, &[&str])] = &[
            ("/bin/zsh", &["-f"]),
            ("/usr/bin/zsh", &["-f"]),
            ("/bin/bash", &["--noprofile", "--norc"]),
            ("/bin/sh", &[]),
        ];
        let mut ran = false;
        for (shell, args) in shells {
            if !std::path::Path::new(shell).is_file() {
                continue;
            }
            ran = true;
            let cwd = std::env::temp_dir();
            let session =
                super::spawn_session(&cwd, 80, 24, true, shell, args, None, None, None).expect("pty");
            struct Kill(std::sync::Arc<super::Session>);
            impl Drop for Kill {
                fn drop(&mut self) {
                    super::kill_session(&self.0);
                }
            }
            let _kill = Kill(session.clone());

            let cmd = format!("{python} - <<'PYEOF'\nprint('head-ok')\nPYEOF\necho tail-ok");
            super::enter_command(&session, "heredoc-tail");
            let result = super::run_marked(&session, &cmd).expect("heredoc-tail");
            super::leave_command(&session);
            assert_eq!(result.exit_code, 0, "{shell}: {result:?}");
            assert!(result.output.contains("head-ok"), "{shell}: {result:?}");
            assert!(result.output.contains("tail-ok"), "{shell}: {result:?}");

            let silent = format!("{python} - <<'PYEOF'\npass\nPYEOF\necho after-silent");
            super::enter_command(&session, "silent-tail");
            let silent_result = super::run_marked(&session, &silent).expect("silent-tail");
            super::leave_command(&session);
            assert_eq!(silent_result.exit_code, 0, "{shell}: {silent_result:?}");
            assert!(
                silent_result.output.contains("after-silent"),
                "{shell}: {silent_result:?}"
            );
            break;
        }
        assert!(ran, "no POSIX shell found for heredoc tail test");
    }

    #[cfg(unix)]
    #[test]
    fn zsh_keeps_exit_code_and_shows_the_command_in_the_pty() {
        let shell = ["/bin/zsh", "/usr/bin/zsh"].into_iter().find(|path| std::path::Path::new(path).is_file());
        let Some(shell) = shell else {
            return;
        };
        let user = std::env::temp_dir().join(format!("icoder-zsh-user-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&user);
        std::fs::create_dir_all(&user).expect("user rc dir");
        std::fs::write(user.join(".zshrc"), "bad_precmd() { true; }\nprecmd_functions+=(bad_precmd)\n").expect("zshrc");

        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 100, 24, true, shell, &[], Some(&user), None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let kill = Kill(session.clone());
        let integration = session.integration_dir.lock().expect("dir").clone();
        assert!(session.marker_hook.load(std::sync::atomic::Ordering::Acquire), "hook");
        let boot = session.boot_log.lock().expect("boot").clone();
        assert!(!boot.contains("__ic_post"), "{boot:?}");
        assert!(!boot.contains("ICODER_TOKEN"), "{boot:?}");

        super::enter_command(&session, "visible");
        let shown = super::run_marked(&session, "echo hello-visible").expect("echo");
        super::leave_command(&session);
        assert_eq!(shown.exit_code, 0, "{shown:?}");
        assert_eq!(shown.output, "hello-visible");
        let raw = session.last_raw.lock().expect("raw").clone();
        assert!(raw.contains("echo hello-visible"), "{raw:?}");
        assert!(raw.contains("hello-visible"), "{raw:?}");

        super::enter_command(&session, "fail");
        let failed = super::run_marked(&session, "false").expect("false");
        super::leave_command(&session);
        assert_eq!(failed.exit_code, 1, "{failed:?}");

        super::enter_command(&session, "missing");
        let missing = super::run_marked(&session, "nonexistent_cmd_xyz").expect("missing");
        super::leave_command(&session);
        assert_ne!(missing.exit_code, 0, "{missing:?}");
        assert!(
            missing.output.contains("nonexistent_cmd_xyz"),
            "diagnostic was dropped: {missing:?}"
        );

        drop(kill);
        drop(session);
        if let Some(dir) = integration {
            assert!(!dir.exists(), "integration dir was left behind: {}", dir.display());
        }
        let _ = std::fs::remove_dir_all(&user);
    }

    /// `!` в glob не должен раскрываться как history: иначе zsh обрывает строку до preexec.
    #[cfg(unix)]
    #[test]
    fn zsh_bang_in_glob_is_not_history_expansion() {
        let shell = ["/bin/zsh", "/usr/bin/zsh"].into_iter().find(|path| std::path::Path::new(path).is_file());
        let Some(shell) = shell else {
            return;
        };
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, shell, &["-f"], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());
        assert!(session.marker_hook.load(std::sync::atomic::Ordering::Acquire), "hook");

        super::enter_command(&session, "bang");
        let printed = super::run_marked(&session, "print -r -- 'bang-ok!'").expect("bang");
        super::leave_command(&session);
        assert!(!printed.still_running, "{printed:?}");
        assert_eq!(printed.exit_code, 0, "{printed:?}");
        assert!(printed.output.contains("bang-ok!"), "{printed:?}");
        assert!(!printed.output.contains("event not found"), "{printed:?}");

        super::enter_command(&session, "glob");
        let glob = super::run_marked_wait(
            &session,
            "mv /tmp/icoder-missing-xyz/.[!.]* .",
            std::time::Duration::from_secs(3),
        )
        .expect("glob");
        super::leave_command(&session);
        assert!(!glob.still_running, "{glob:?}");
        assert_ne!(glob.exit_code, 0, "{glob:?}");
        assert!(!glob.output.contains("event not found"), "{glob:?}");
    }

    /// Parse error zsh не зовёт preexec: D без C всё равно закрывает команду, следующая выполняется.
    #[cfg(unix)]
    #[test]
    fn zsh_parse_error_completes_without_hanging() {
        let shell = ["/bin/zsh", "/usr/bin/zsh"].into_iter().find(|path| std::path::Path::new(path).is_file());
        let Some(shell) = shell else {
            return;
        };
        let cwd = std::env::temp_dir();
        let session = super::spawn_session(&cwd, 80, 24, true, shell, &["-f"], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());
        assert!(session.marker_hook.load(std::sync::atomic::Ordering::Acquire), "hook");

        super::enter_command(&session, "parse");
        let failed = super::run_marked_wait(&session, ")", std::time::Duration::from_secs(3)).expect("parse");
        super::leave_command(&session);
        assert!(!failed.still_running, "{failed:?}");
        assert_ne!(failed.exit_code, 0, "{failed:?}");
        assert!(
            failed.output.contains("parse error"),
            "diagnostic was dropped: {failed:?}"
        );

        super::enter_command(&session, "after");
        let again = super::run_marked(&session, "echo still-alive").expect("shell died");
        super::leave_command(&session);
        assert_eq!(again.exit_code, 0, "{again:?}");
        assert!(again.output.contains("still-alive"), "{again:?}");
    }

    #[cfg(windows)]
    #[test]
    fn powershell_pty_reports_output_exit_code_and_cwd() {
        let cwd = std::env::temp_dir();
        let shell = super::default_shell();
        let session = super::spawn_session(&cwd, 80, 24, true, &shell, &[], None, None, None).expect("pty");
        struct Kill(std::sync::Arc<super::Session>);
        impl Drop for Kill {
            fn drop(&mut self) {
                super::kill_session(&self.0);
            }
        }
        let _kill = Kill(session.clone());
        assert!(
            session.marker_hook.load(std::sync::atomic::Ordering::Acquire),
            "PowerShell hook was not installed for {shell}"
        );

        super::enter_command(&session, "echo");
        let shown = super::run_marked(&session, "Write-Output hello-ps").expect("echo");
        super::leave_command(&session);
        assert_eq!(shown.exit_code, 0, "{shown:?}");
        assert!(shown.output.contains("hello-ps"), "{shown:?}");

        super::enter_command(&session, "fail");
        let failed = super::run_marked(&session, "cmd /c exit 7").expect("fail");
        super::leave_command(&session);
        assert_eq!(failed.exit_code, 7, "{failed:?}");

        super::enter_command(&session, "cd");
        let moved = super::run_marked(&session, "Set-Location -LiteralPath $env:TEMP; Get-Location | Select-Object -ExpandProperty Path").expect("cd");
        super::leave_command(&session);
        assert_eq!(moved.exit_code, 0, "{moved:?}");
        assert!(!moved.cwd.is_empty(), "{moved:?}");

        super::enter_command(&session, "multi");
        let multi = super::run_marked(&session, "Write-Output head-ok\nWrite-Output tail-ok").expect("multi");
        super::leave_command(&session);
        assert_eq!(multi.exit_code, 0, "{multi:?}");
        assert!(multi.output.contains("head-ok"), "{multi:?}");
        assert!(multi.output.contains("tail-ok"), "{multi:?}");
    }

    #[cfg(windows)]
    #[test]
    fn powershell_syntax_check_rejects_broken_input() {
        assert!(super::syntax_check_stderr("Write-Output hi").is_none());
        assert!(super::syntax_check_stderr("if ($true { Write-Output hi").is_some());
    }
}

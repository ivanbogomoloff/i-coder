use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use super::cdp::{local_browser_ws, local_target_ws};
use super::locate::{self, chrome_index_url};

const MAX_CHROME_BYTES: u64 = 400 * 1024 * 1024;

static CANCEL: AtomicBool = AtomicBool::new(false);
static KILL: Mutex<Option<ProcessKill>> = Mutex::new(None);

pub fn clear_cancel() {
    CANCEL.store(false, Ordering::SeqCst);
}

pub fn cancelled() -> bool {
    CANCEL.load(Ordering::SeqCst)
}

pub fn shutdown_chrome() {
    CANCEL.store(true, Ordering::SeqCst);
    if let Some(kill) = lock(&KILL).take() {
        kill.kill();
    }
}

struct ProcessKill {
    pid: u32,
    #[cfg(all(windows, target_pointer_width = "64"))]
    job: Option<WinJob>,
}

impl ProcessKill {
    fn kill(self) {
        if self.pid == 0 {
            return;
        }
        #[cfg(unix)]
        unsafe {
            let pid = self.pid as i32;
            if pid > 0 {
                libc::kill(-pid, libc::SIGKILL);
                libc::kill(pid, libc::SIGKILL);
            }
        }
        #[cfg(all(windows, target_pointer_width = "64"))]
        {
            drop(self.job);
            taskkill(self.pid);
        }
        #[cfg(all(windows, not(target_pointer_width = "64")))]
        {
            taskkill(self.pid);
        }
    }
}

pub struct ChromeProcess {
    pub child: Child,
    pub port: u16,
}

pub fn spawn_chrome(
    bin: &Path,
    profile: &Path,
    width: u32,
    height: u32,
) -> Result<ChromeProcess, String> {
    clear_singleton(profile);
    let port = free_port()?;
    let mut args = vec![
        "--headless=new".to_string(),
        format!("--remote-debugging-port={port}"),
        "--remote-debugging-address=127.0.0.1".into(),
        "--remote-allow-origins=*".into(),
        format!("--user-data-dir={}", profile.display()),
        "--no-first-run".into(),
        "--no-default-browser-check".into(),
        "--disable-extensions".into(),
        "--disable-sync".into(),
        "--disable-background-networking".into(),
        "--disable-component-update".into(),
        format!("--window-size={width},{height}"),
        "--force-device-scale-factor=1".into(),
    ];
    #[cfg(target_os = "macos")]
    args.push("--use-mock-keychain".into());
    args.push("about:blank".into());
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let child = cmd
        .spawn()
        .map_err(|err| format!("не удалось запустить браузер: {err}"))?;
    remember(child.id(), &child);
    Ok(ChromeProcess { child, port })
}

fn remember(pid: u32, child: &Child) {
    #[cfg(all(windows, target_pointer_width = "64"))]
    let job = WinJob::attach(child);
    #[cfg(not(all(windows, target_pointer_width = "64")))]
    let _ = child;
    let mut slot = lock(&KILL);
    if let Some(old) = slot.take() {
        old.kill();
    }
    *slot = Some(ProcessKill {
        pid,
        #[cfg(all(windows, target_pointer_width = "64"))]
        job,
    });
}

pub async fn wait_browser(port: u16, child: &mut Child) -> Result<String, String> {
    for _ in 0..50 {
        if cancelled() {
            return Err("закрыто".into());
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            return Err("браузер закрылся сразу после запуска".into());
        }
        if let Ok(version) = devtools_json(port, "/json/version").await {
            if let Some(ws) = local_browser_ws(port, &version) {
                return Ok(ws);
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Err("браузер не открыл порт отладки".into())
}

pub async fn wait_target(port: u16, target_id: &str) -> Result<String, String> {
    for _ in 0..25 {
        if cancelled() {
            return Err("закрыто".into());
        }
        if let Ok(list) = devtools_json(port, "/json/list").await {
            if let Some(ws) = local_target_ws(port, &list, target_id) {
                return Ok(ws);
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Err("браузер не открыл страницу чата".into())
}

pub async fn devtools_json(port: u16, path: &str) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|err| err.to_string())?;
    let text = client
        .get(format!("http://127.0.0.1:{port}{path}"))
        .send()
        .await
        .map_err(|err| err.to_string())?
        .text()
        .await
        .map_err(|err| err.to_string())?;
    serde_json::from_str(&text).map_err(|err| err.to_string())
}

pub async fn ensure_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let testing = app_dir(app, "agent-browser-chrome")?;
    if let Some(path) = locate::system_browser() {
        return Ok(path);
    }
    if let Some(path) = locate::installed_testing(&testing) {
        return Ok(path);
    }
    let Some(platform) = locate::current_platform() else {
        return Err(
            "На этой системе нет Chrome for Testing. Установите Chrome, Edge, Brave или Chromium."
                .into(),
        );
    };
    download(app, &testing, platform).await?;
    locate::installed_testing(&testing).ok_or_else(|| "Не удалось подготовить Chrome".into())
}

pub fn profile_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app_dir(app, "agent-browser")
}

pub fn emit_progress(app: &AppHandle, phase: &str, received: u64, total: u64, message: &str) {
    let _ = app.emit(
        "browser-install",
        json!({
            "phase": phase,
            "received": received,
            "total": total,
            "message": message,
        }),
    );
}

fn app_dir(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| err.to_string())?
        .join(name);
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    Ok(dir)
}

async fn download(app: &AppHandle, dir: &Path, platform: &str) -> Result<(), String> {
    if cancelled() {
        return Err("закрыто".into());
    }
    emit_progress(app, "download", 0, 0, "Скачиваю Chrome…");
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|err| err.to_string())?;
    let index = client
        .get(chrome_index_url())
        .send()
        .await
        .map_err(|err| format!("не удалось получить список сборок Chrome: {err}"))?;
    if !index.status().is_success() {
        return Err(format!(
            "список сборок Chrome недоступен: {}",
            index.status()
        ));
    }
    let body = index
        .text()
        .await
        .map_err(|err| format!("не удалось прочитать список сборок Chrome: {err}"))?;
    let zip_url = locate::chrome_zip_url(&body, platform)?;
    let archive = dir.join("download.zip");
    let mut response = client
        .get(&zip_url)
        .send()
        .await
        .map_err(|err| format!("не удалось скачать Chrome: {err}"))?;
    if !response.status().is_success() {
        return Err(format!("загрузка Chrome отклонена: {}", response.status()));
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(&archive).map_err(|err| err.to_string())?;
    let mut received: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    loop {
        if cancelled() {
            let _ = std::fs::remove_file(&archive);
            return Err("закрыто".into());
        }
        let Some(chunk) = response
            .chunk()
            .await
            .map_err(|err| format!("обрыв загрузки Chrome: {err}"))?
        else {
            break;
        };
        received += chunk.len() as u64;
        if received > MAX_CHROME_BYTES {
            let _ = std::fs::remove_file(&archive);
            return Err("файл Chrome слишком большой".into());
        }
        file.write_all(&chunk).map_err(|err| err.to_string())?;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            emit_progress(
                app,
                "download",
                received,
                total.max(received),
                "Скачиваю Chrome…",
            );
            last_emit = Instant::now();
        }
    }
    file.flush().map_err(|err| err.to_string())?;
    emit_progress(
        app,
        "unpack",
        received,
        total.max(received),
        "Распаковываю Chrome…",
    );
    extract_zip(&archive, dir)?;
    let _ = std::fs::remove_file(&archive);
    #[cfg(target_os = "macos")]
    clear_quarantine(dir);
    if let Some(bin) = locate::installed_testing(dir) {
        ensure_exec(&bin);
    }
    Ok(())
}

fn extract_zip(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|err| err.to_string())?;
    let mut zip =
        zip::ZipArchive::new(file).map_err(|err| format!("архив Chrome повреждён: {err}"))?;
    for index in 0..zip.len() {
        if cancelled() {
            return Err("закрыто".into());
        }
        let mut entry = zip
            .by_index(index)
            .map_err(|err| format!("архив Chrome повреждён: {err}"))?;
        let Some(rel) = entry.enclosed_name().map(|path| path.to_path_buf()) else {
            return Err("архив Chrome содержит небезопасный путь".into());
        };
        let out = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|err| err.to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        let mut target = std::fs::File::create(&out).map_err(|err| err.to_string())?;
        io::copy(&mut entry, &mut target).map_err(|err| err.to_string())?;
        drop(target);
        if let Some(mode) = entry.unix_mode() {
            set_mode(&out, mode & 0o777);
        }
    }
    Ok(())
}

fn set_mode(path: &Path, mode: u32) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode);
    }
}

fn ensure_exec(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perm = meta.permissions();
            if perm.mode() & 0o111 == 0 {
                perm.set_mode(perm.mode() | 0o755);
                let _ = std::fs::set_permissions(path, perm);
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

#[cfg(target_os = "macos")]
fn clear_quarantine(dir: &Path) {
    let _ = Command::new("xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn clear_singleton(dir: &Path) {
    for name in ["SingletonLock", "SingletonSocket", "SingletonCookie"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

fn free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|err| err.to_string())?;
    let port = listener.local_addr().map_err(|err| err.to_string())?.port();
    drop(listener);
    Ok(port)
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

#[cfg(windows)]
fn taskkill(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(all(windows, target_pointer_width = "64"))]
struct WinJob(*mut std::ffi::c_void);

#[cfg(all(windows, target_pointer_width = "64"))]
unsafe impl Send for WinJob {}

#[cfg(all(windows, target_pointer_width = "64"))]
impl WinJob {
    fn attach(child: &Child) -> Option<Self> {
        use std::os::windows::io::AsRawHandle;
        const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
        const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

        #[repr(C)]
        struct BasicLimit {
            per_process_user_time_limit: i64,
            per_job_user_time_limit: i64,
            limit_flags: u32,
            _pad1: u32,
            minimum_working_set_size: usize,
            maximum_working_set_size: usize,
            active_process_limit: u32,
            _pad2: u32,
            affinity: usize,
            priority_class: u32,
            scheduling_class: u32,
        }

        #[repr(C)]
        struct IoCounters {
            read_operation_count: u64,
            write_operation_count: u64,
            other_operation_count: u64,
            read_transfer_count: u64,
            write_transfer_count: u64,
            other_transfer_count: u64,
        }

        #[repr(C)]
        struct ExtendedLimit {
            basic: BasicLimit,
            io_info: IoCounters,
            process_memory_limit: usize,
            job_memory_limit: usize,
            peak_process_memory_used: usize,
            peak_job_memory_used: usize,
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn CreateJobObjectW(
                attrs: *mut std::ffi::c_void,
                name: *const u16,
            ) -> *mut std::ffi::c_void;
            fn SetInformationJobObject(
                job: *mut std::ffi::c_void,
                class: i32,
                info: *const std::ffi::c_void,
                len: u32,
            ) -> i32;
            fn AssignProcessToJobObject(
                job: *mut std::ffi::c_void,
                process: *mut std::ffi::c_void,
            ) -> i32;
            fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
        }

        let job = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
        if job.is_null() || job == (-1isize as *mut std::ffi::c_void) {
            return None;
        }
        let mut info = ExtendedLimit {
            basic: BasicLimit {
                per_process_user_time_limit: 0,
                per_job_user_time_limit: 0,
                limit_flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                _pad1: 0,
                minimum_working_set_size: 0,
                maximum_working_set_size: 0,
                active_process_limit: 0,
                _pad2: 0,
                affinity: 0,
                priority_class: 0,
                scheduling_class: 0,
            },
            io_info: IoCounters {
                read_operation_count: 0,
                write_operation_count: 0,
                other_operation_count: 0,
                read_transfer_count: 0,
                write_transfer_count: 0,
                other_transfer_count: 0,
            },
            process_memory_limit: 0,
            job_memory_limit: 0,
            peak_process_memory_used: 0,
            peak_job_memory_used: 0,
        };
        let ok = unsafe {
            SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &mut info as *mut ExtendedLimit as *const std::ffi::c_void,
                std::mem::size_of::<ExtendedLimit>() as u32,
            )
        };
        if ok == 0 {
            unsafe { CloseHandle(job) };
            return None;
        }
        let assigned = unsafe {
            AssignProcessToJobObject(job, child.as_raw_handle() as *mut std::ffi::c_void)
        };
        if assigned == 0 {
            unsafe { CloseHandle(job) };
            return None;
        }
        Some(WinJob(job))
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
impl Drop for WinJob {
    fn drop(&mut self) {
        #[link(name = "kernel32")]
        extern "system" {
            fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
        }
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
            self.0 = std::ptr::null_mut();
        }
    }
}

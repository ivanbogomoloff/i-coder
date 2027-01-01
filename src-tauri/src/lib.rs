mod agent_browser;
mod auth_callback;
mod clipboard;
mod codex_oauth;
mod db;
mod fetch_page_text;
mod git;
mod host_env;
mod http;
mod ide_mcp;
mod local_kv;
mod lsp;
mod mcp;
mod navigation;
mod search;
mod skills;
mod ssh;
mod terminal;
mod web_search;

// Read so a new icon file rebuilds this crate and re-embeds the dock icon.
const _: &str = env!("ICODER_ICON_STAMP");

use tauri::Manager;
use tauri_plugin_fs::FsExt;
use tauri_plugin_opener::OpenerExt;

#[derive(serde::Serialize, Clone, Debug)]
#[serde(tag = "kind", content = "value")]
enum StartupProject {
    #[serde(rename = "folder")]
    Folder(String),
    #[serde(rename = "cloud")]
    Cloud(String),
}

fn parse_startup<I>(args: I) -> Option<StartupProject>
where
    I: IntoIterator<Item = String>,
{
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg == "--cloud" {
            let id = args.next()?;
            if id.is_empty() || id.contains('/') || id.contains('\\') {
                return None;
            }
            return Some(StartupProject::Cloud(id));
        }
        if arg.starts_with('-') {
            continue;
        }
        let path = std::path::Path::new(&arg);
        if path.is_absolute() && path.is_dir() {
            return Some(StartupProject::Folder(arg));
        }
    }
    None
}

#[tauri::command]
fn startup_project() -> Option<StartupProject> {
    parse_startup(std::env::args().skip(1))
}

#[tauri::command]
fn open_project_in_new_window(kind: String, value: String) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|err| err.to_string())?;
    let mut cmd = std::process::Command::new(exe);
    match kind.as_str() {
        "cloud" => {
            if value.is_empty() || value.contains('/') || value.contains('\\') {
                return Err("Некорректный облачный проект".into());
            }
            cmd.arg("--cloud").arg(value);
        }
        "folder" => {
            let path = std::path::Path::new(&value);
            if !path.is_absolute() || !path.is_dir() {
                return Err("Нужна существующая папка".into());
            }
            cmd.arg(value);
        }
        _ => return Err("Неизвестный тип проекта".into()),
    }
    cmd.spawn().map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
fn temp_dir() -> String {
    std::env::temp_dir().to_string_lossy().into_owned()
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn allow_project_dir(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let raw = std::path::PathBuf::from(&path);
    if !raw.is_absolute() {
        return Err("Нужен абсолютный путь".into());
    }
    app.fs_scope()
        .allow_directory(&raw, true)
        .map_err(|err| err.to_string())?;
    app.asset_protocol_scope()
        .allow_directory(&raw, true)
        .map_err(|err| err.to_string())?;
    if let Ok(canon) = std::fs::canonicalize(&raw) {
        if canon != raw {
            app.fs_scope()
                .allow_directory(&canon, true)
                .map_err(|err| err.to_string())?;
            app.asset_protocol_scope()
                .allow_directory(&canon, true)
                .map_err(|err| err.to_string())?;
        }
    }
    Ok(())
}

/// Open a file already inside the FS scope with the system default app.
#[tauri::command]
fn open_preview_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let raw = std::path::PathBuf::from(&path);
    if !raw.is_absolute() || !app.fs_scope().is_allowed(&raw) {
        return Err("Предпросмотр доступен только для файлов проекта".into());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|err| err.to_string())
}

/// Окно из tauri.conf.json создаётся здесь, а не автоматически: на macOS
/// конфиг WKWebView нужно задать до создания webview.
fn open_main_window(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("окно main не задано в tauri.conf.json")?;
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), window)?;
    #[cfg(target_os = "macos")]
    {
        builder = builder.with_webview_configuration(macos_webview_configuration());
    }
    // target=_blank and window.open never reach on_navigation. Deny the extra
    // webview and send external http(s) to the system browser instead.
    let handle = app.handle().clone();
    builder = builder.on_new_window(move |url, _features| {
        navigation::open_external_http(&handle, &url);
        tauri::webview::NewWindowResponse::Deny
    });
    builder.build()?;
    Ok(())
}

/// macOS 15 рисует синюю кнопку Writing Tools на многострочных полях и
/// contenteditable и не убирает её. Отключение только через конфиг webview,
/// до его создания. NSWritingToolsBehaviorNone == -1.
#[cfg(target_os = "macos")]
fn macos_webview_configuration() -> objc2::rc::Retained<objc2_web_kit::WKWebViewConfiguration> {
    use objc2::runtime::NSObjectProtocol;
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_web_kit::WKWebViewConfiguration;

    let mtm = MainThreadMarker::new().expect("окно создаётся на главном потоке");
    let config = unsafe { WKWebViewConfiguration::new(mtm) };
    if config.respondsToSelector(sel!(setWritingToolsBehavior:)) {
        unsafe {
            let _: () = msg_send![&*config, setWritingToolsBehavior: -1isize];
        }
    }
    config
}

/// Системный Undo/Redo на macOS забирает ⌘Z у child webview и вызывает undo WebKit.
/// CodeMirror его не видит. Свои пункты шлют событие, а страница решает, что отменять.
#[cfg(target_os = "macos")]
fn install_edit_menu(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Emitter;
    use tauri::menu::{
        AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    };

    let handle = app.handle();
    let pkg = handle.package_info();
    let config = handle.config();
    let about_metadata = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|publisher| vec![publisher]),
        ..Default::default()
    };

    let undo = MenuItem::with_id(handle, "edit-undo", "Undo", true, Some("cmd+KeyZ"))?;
    let redo = MenuItem::with_id(handle, "edit-redo", "Redo", true, Some("shift+cmd+KeyZ"))?;

    let app_menu = Submenu::with_items(
        handle,
        pkg.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(handle, None, Some(about_metadata))?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::services(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::hide(handle, None)?,
            &PredefinedMenuItem::hide_others(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::quit(handle, None)?,
        ],
    )?;
    let file_menu = Submenu::with_items(
        handle,
        "File",
        true,
        &[&PredefinedMenuItem::close_window(handle, None)?],
    )?;
    let edit_menu = Submenu::with_items(
        handle,
        "Edit",
        true,
        &[
            &undo,
            &redo,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::cut(handle, None)?,
            &PredefinedMenuItem::copy(handle, None)?,
            &PredefinedMenuItem::paste(handle, None)?,
            &PredefinedMenuItem::select_all(handle, None)?,
        ],
    )?;
    let view_menu = Submenu::with_items(
        handle,
        "View",
        true,
        &[&PredefinedMenuItem::fullscreen(handle, None)?],
    )?;
    let window_menu = Submenu::with_id_and_items(
        handle,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(handle, None)?,
            &PredefinedMenuItem::maximize(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::close_window(handle, None)?,
        ],
    )?;
    let help_menu = Submenu::with_id(handle, HELP_SUBMENU_ID, "Help", true)?;
    let menu = Menu::with_items(
        handle,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ],
    )?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let name = match event.id().as_ref() {
            "edit-undo" => "edit-undo",
            "edit-redo" => "edit-redo",
            _ => return,
        };
        let _ = app.emit(name, ());
    });
    Ok(())
}

/// Cancel every navigation that leaves the app and open http(s) in the system browser.
fn navigation_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            if webview.label() == web_search::WINDOW_LABEL {
                return web_search::allow_search_navigation(url);
            }
            if navigation::is_app_url(url) {
                return true;
            }
            navigation::open_external_http(webview, url);
            false
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(navigation_guard())
        .plugin(tauri_plugin_deep_link::init())
        .manage(http::HttpState::new())
        .manage(local_kv::LocalKvState::new())
        .manage(lsp::LspState::default())
        .manage(mcp::McpState::default())
        .manage(ide_mcp::IdeMcpState::new())
        .manage(terminal::TerminalState::default())
        .manage(db::DbState::new())
        .manage(ssh::SshState::new())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            install_edit_menu(app)?;
            open_main_window(app)?;
            http::init(app.handle())?;
            local_kv::init(app.handle())?;
            lsp::init(app.handle())?;
            ide_mcp::init(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            allow_project_dir,
            open_preview_path,
            temp_dir,
            startup_project,
            open_project_in_new_window,
            quit_app,
            auth_callback::listen_desktop_auth,
            http::http_loopback,
            local_kv::local_kv_get,
            local_kv::local_kv_set,
            local_kv::local_kv_delete,
            local_kv::local_kv_keys,
            local_kv::local_kv_dump,
            local_kv::local_kv_clear,
            git::git_available,
            host_env::host_environment,
            git::git_log,
            git::git_log_line,
            git::git_conflict_paths,
            git::git_show,
            git::git_head,
            git::git_checkout_file,
            git::git_staged,
            git::git_status_snapshot,
            git::git_add,
            git::git_commit,
            git::git_branches,
            git::git_diff_numstat,
            git::git_diff_worktree,
            git::git_show_index,
            git::git_log_grep,
            lsp::lsp_platform,
            lsp::lsp_detect,
            lsp::lsp_pick_binary,
            lsp::lsp_probe,
            lsp::lsp_registry_get,
            lsp::lsp_install,
            lsp::lsp_install_cancel,
            lsp::lsp_uninstall,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            mcp::mcp_start,
            mcp::mcp_call,
            mcp::mcp_stop,
            mcp::mcp_stop_all,
            ide_mcp::ide_mcp_status,
            ide_mcp::ide_mcp_set_enabled,
            ide_mcp::ide_mcp_ready,
            ide_mcp::ide_mcp_respond,
            ide_mcp::ide_mcp_ensure_dir,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            terminal::terminal_close_all,
            terminal::terminal_approval_respond,
            terminal::agent_run_command,
            terminal::agent_poll_command,
            terminal::agent_cancel_command,
            search::project_search,
            search::project_text_search,
            skills::skill_scan,
            clipboard::clipboard_read,
            web_search::agent_web_search,
            fetch_page_text::agent_fetch_page_text,
            agent_browser::browser_open,
            agent_browser::browser_ensure_session,
            agent_browser::browser_close,
            agent_browser::browser_close_session,
            agent_browser::browser_snapshot,
            agent_browser::browser_click,
            agent_browser::browser_type,
            agent_browser::browser_key,
            agent_browser::browser_scroll,
            agent_browser::browser_back,
            agent_browser::browser_reload,
            agent_browser::browser_set_preview,
            agent_browser::browser_stream_url,
            agent_browser::browser_watch_frames,
            agent_browser::browser_pointer,
            agent_browser::browser_wheel,
            agent_browser::browser_insert,
            db::db_test,
            db::db_introspect,
            db::db_table_page,
            db::db_apply_changes,
            db::db_exec,
            db::db_close,
            ssh::ssh_test,
            ssh::ssh_connect,
            ssh::ssh_list,
            ssh::ssh_read,
            ssh::ssh_write,
            ssh::ssh_stat,
            ssh::ssh_mkdir,
            ssh::ssh_rename,
            ssh::ssh_remove,
            ssh::ssh_close,
            ssh::ssh_mock_reset,
            ssh::ssh_mock_seed,
            ssh::ssh_mock_read,
            codex_oauth::codex_oauth_status,
            codex_oauth::codex_oauth_login,
            codex_oauth::codex_oauth_ensure
        ])
        .build(tauri::generate_context!())
        .expect("error while building i-coder")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                lsp::shutdown_all(app);
                mcp::shutdown_all(app);
                ide_mcp::shutdown(app);
                terminal::shutdown_all(app);
                db::shutdown_all(app);
                ssh::shutdown_all(app);
                agent_browser::shutdown();
                codex_oauth::shutdown_all();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::parse_startup;

    #[test]
    fn parses_cloud_and_skips_flags() {
        let got = parse_startup(["-psn_0".into(), "--cloud".into(), "abc-123".into()]);
        match got {
            Some(super::StartupProject::Cloud(id)) => assert_eq!(id, "abc-123"),
            other => panic!("expected cloud, got {other:?}"),
        }
    }

    #[test]
    fn parses_existing_directory() {
        let dir = std::env::temp_dir();
        let got = parse_startup([dir.to_string_lossy().into_owned()]);
        match got {
            Some(super::StartupProject::Folder(path)) => {
                assert_eq!(std::path::Path::new(&path), dir.as_path());
            }
            other => panic!("expected folder, got {other:?}"),
        }
    }

    #[test]
    fn rejects_cloud_id_with_slash() {
        assert!(parse_startup(["--cloud".into(), "a/b".into()]).is_none());
    }
}

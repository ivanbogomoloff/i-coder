use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde::Serialize;

#[derive(Serialize, Debug, PartialEq, Eq, Clone)]
pub struct GitLogRow {
    pub oid: String,
    pub author: String,
    pub timestamp: i64,
    pub parent: Option<String>,
    pub message: String,
}

pub fn parse_git_log(stdout: &str) -> Vec<GitLogRow> {
    let mut rows = Vec::new();
    for line in stdout.split('\n') {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.splitn(5, '\u{1f}').collect();
        if parts.len() != 5 {
            continue;
        }
        let Ok(timestamp) = parts[2].parse::<i64>() else {
            continue;
        };
        let oid = parts[0].trim();
        if oid.is_empty() {
            continue;
        }
        let parent = parts[3]
            .split_whitespace()
            .next()
            .filter(|item| !item.is_empty())
            .map(str::to_string);
        rows.push(GitLogRow {
            oid: oid.to_string(),
            author: parts[1].to_string(),
            timestamp,
            parent,
            message: parts[4].to_string(),
        });
    }
    rows
}

#[derive(Serialize, Debug, PartialEq, Eq, Clone)]
pub struct GitPathStatus {
    pub path: String,
    pub kind: String,
}

#[derive(Serialize, Debug, PartialEq, Eq, Clone)]
pub struct GitStatusSnapshot {
    pub staged: Vec<String>,
    pub paths: Vec<GitPathStatus>,
}

fn prefer_kind<'a>(current: &'a str, next: &'a str) -> &'a str {
    if current == "deleted" || next == "deleted" {
        "deleted"
    } else if current == "added" || next == "added" {
        "added"
    } else {
        "modified"
    }
}

fn push_kind(paths: &mut Vec<GitPathStatus>, path: &str, kind: &str) {
    if path.is_empty() {
        return;
    }
    if let Some(existing) = paths.iter_mut().find(|row| row.path == path) {
        existing.kind = prefer_kind(&existing.kind, kind).to_string();
        return;
    }
    paths.push(GitPathStatus {
        path: path.to_string(),
        kind: kind.to_string(),
    });
}

/// `XY` porcelain v1. Удаление важнее добавления и правки.
fn kind_of(index: char, worktree: char) -> Option<&'static str> {
    if index == '!' || worktree == '!' {
        return None;
    }
    if index == 'D' || worktree == 'D' {
        return Some("deleted");
    }
    if index == '?' || index == 'A' || worktree == 'A' {
        return Some("added");
    }
    if matches!(index, 'M' | 'T' | 'U') || matches!(worktree, 'M' | 'T' | 'U') {
        return Some("modified");
    }
    None
}

/// Porcelain v1 `-z`: staged paths (index column) and a tab kind per path.
/// Renames and copies put the destination path in the following NUL record.
pub fn parse_status_porcelain(stdout: &str) -> GitStatusSnapshot {
    let mut parts = stdout.split('\0').filter(|item| !item.is_empty());
    let mut staged = Vec::new();
    let mut paths = Vec::new();
    while let Some(entry) = parts.next() {
        let bytes = entry.as_bytes();
        if bytes.len() < 4 || bytes[2] != b' ' {
            continue;
        }
        let index = bytes[0] as char;
        let worktree = bytes[1] as char;
        if index == 'R' || index == 'C' {
            let src = &entry[3..];
            if let Some(dest) = parts.next() {
                if !dest.is_empty() {
                    staged.push(dest.to_string());
                }
                if index == 'R' {
                    push_kind(&mut paths, src, "deleted");
                }
                let dest_kind = if worktree == 'D' { "deleted" } else { "added" };
                push_kind(&mut paths, dest, dest_kind);
            }
            continue;
        }
        if index == '!' || worktree == '!' {
            continue;
        }
        if index != ' ' && index != '?' {
            staged.push(entry[3..].to_string());
        }
        if let Some(kind) = kind_of(index, worktree) {
            push_kind(&mut paths, &entry[3..], kind);
        }
    }
    GitStatusSnapshot { staged, paths }
}

/// Index column other than space or `?` is staged.
pub fn parse_staged_porcelain(stdout: &str) -> Vec<String> {
    parse_status_porcelain(stdout).staged
}

fn require_repo_dir(dir: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(dir);
    if !path.is_absolute() {
        return Err("Нужен абсолютный путь".into());
    }
    if !path.is_dir() {
        return Err("Папка проекта не найдена".into());
    }
    Ok(path)
}

fn require_rel_path(path: &str) -> Result<(), String> {
    let windows_drive = path.len() >= 3
        && path.as_bytes()[1] == b':'
        && (path.as_bytes()[2] == b'/' || path.as_bytes()[2] == b'\\');
    if path.is_empty()
        || path.starts_with('/')
        || path.starts_with('\\')
        || windows_drive
        || path.contains('\0')
        || path.split(['/', '\\']).any(|seg| seg == ".." || seg.is_empty())
    {
        return Err("Некорректный путь".into());
    }
    Ok(())
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct GitNumstat {
    pub path: String,
    pub added: u32,
    pub deleted: u32,
    pub binary: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCompare {
    pub base_oid: String,
    pub head_oid: String,
    pub files: Vec<GitNumstat>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct GitBranches {
    pub current: String,
    pub names: Vec<String>,
    #[serde(rename = "defaultBranch")]
    pub default_branch: Option<String>,
}

/// Line count of a brand-new file. A NUL byte marks it binary, same as `git diff --numstat`.
fn count_new_file(bytes: &[u8]) -> (u32, bool) {
    if bytes.iter().any(|byte| *byte == 0) {
        return (0, true);
    }
    if bytes.is_empty() {
        return (0, false);
    }
    let mut lines = bytes.iter().filter(|byte| **byte == b'\n').count() as u32;
    if !bytes.ends_with(&[b'\n']) {
        lines += 1;
    }
    (lines, false)
}

fn untracked_numstat(dir: &Path, path: &str) -> GitNumstat {
    let full = dir.join(path);
    let bytes = std::fs::read(&full).unwrap_or_default();
    let (added, binary) = count_new_file(&bytes);
    GitNumstat {
        path: path.to_string(),
        added,
        deleted: 0,
        binary,
    }
}

pub fn parse_numstat(stdout: &str) -> Vec<GitNumstat> {
    let mut files: Vec<GitNumstat> = Vec::new();
    // Незавершённый merge печатает один путь дважды. Ключ списка Svelte — путь, дубль его ломает.
    let mut index = std::collections::HashMap::<String, usize>::new();
    for line in stdout.split('\n') {
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, '\t');
        let (Some(added), Some(deleted), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if path.is_empty() {
            continue;
        }
        let row = if added == "-" && deleted == "-" {
            GitNumstat {
                path: path.to_string(),
                added: 0,
                deleted: 0,
                binary: true,
            }
        } else {
            let (Ok(added), Ok(deleted)) = (added.parse::<u32>(), deleted.parse::<u32>()) else {
                continue;
            };
            GitNumstat {
                path: path.to_string(),
                added,
                deleted,
                binary: false,
            }
        };
        if let Some(&at) = index.get(&row.path) {
            let prev = &mut files[at];
            if row.binary || prev.binary {
                prev.binary = true;
                prev.added = 0;
                prev.deleted = 0;
            } else {
                prev.added += row.added;
                prev.deleted += row.deleted;
            }
            continue;
        }
        index.insert(row.path.clone(), files.len());
        files.push(row);
    }
    files
}

pub fn parse_branch_names(stdout: &str) -> Vec<String> {
    stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect()
}

/// `git symbolic-ref --short refs/remotes/origin/HEAD` → `origin/main` → `main`.
pub fn branch_from_origin_symbolic(short: &str) -> Option<String> {
    let name = short.trim();
    let rest = name.strip_prefix("origin/")?;
    if rest.is_empty()
        || rest.starts_with('/')
        || rest.ends_with('/')
        || rest.contains("..")
        || rest.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return None;
    }
    Some(rest.to_string())
}

fn require_ref(name: &str) -> Result<(), String> {
    let bad = name.is_empty()
        || name.len() > 250
        || name.starts_with('-')
        || name.contains('\0')
        || name.contains("..")
        || name.split('/').any(|seg| seg.is_empty() || seg.starts_with('.') || seg.ends_with('.'));
    let safe = name
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'_' | b'.' | b'-'));
    if bad || !safe {
        return Err("Некорректное имя ветки".into());
    }
    Ok(())
}

fn rev_parse(dir: &Path, rev: &str) -> Result<String, String> {
    let text = success_text(run_git(Some(dir), &["rev-parse", "--verify", &format!("{rev}^{{commit}}")])?)?;
    Ok(text.trim().to_string())
}

fn require_oid(oid: &str) -> Result<(), String> {
    let len = oid.len();
    if (4..=64).contains(&len) && oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(());
    }
    Err("Некорректный хеш коммита".into())
}

fn run_git(dir: Option<&Path>, args: &[&str]) -> Result<Output, String> {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0").env("GIT_PAGER", "cat");
    if let Some(dir) = dir {
        cmd.current_dir(dir);
    }
    cmd.args(args).output().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            "Git не найден в PATH".into()
        } else {
            err.to_string()
        }
    })
}

fn success_text(output: Output) -> Result<String, String> {
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&output.stderr);
    let msg = err.trim();
    Err(if msg.is_empty() {
        "git завершился с ошибкой".into()
    } else {
        msg.to_string()
    })
}

#[tauri::command]
pub fn git_available() -> bool {
    run_git(None, &["--version"])
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[tauri::command]
pub fn git_log(dir: String, path: String, depth: u32) -> Result<Vec<GitLogRow>, String> {
    let dir = require_repo_dir(&dir)?;
    require_rel_path(&path)?;
    let n = depth.max(1).to_string();
    let output = run_git(
        Some(&dir),
        &[
            "log",
            "-n",
            &n,
            "--format=%H%x1f%an%x1f%at%x1f%P%x1f%s",
            "--",
            &path,
        ],
    )?;
    Ok(parse_git_log(&success_text(output)?))
}

fn require_line(line: u32) -> Result<(), String> {
    if line < 1 {
        return Err("Номер строки должен быть больше нуля".into());
    }
    Ok(())
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct GitLineLog {
    pub entries: Vec<GitLogRow>,
    pub origin: Option<GitLogRow>,
}

/// История одной строки: `git log -L` и отдельно самый старый коммит этой строки.
fn git_log_line_blocking(dir: String, path: String, line: u32, depth: u32) -> Result<GitLineLog, String> {
    let dir = require_repo_dir(&dir)?;
    require_rel_path(&path)?;
    require_line(line)?;
    let n = depth.max(1).to_string();
    let spec = format!("{line},{line}:{path}");
    const FORMAT: &str = "--format=%H%x1f%an%x1f%at%x1f%P%x1f%s";
    let entries = parse_git_log(&success_text(run_git(
        Some(&dir),
        &["log", "-L", &spec, "-n", &n, "--no-patch", FORMAT],
    )?)?);
    // `-n` применяется до `--reverse`, поэтому `-n 1 --reverse` — это всё ещё самый новый коммит.
    // Если страница уже полная история, последний в ней и есть появление строки.
    let origin = if (entries.len() as u32) < depth.max(1) {
        entries.last().cloned()
    } else {
        let reversed = success_text(run_git(
            Some(&dir),
            &["log", "-L", &spec, "--reverse", "--no-patch", FORMAT],
        )?)?;
        let first = reversed.split('\n').next().unwrap_or("");
        parse_git_log(first).into_iter().next()
    };
    Ok(GitLineLog { entries, origin })
}

/// `git log -L` не блокирует окно: панель истории успевает показать загрузку.
#[tauri::command]
pub async fn git_log_line(dir: String, path: String, line: u32, depth: u32) -> Result<GitLineLog, String> {
    tauri::async_runtime::spawn_blocking(move || git_log_line_blocking(dir, path, line, depth))
        .await
        .map_err(|err| err.to_string())?
}

/// Пути из `git grep -z`: NUL-разделитель, без кавычек. Срезает префикс `./`.
pub(crate) fn parse_conflict_paths(stdout: &[u8]) -> Vec<String> {
    let mut paths = Vec::new();
    for part in stdout.split(|byte| *byte == 0) {
        if part.is_empty() {
            continue;
        }
        let mut path = String::from_utf8_lossy(part).into_owned();
        if let Some(stripped) = path.strip_prefix("./") {
            path = stripped.to_string();
        }
        path = path.replace('\\', "/");
        if !path.is_empty() {
            paths.push(path);
        }
    }
    paths
}

/// `git grep` применяет `.gitignore` и не открывает эти пути. Код 1 — совпадений нет.
fn conflict_paths_blocking(dir: std::path::PathBuf) -> Result<Vec<String>, String> {
    let output = run_git(
        Some(&dir),
        &["grep", "-I", "-l", "-z", "-e", "^<<<<<<< ", "--", "."],
    )?;
    if output.status.success() || output.status.code() == Some(1) {
        return Ok(parse_conflict_paths(&output.stdout));
    }
    let err = String::from_utf8_lossy(&output.stderr);
    let msg = err.trim();
    Err(if msg.is_empty() {
        "git завершился с ошибкой".into()
    } else {
        msg.to_string()
    })
}

/// Файлы рабочего дерева с маркером конфликта. Игнорируемые пути не открываются.
#[tauri::command]
pub async fn git_conflict_paths(dir: String) -> Result<Vec<String>, String> {
    let dir = require_repo_dir(&dir)?;
    tauri::async_runtime::spawn_blocking(move || conflict_paths_blocking(dir))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn git_show(dir: String, oid: String, path: String) -> Result<String, String> {
    let dir = require_repo_dir(&dir)?;
    require_oid(&oid)?;
    require_rel_path(&path)?;
    let spec = format!("{oid}:{path}");
    let output = run_git(Some(&dir), &["show", &spec])?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    if output.status.code() == Some(128) {
        return Ok(String::new());
    }
    success_text(output)
}

#[tauri::command]
pub fn git_head(dir: String) -> Result<String, String> {
    let dir = require_repo_dir(&dir)?;
    let text = success_text(run_git(Some(&dir), &["rev-parse", "HEAD"])?)?;
    Ok(text.trim().to_string())
}

#[tauri::command]
pub fn git_checkout_file(dir: String, path: String) -> Result<(), String> {
    let dir = require_repo_dir(&dir)?;
    require_rel_path(&path)?;
    success_text(run_git(Some(&dir), &["checkout", "HEAD", "--", &path])?)?;
    Ok(())
}

#[tauri::command]
pub fn git_staged(dir: String) -> Result<Vec<String>, String> {
    Ok(git_status_snapshot(dir)?.staged)
}

#[tauri::command]
pub fn git_status_snapshot(dir: String) -> Result<GitStatusSnapshot, String> {
    let dir = require_repo_dir(&dir)?;
    let text = success_text(run_git(
        Some(&dir),
        &["status", "--porcelain=v1", "-z"],
    )?)?;
    Ok(parse_status_porcelain(&text))
}

#[tauri::command]
pub fn git_add(dir: String, path: String) -> Result<(), String> {
    let dir = require_repo_dir(&dir)?;
    require_rel_path(&path)?;
    success_text(run_git(Some(&dir), &["add", "--", &path])?)?;
    Ok(())
}

#[tauri::command]
pub fn git_commit(dir: String, message: String, name: String, email: String) -> Result<String, String> {
    let dir = require_repo_dir(&dir)?;
    if message.trim().is_empty() {
        return Err("Пустое сообщение коммита".into());
    }
    let name_cfg = format!("user.name={name}");
    let email_cfg = format!("user.email={email}");
    success_text(run_git(
        Some(&dir),
        &[
            "-c",
            &name_cfg,
            "-c",
            &email_cfg,
            "commit",
            "-m",
            &message,
        ],
    )?)?;
    let oid = success_text(run_git(Some(&dir), &["rev-parse", "HEAD"])?)?;
    Ok(oid.trim().to_string())
}

#[tauri::command]
pub fn git_branches(dir: String) -> Result<GitBranches, String> {
    let dir = require_repo_dir(&dir)?;
    let names = parse_branch_names(&success_text(run_git(
        Some(&dir),
        &["branch", "--format=%(refname:short)"],
    )?)?);
    let current = success_text(run_git(Some(&dir), &["rev-parse", "--abbrev-ref", "HEAD"])?)?;
    let default_branch = run_git(
        Some(&dir),
        &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    )
    .ok()
    .and_then(|output| success_text(output).ok())
    .and_then(|text| branch_from_origin_symbolic(&text));
    Ok(GitBranches {
        current: current.trim().to_string(),
        names,
        default_branch,
    })
}

#[tauri::command]
pub fn git_diff_numstat(
    dir: String,
    source: String,
    target: String,
    three_dot: bool,
) -> Result<GitCompare, String> {
    let dir = require_repo_dir(&dir)?;
    require_ref(&source)?;
    let head_oid = rev_parse(&dir, &source)?;
    if target.is_empty() {
        let text = success_text(run_git(
            Some(&dir),
            &["diff-tree", "--numstat", "--no-renames", "--root", "-r", &source],
        )?)?;
        return Ok(GitCompare {
            base_oid: String::new(),
            head_oid,
            files: parse_numstat(&text),
        });
    }
    require_ref(&target)?;
    let base_oid = if three_dot {
        success_text(run_git(Some(&dir), &["merge-base", &target, &source])?)?
            .trim()
            .to_string()
    } else {
        rev_parse(&dir, &target)?
    };
    let text = if three_dot {
        let spec = format!("{target}...{source}");
        success_text(run_git(
            Some(&dir),
            &["diff", "--numstat", "--no-renames", &spec],
        )?)?
    } else {
        success_text(run_git(
            Some(&dir),
            &["diff", "--numstat", "--no-renames", &target, &source],
        )?)?
    };
    Ok(GitCompare {
        base_oid,
        head_oid,
        files: parse_numstat(&text),
    })
}

/// `staged`: index against HEAD. Otherwise worktree against the index, plus untracked files.
#[tauri::command]
pub fn git_diff_worktree(dir: String, staged: bool) -> Result<GitCompare, String> {
    let dir = require_repo_dir(&dir)?;
    let head_oid = success_text(run_git(Some(&dir), &["rev-parse", "HEAD"])?)?
        .trim()
        .to_string();
    if staged {
        let text = success_text(run_git(
            Some(&dir),
            &["diff", "--cached", "--numstat", "--no-renames"],
        )?)?;
        return Ok(GitCompare {
            base_oid: head_oid,
            head_oid: ":index".into(),
            files: parse_numstat(&text),
        });
    }
    let text = success_text(run_git(
        Some(&dir),
        &["diff", "--numstat", "--no-renames"],
    )?)?;
    let mut files = parse_numstat(&text);
    let untracked = success_text(run_git(
        Some(&dir),
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?)?;
    for path in untracked.split('\0').filter(|item| !item.is_empty()) {
        require_rel_path(path)?;
        if files.iter().any(|file| file.path == path) {
            continue;
        }
        files.push(untracked_numstat(&dir, path));
    }
    Ok(GitCompare {
        base_oid: ":index".into(),
        head_oid: ":worktree".into(),
        files,
    })
}

/// Stage 0 blob. Missing path is an empty string (deleted or never added).
#[tauri::command]
pub fn git_show_index(dir: String, path: String) -> Result<String, String> {
    let dir = require_repo_dir(&dir)?;
    require_rel_path(&path)?;
    let spec = format!(":{path}");
    let output = run_git(Some(&dir), &["show", &spec])?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    if output.status.code() == Some(128) {
        return Ok(String::new());
    }
    success_text(output)
}

const LOG_FORMAT: &str = "%H%x1f%an%x1f%at%x1f%P%x1f%s";

fn is_hex_prefix(query: &str) -> bool {
    let q = query.trim();
    (4..=40).contains(&q.len()) && q.bytes().all(|b| b.is_ascii_hexdigit())
}

fn log_rows(dir: &Path, n: &str, extra: &[&str]) -> Result<Vec<GitLogRow>, String> {
    let mut args = vec![
        "log".to_string(),
        "--all".to_string(),
        "-n".to_string(),
        n.to_string(),
        format!("--format={LOG_FORMAT}"),
    ];
    for arg in extra {
        args.push((*arg).to_string());
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let text = success_text(run_git(Some(dir), &refs)?)?;
    Ok(parse_git_log(&text))
}

fn log_one_commit(dir: &Path, oid: &str) -> Result<Vec<GitLogRow>, String> {
    let format = format!("--format={LOG_FORMAT}");
    let text = success_text(run_git(Some(dir), &["log", "-n", "1", &format, oid])?)?;
    Ok(parse_git_log(&text))
}

fn push_unique(rows: &mut Vec<GitLogRow>, extra: impl IntoIterator<Item = GitLogRow>) {
    for row in extra {
        if rows.iter().any(|have| have.oid.eq_ignore_ascii_case(&row.oid)) {
            continue;
        }
        rows.push(row);
    }
}

#[tauri::command]
pub fn git_log_grep(dir: String, query: String, depth: u32) -> Result<Vec<GitLogRow>, String> {
    let dir = require_repo_dir(&dir)?;
    if query.contains('\0') || query.contains('\n') || query.contains('\r') {
        return Err("Некорректный запрос".into());
    }
    let n = depth.clamp(1, 2000).to_string();
    let trimmed = query.trim();
    let mut extra: Vec<&str> = Vec::new();
    let grep;
    if !trimmed.is_empty() {
        extra.push("-i");
        extra.push("--fixed-strings");
        grep = format!("--grep={query}");
        extra.push(&grep);
    }
    let mut rows = log_rows(&dir, &n, &extra)?;
    if !is_hex_prefix(trimmed) {
        return Ok(rows);
    }
    match rev_parse(&dir, trimmed) {
        Ok(oid) => {
            if let Ok(found) = log_one_commit(&dir, &oid) {
                let mut merged = Vec::new();
                push_unique(&mut merged, found);
                push_unique(&mut merged, rows);
                rows = merged;
            }
        }
        Err(_) => {
            let needle = trimmed.to_ascii_lowercase();
            let window = log_rows(&dir, &n, &[])?;
            let matched = window
                .into_iter()
                .filter(|row| row.oid.to_ascii_lowercase().starts_with(&needle));
            push_unique(&mut rows, matched);
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::{
        branch_from_origin_symbolic, count_new_file, is_hex_prefix, parse_branch_names, parse_conflict_paths,
        parse_git_log, parse_numstat,
        parse_staged_porcelain, parse_status_porcelain, require_line,
    };

    #[test]
    fn parses_log_rows_and_first_parent() {
        let raw = "\
aaa\u{1f}Ann\u{1f}1710000000\u{1f}bbb ccc\u{1f}first
ddd\u{1f}Bob\u{1f}1710001111\u{1f}\u{1f}root
";
        let rows = parse_git_log(raw);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].oid, "aaa");
        assert_eq!(rows[0].author, "Ann");
        assert_eq!(rows[0].timestamp, 1_710_000_000);
        assert_eq!(rows[0].parent.as_deref(), Some("bbb"));
        assert_eq!(rows[0].message, "first");
        assert_eq!(rows[1].parent, None);
        assert_eq!(rows[1].message, "root");
    }

    #[test]
    fn hex_prefix_is_a_commit_hash_query() {
        assert!(is_hex_prefix("13f11af"));
        assert!(is_hex_prefix("ABCDEF"));
        assert!(is_hex_prefix(&"a".repeat(40)));
        assert!(is_hex_prefix("13f11af "));
        assert!(!is_hex_prefix("abc"));
        assert!(!is_hex_prefix("кнопка"));
        assert!(!is_hex_prefix("13f11afg"));
    }

    #[test]
    fn staged_paths_ignore_unstaged_and_untracked() {
        let raw = "M  src/a.ts\0 M src/b.ts\0?? src/c.ts\0MM src/d.ts\0D  gone.ts\0R  old.ts\0new.ts\0";
        assert_eq!(
            parse_staged_porcelain(raw),
            vec![
                "src/a.ts".to_string(),
                "src/d.ts".to_string(),
                "gone.ts".to_string(),
                "new.ts".to_string(),
            ]
        );
    }

    #[test]
    fn status_porcelain_kinds_for_tabs() {
        let raw = "M  src/a.ts\0 M src/b.ts\0?? src/c.ts\0MM src/d.ts\0D  gone.ts\0 D work.ts\0AM new.ts\0MD both.ts\0UU conflict.ts\0R  old.ts\0renamed.ts\0RM from.ts\0to.ts\0C  kept.ts\0copy.ts\0RD src.ts\0dropped.ts\0D  cached.ts\0?? cached.ts\0!! skip.ts\0";
        let snap = parse_status_porcelain(raw);
        let kind = |path: &str| {
            snap.paths
                .iter()
                .find(|row| row.path == path)
                .map(|row| row.kind.as_str())
        };
        assert_eq!(kind("src/a.ts"), Some("modified"));
        assert_eq!(kind("src/b.ts"), Some("modified"));
        assert_eq!(kind("src/c.ts"), Some("added"));
        assert_eq!(kind("src/d.ts"), Some("modified"));
        assert_eq!(kind("gone.ts"), Some("deleted"));
        assert_eq!(kind("work.ts"), Some("deleted"));
        assert_eq!(kind("new.ts"), Some("added"));
        assert_eq!(kind("both.ts"), Some("deleted"));
        assert_eq!(kind("conflict.ts"), Some("modified"));
        assert_eq!(kind("old.ts"), Some("deleted"));
        assert_eq!(kind("renamed.ts"), Some("added"));
        assert_eq!(kind("from.ts"), Some("deleted"));
        assert_eq!(kind("to.ts"), Some("added"));
        assert_eq!(kind("kept.ts"), None);
        assert_eq!(kind("copy.ts"), Some("added"));
        assert_eq!(kind("src.ts"), Some("deleted"));
        assert_eq!(kind("dropped.ts"), Some("deleted"));
        assert_eq!(kind("cached.ts"), Some("deleted"));
        assert_eq!(kind("skip.ts"), None);
        assert!(snap.staged.iter().any(|path| path == "copy.ts"));
        assert!(!snap.staged.iter().any(|path| path == "src/b.ts"));
        assert!(!snap.staged.iter().any(|path| path == "src/c.ts"));
    }

    #[test]
    fn parses_numstat_and_binary_marker() {
        let raw = "12\t3\tsrc/a.ts\n-\t-\tpic.png\n0\t4\tgone.ts\n";
        assert_eq!(
            parse_numstat(raw),
            vec![
                super::GitNumstat {
                    path: "src/a.ts".into(),
                    added: 12,
                    deleted: 3,
                    binary: false,
                },
                super::GitNumstat {
                    path: "pic.png".into(),
                    added: 0,
                    deleted: 0,
                    binary: true,
                },
                super::GitNumstat {
                    path: "gone.ts".into(),
                    added: 0,
                    deleted: 4,
                    binary: false,
                },
            ]
        );
    }

    #[test]
    fn merges_repeated_numstat_path_from_an_unmerged_file() {
        let raw = "0\t0\tsrc/Greeter.php\n4\t5\tsrc/Greeter.php\n1\t0\tother.ts\n";
        assert_eq!(
            parse_numstat(raw),
            vec![
                super::GitNumstat {
                    path: "src/Greeter.php".into(),
                    added: 4,
                    deleted: 5,
                    binary: false,
                },
                super::GitNumstat {
                    path: "other.ts".into(),
                    added: 1,
                    deleted: 0,
                    binary: false,
                },
            ]
        );
        assert_eq!(
            parse_numstat("2\t1\ta.bin\n-\t-\ta.bin\n"),
            vec![super::GitNumstat {
                path: "a.bin".into(),
                added: 0,
                deleted: 0,
                binary: true,
            }]
        );
    }

    #[test]
    fn counts_lines_of_a_new_file_and_marks_nul_binary() {
        assert_eq!(count_new_file(b""), (0, false));
        assert_eq!(count_new_file(b"a\nb\n"), (2, false));
        assert_eq!(count_new_file(b"a\nb"), (2, false));
        assert_eq!(count_new_file(b"a\0b"), (0, true));
    }

    #[test]
    fn rejects_zero_line() {
        assert!(require_line(0).is_err());
        assert!(require_line(1).is_ok());
    }

    #[test]
    fn parses_branch_names() {
        assert_eq!(
            parse_branch_names("main\n feature/a \n\n"),
            vec!["main".to_string(), "feature/a".to_string()]
        );
    }

    #[test]
    fn parses_origin_head_symbolic() {
        assert_eq!(
            branch_from_origin_symbolic("origin/main\n"),
            Some("main".into())
        );
        assert_eq!(
            branch_from_origin_symbolic("origin/release/1.0"),
            Some("release/1.0".into())
        );
        assert_eq!(branch_from_origin_symbolic("main"), None);
        assert_eq!(branch_from_origin_symbolic("origin/"), None);
        assert_eq!(branch_from_origin_symbolic("origin/../main"), None);
    }

    #[test]
    fn parses_conflict_grep_paths() {
        let raw = b"./src/App.php\0composer.lock\0dir\\file.ts\0\0";
        assert_eq!(
            parse_conflict_paths(raw),
            vec![
                "src/App.php".to_string(),
                "composer.lock".to_string(),
                "dir/file.ts".to_string()
            ]
        );
        assert!(parse_conflict_paths(b"").is_empty());
    }
}

use std::fs;
use std::path::{Component, Path, PathBuf};

const MAX_FILES: usize = 200;
const MAX_DEPTH: usize = 5;
const MAX_BYTES: u64 = 64 * 1024;
const SKIP_DIRS: &[&str] = &["node_modules", ".git", "dist", "build", "target", "vendor"];

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanFile {
    pub root: String,
    pub relative: String,
    pub text: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanReport {
    pub files: Vec<SkillScanFile>,
    pub issues: Vec<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn resolve_home_root(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().trim_end_matches(['/', '\\']);
    if trimmed.contains("..") {
        return Err("Путь не должен содержать ..".into());
    }
    let home = home_dir().ok_or("Домашний каталог недоступен")?;
    let relative = if trimmed == "~" {
        ""
    } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        rest
    } else {
        return Err("Персональный путь должен начинаться с ~".into());
    };
    let joined = if relative.is_empty() {
        home.clone()
    } else {
        home.join(relative)
    };
    if joined.components().any(|component| component == Component::ParentDir) {
        return Err("Путь не должен содержать ..".into());
    }
    let home_canon = home.canonicalize().map_err(|err| err.to_string())?;
    if !joined.exists() {
        return Err(format!("Папка не найдена: {trimmed}"));
    }
    let canon = joined.canonicalize().map_err(|err| err.to_string())?;
    if !canon.starts_with(&home_canon) {
        return Err("Путь выходит из домашнего каталога".into());
    }
    Ok(canon)
}

fn path_within(root: &Path, candidate: &Path) -> bool {
    match (root.canonicalize(), candidate.canonicalize()) {
        (Ok(root), Ok(candidate)) => candidate.starts_with(root),
        _ => false,
    }
}

fn walk(root: &Path, dir: &Path, depth: usize, files: &mut Vec<SkillScanFile>, root_label: &str) {
    if depth > MAX_DEPTH || files.len() >= MAX_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if files.len() >= MAX_FILES {
            return;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name == "." || name == ".." || name.contains("..") {
            continue;
        }
        let path = entry.path();
        if !path_within(root, &path) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if SKIP_DIRS.contains(&name.as_ref()) {
                continue;
            }
            walk(root, &path, depth + 1, files, root_label);
            continue;
        }
        if name != "SKILL.md" {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_BYTES {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let relative = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        files.push(SkillScanFile {
            root: root_label.to_string(),
            relative,
            text,
        });
    }
}

pub fn scan_skill_roots(roots: &[String]) -> SkillScanReport {
    let mut files = Vec::new();
    let mut issues = Vec::new();
    for root in roots {
        match resolve_home_root(root) {
            Ok(path) => walk(&path, &path, 0, &mut files, root.trim()),
            Err(message) => issues.push(format!("{root}: {message}")),
        }
    }
    SkillScanReport { files, issues }
}

#[tauri::command]
pub fn skill_scan(roots: Vec<String>) -> SkillScanReport {
    scan_skill_roots(&roots)
}

#[cfg(test)]
mod tests {
    use super::resolve_home_root;

    #[test]
    fn rejects_paths_that_leave_home() {
        assert!(resolve_home_root("~/../.ssh").is_err());
        assert!(resolve_home_root("/etc/skills").is_err());
    }

    #[test]
    fn accepts_a_home_relative_path_shape() {
        let resolved = resolve_home_root("~");
        assert!(resolved.is_ok());
    }
}

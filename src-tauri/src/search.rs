//! Live project search for a local folder. Uses the ripgrep libraries
//! (`ignore`, `grep-searcher`, `grep-regex`): no system `rg` binary.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, SearcherBuilder, sinks::UTF8};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::WalkBuilder;
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use tauri_plugin_fs::FsExt;

/// Same directory names the web index skips before project rules are applied.
const ALWAYS_SKIP: &[&str] = &[".git", ".svn", ".hg"];
const NOISE: &[&str] = &["var", "cache", "tmp", "temp", "log", "logs"];
const DEP_DIRS: &[&str] = &[
    "node_modules",
    "vendor",
    "bower_components",
    "jspm_packages",
    ".venv",
    "venv",
    "__pycache__",
    ".tox",
    ".mypy_cache",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "target",
    "coverage",
    "Pods",
    ".bundle",
    ".cache",
];

#[derive(Serialize, Clone)]
pub(crate) struct SnippetLine {
    line: u32,
    text: String,
}

#[derive(Serialize, Clone)]
pub(crate) struct SearchHit {
    kind: &'static str,
    path: String,
    score: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    snippet: Option<Vec<SnippetLine>>,
}

#[tauri::command]
pub async fn project_search(
    app: tauri::AppHandle,
    root: String,
    query: String,
    scope: Option<String>,
    limit: usize,
    strict: bool,
    regex: bool,
    rules: String,
) -> Result<Vec<SearchHit>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_absolute() || !root_path.is_dir() || !app.fs_scope().is_allowed(&root_path) {
        return Err("Поиск доступен только для локальной папки проекта".into());
    }
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(vec![]);
    }
    let limit = limit.clamp(1, 200);
    tauri::async_runtime::spawn_blocking(move || {
        search_dir(
            &root_path,
            &query,
            scope.as_deref(),
            limit,
            strict,
            regex,
            &rules,
        )
    })
    .await
    .map_err(|err| err.to_string())?
}

fn search_dir(
    root: &Path,
    query: &str,
    scope: Option<&str>,
    limit: usize,
    strict: bool,
    regex: bool,
    rules: &str,
) -> Result<Vec<SearchHit>, String> {
    let start = scope_dir(root, scope)?;
    let ruleset = load_rules(root, rules)?;
    let nested: Mutex<HashMap<PathBuf, Gitignore>> = Mutex::new(HashMap::new());
    let root_for_filter = root.to_path_buf();
    let mut walk = WalkBuilder::new(&start);
    walk.standard_filters(false)
        .hidden(false)
        .parents(false)
        .follow_links(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .filter_entry(move |entry| {
            let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
            let Some(rel) = rel_path(&root_for_filter, entry.path()) else {
                return true;
            };
            if hard_skip(&rel) {
                return false;
            }
            let matched = ruleset.matcher.matched(&rel, is_dir);
            if matched.is_whitelist() {
                return true;
            }
            if matched.is_ignore() {
                return is_dir && prefix_reaches(&ruleset.prefixes, &rel);
            }
            !nested_denies(&root_for_filter, &rel, is_dir, &nested)
        });

    // A path with an extension names one file. Substring and content hits
    // would only add neighbours that share the prefix.
    let explicit = if regex { None } else { explicit_file_path(query) };
    let pattern = content_pattern(query, strict, regex);
    let matcher = if pattern.is_empty() {
        None
    } else {
        match RegexMatcherBuilder::new()
            .case_insensitive(true)
            .build(&pattern)
        {
            Ok(matcher) => Some(matcher),
            Err(_) if regex => return Ok(vec![]),
            Err(err) => return Err(err.to_string()),
        }
    };
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(b'\x00'))
        .line_number(true)
        .build();

    let file_cap = limit.min(12);
    let mut files = Vec::new();
    let mut contents = Vec::new();

    for entry in walk.build() {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        let Some(rel) = rel_path(root, entry.path()) else {
            continue;
        };
        if files.len() >= file_cap && contents.len() >= limit.saturating_sub(file_cap) {
            break;
        }
        if let Some(explicit) = explicit.as_deref() {
            if files.len() < limit && path_matches_explicit(&rel, explicit) {
                files.push(SearchHit {
                    kind: "file",
                    path: rel,
                    score: 1.0,
                    line: None,
                    preview: None,
                    snippet: None,
                });
            }
            continue;
        }
        if !regex && files.len() < file_cap && path_matches(&rel, query, strict) {
            files.push(SearchHit {
                kind: "file",
                path: rel.clone(),
                score: 1.0,
                line: None,
                preview: None,
                snippet: None,
            });
        }
        let budget = limit.saturating_sub(files.len().min(file_cap));
        if contents.len() >= budget {
            continue;
        }
        let Some(matcher) = matcher.as_ref() else {
            continue;
        };
        let mut matched: Option<(u64, String)> = None;
        let sink = UTF8(|lnum, line| {
            if matched.is_none() {
                matched = Some((lnum, line.trim_end_matches(['\r', '\n']).to_string()));
            }
            Ok(false)
        });
        if searcher.search_path(matcher, entry.path(), sink).is_err() {
            continue;
        }
        let Some((lnum, line)) = matched else { continue };
        if lnum > u32::MAX as u64 {
            continue;
        }
        let (preview, snippet) = snippet_at(entry.path(), lnum as u32, &line, query, regex);
        contents.push(SearchHit {
            kind: "content",
            path: rel,
            score: 1.0,
            line: Some(lnum as u32),
            preview: Some(preview),
            snippet: Some(snippet),
        });
    }

    contents.truncate(limit.saturating_sub(files.len()));
    files.append(&mut contents);
    files.truncate(limit);
    Ok(files)
}

fn scope_dir(root: &Path, scope: Option<&str>) -> Result<PathBuf, String> {
    let Some(raw) = scope.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(root.to_path_buf());
    };
    let mut scope = raw;
    while let Some(rest) = scope.strip_prefix("./") {
        scope = rest;
    }
    scope = scope.trim_end_matches(['/', '\\']);
    if scope.is_empty() || scope == "." {
        return Ok(root.to_path_buf());
    }
    if scope.starts_with('/') || scope.starts_with('\\') || scope.split(['/', '\\']).any(|part| part == "..") {
        return Err("Некорректная папка поиска".into());
    }
    let start = root.join(scope);
    if start.is_dir() {
        return Ok(start);
    }
    if start.is_file() {
        return Ok(parent_or_root(root, &start));
    }
    if looks_like_file_name(start.file_name().and_then(|name| name.to_str()).unwrap_or("")) {
        if let Some(parent) = start.parent() {
            if parent.starts_with(root) && parent.is_dir() {
                return Ok(parent.to_path_buf());
            }
        }
    }
    Err("Папка поиска не найдена".into())
}

fn looks_like_file_name(name: &str) -> bool {
    if name.starts_with('.') {
        return false;
    }
    matches!(name.rfind('.'), Some(index) if index > 0)
}

fn parent_or_root(root: &Path, start: &Path) -> PathBuf {
    match start.parent() {
        Some(parent) if parent.starts_with(root) => parent.to_path_buf(),
        _ => root.to_path_buf(),
    }
}

struct Ruleset {
    matcher: Gitignore,
    prefixes: Vec<String>,
}

fn hard_skip(rel: &str) -> bool {
    rel.split('/').any(|seg| ALWAYS_SKIP.contains(&seg) || NOISE.contains(&seg))
}

fn load_rules(root: &Path, rules: &str) -> Result<Ruleset, String> {
    let mut builder = GitignoreBuilder::new(root);
    for name in DEP_DIRS {
        builder.add_line(None, &format!("{name}/")).map_err(|err| err.to_string())?;
    }
    if let Ok(text) = std::fs::read_to_string(root.join(".gitignore")) {
        for line in text.lines() {
            let _ = builder.add_line(None, line);
        }
    }
    let mut prefixes = Vec::new();
    for raw in rules.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('!') {
            prefixes.extend(whitelist_parents(line));
        }
        let _ = builder.add_line(None, line);
    }
    Ok(Ruleset {
        matcher: builder.build().map_err(|err| err.to_string())?,
        prefixes,
    })
}

fn prefix_reaches(prefixes: &[String], rel: &str) -> bool {
    prefixes.iter().any(|prefix| {
        prefix == rel || prefix.starts_with(&format!("{rel}/")) || rel.starts_with(&format!("{prefix}/"))
    })
}

/// A `.gitignore` inside a folder applies only under that folder, and only when
/// the project rules did not already decide the path.
fn nested_denies(root: &Path, rel: &str, is_dir: bool, cache: &Mutex<HashMap<PathBuf, Gitignore>>) -> bool {
    let parts: Vec<&str> = rel.split('/').filter(|seg| !seg.is_empty()).collect();
    if parts.len() <= 1 {
        return false;
    }
    let parents = if is_dir { parts.len() } else { parts.len() - 1 };
    let mut dir = root.to_path_buf();
    for i in 0..parents {
        dir.push(parts[i]);
        let gi = nested_gitignore(&dir, cache);
        let rest = parts[i + 1..].join("/");
        if rest.is_empty() {
            continue;
        }
        let rest_is_dir = is_dir && i + 1 == parents;
        if gi.matched(&rest, rest_is_dir).is_ignore() {
            return true;
        }
    }
    false
}

fn nested_gitignore(dir: &Path, cache: &Mutex<HashMap<PathBuf, Gitignore>>) -> Gitignore {
    let mut cache = match cache.lock() {
        Ok(cache) => cache,
        Err(_) => return Gitignore::empty(),
    };
    if let Some(found) = cache.get(dir) {
        return found.clone();
    }
    let path = dir.join(".gitignore");
    let gi = if path.is_file() {
        let mut builder = GitignoreBuilder::new(dir);
        if let Ok(text) = std::fs::read_to_string(&path) {
            for line in text.lines() {
                let _ = builder.add_line(None, line);
            }
        }
        builder.build().unwrap_or_else(|_| Gitignore::empty())
    } else {
        Gitignore::empty()
    };
    cache.insert(dir.to_path_buf(), gi.clone());
    gi
}

fn whitelist_parents(line: &str) -> Vec<String> {
    let Some(body) = line.strip_prefix('!') else {
        return Vec::new();
    };
    let body = body.trim_start_matches('/');
    let body = body.strip_suffix('/').unwrap_or(body);
    let cut = body.find(['*', '?', '[']).unwrap_or(body.len());
    let head = body[..cut].trim_end_matches('/');
    let mut prefixes = Vec::new();
    let mut acc = String::new();
    for seg in head.split('/').filter(|seg| !seg.is_empty()) {
        if !acc.is_empty() {
            acc.push('/');
        }
        acc.push_str(seg);
        prefixes.push(acc.clone());
    }
    prefixes
}

fn rel_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let text = rel.to_string_lossy().replace('\\', "/");
    if text.is_empty() { None } else { Some(text) }
}

fn explicit_file_path(query: &str) -> Option<String> {
    let mut q = query.trim().replace('\\', "/");
    if let Some(rest) = q.strip_prefix("./") {
        q = rest.to_string();
    }
    while q.starts_with('/') {
        q.remove(0);
    }
    while q.contains("//") {
        q = q.replace("//", "/");
    }
    if q.is_empty() || q.ends_with('/') || q.contains(char::is_whitespace) || !q.contains('/') {
        return None;
    }
    let name = q.rsplit('/').next().unwrap_or(&q);
    let dot = name.rfind('.')?;
    if dot == 0 {
        return None;
    }
    let ext = &name[dot + 1..];
    if ext.is_empty() || ext.len() > 10 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(q)
}

fn path_matches_explicit(rel: &str, explicit: &str) -> bool {
    let hay = rel.to_lowercase();
    let needle = explicit.to_lowercase();
    hay == needle || hay.ends_with(&format!("/{needle}"))
}

fn path_matches(rel: &str, query: &str, strict: bool) -> bool {
    if strict {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        return word_match(name, query);
    }
    contains_ci(rel, query)
}

fn contains_ci(hay: &str, needle: &str) -> bool {
    hay.to_lowercase().contains(&needle.to_lowercase())
}

fn word_match(hay: &str, query: &str) -> bool {
    let start = if query.chars().next().is_some_and(is_word_char) {
        r"\b"
    } else {
        ""
    };
    let end = if query.chars().next_back().is_some_and(is_word_char) {
        r"\b"
    } else {
        ""
    };
    let Ok(re) = RegexBuilder::new(&format!("{start}{}{end}", regex::escape(query)))
        .case_insensitive(true)
        .build()
    else {
        return false;
    };
    re.is_match(hay)
}

fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

fn content_pattern(query: &str, strict: bool, regex: bool) -> String {
    if regex {
        return query.to_string();
    }
    if strict && word_edges(query) {
        let start = if query.chars().next().is_some_and(is_word_char) {
            r"\b"
        } else {
            ""
        };
        let end = if query.chars().next_back().is_some_and(is_word_char) {
            r"\b"
        } else {
            ""
        };
        return format!("{start}{}{end}", regex::escape(query));
    }
    regex::escape(query)
}

fn word_edges(query: &str) -> bool {
    query.chars().next().is_some_and(is_word_char) || query.chars().next_back().is_some_and(is_word_char)
}

fn snippet_at(path: &Path, line_no: u32, matched: &str, query: &str, regex: bool) -> (String, Vec<SnippetLine>) {
    let fallback = vec![SnippetLine {
        line: line_no,
        text: clip(matched),
    }];
    let preview = if regex {
        clip(matched.trim())
    } else {
        preview_around(matched, query)
    };
    let too_big = std::fs::metadata(path).map(|meta| meta.len() > 1_048_576).unwrap_or(true);
    if too_big {
        return (preview, fallback);
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return (preview, fallback);
    };
    let lines: Vec<&str> = text.split('\n').collect();
    let idx = (line_no as usize).saturating_sub(1);
    if idx >= lines.len() {
        return (preview, fallback);
    }
    let mut start = idx.saturating_sub(4);
    let mut end = start + 9;
    if end >= lines.len() {
        end = lines.len().saturating_sub(1);
        start = end.saturating_sub(9);
    }
    let snippet = (start..=end)
        .map(|i| SnippetLine {
            line: (i + 1) as u32,
            text: clip(lines[i]),
        })
        .collect();
    let preview = if regex { clip(lines[idx].trim()) } else { preview_around(lines[idx], query) };
    (preview, snippet)
}

fn preview_around(line: &str, query: &str) -> String {
    let trimmed = line.trim();
    let pad = line.len() - line.trim_start().len();
    let lower = line.to_lowercase();
    let needle = query.to_lowercase();
    let at = lower.find(&needle).unwrap_or(0);
    let local = at.saturating_sub(pad);
    let start = local.saturating_sub(20).min(trimmed.len());
    let start = floor_char(trimmed, start);
    let end = (local + 100).min(trimmed.len());
    let end = ceil_char(trimmed, end);
    clip(&trimmed[start..end])
}

fn floor_char(text: &str, mut index: usize) -> usize {
    if index > text.len() {
        index = text.len();
    }
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_char(text: &str, mut index: usize) -> usize {
    if index > text.len() {
        return text.len();
    }
    while index < text.len() && !text.is_char_boundary(index) {
        index += 1;
    }
    index
}

fn clip(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars().take(240) {
        out.push(ch);
    }
    out
}

const TEXT_LINE_CHARS: usize = 240;
const TEXT_MAX_FILE_BYTES: u64 = 1_048_576;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextSearchMatch {
    line: u32,
    column: u32,
    end_column: u32,
    text: String,
    match_start: u32,
    match_end: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextSearchFileGroup {
    path: String,
    matches: Vec<TextSearchMatch>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextSearchResponse {
    files: Vec<TextSearchFileGroup>,
    match_count: usize,
    file_count: usize,
    truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[tauri::command]
pub async fn project_text_search(
    app: tauri::AppHandle,
    root: String,
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    regex: bool,
    include: String,
    exclude: String,
    use_ignore_files: bool,
    rules: String,
    excluded_paths: Vec<String>,
    max_results: usize,
    max_files: usize,
) -> Result<TextSearchResponse, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_absolute() || !root_path.is_dir() || !app.fs_scope().is_allowed(&root_path) {
        return Err("Поиск доступен только для локальной папки проекта".into());
    }
    let max_results = max_results.clamp(1, 50_000);
    let max_files = max_files.clamp(1, 10_000);
    tauri::async_runtime::spawn_blocking(move || {
        search_text(
            &root_path,
            &query,
            case_sensitive,
            whole_word,
            regex,
            &include,
            &exclude,
            use_ignore_files,
            &rules,
            &excluded_paths,
            max_results,
            max_files,
        )
    })
    .await
    .map_err(|err| err.to_string())?
}

fn empty_text_response(error: Option<String>) -> TextSearchResponse {
    TextSearchResponse {
        files: Vec::new(),
        match_count: 0,
        file_count: 0,
        truncated: false,
        error,
    }
}

fn search_text(
    root: &Path,
    query: &str,
    case_sensitive: bool,
    whole_word: bool,
    regex_mode: bool,
    include: &str,
    exclude: &str,
    use_ignore_files: bool,
    rules: &str,
    excluded_paths: &[String],
    max_results: usize,
    max_files: usize,
) -> Result<TextSearchResponse, String> {
    if query.trim().is_empty() {
        return Ok(empty_text_response(None));
    }
    let pattern = text_pattern(query, whole_word, regex_mode);
    let line_re = match RegexBuilder::new(&pattern).case_insensitive(!case_sensitive).build() {
        Ok(re) => re,
        Err(err) => return Ok(empty_text_response(Some(err.to_string()))),
    };
    let matcher = match RegexMatcherBuilder::new()
        .case_insensitive(!case_sensitive)
        .build(&pattern)
    {
        Ok(matcher) => matcher,
        Err(err) => return Ok(empty_text_response(Some(err.to_string()))),
    };

    let path_filter = compile_glob_filter(include, exclude);
    let path_filter_walk = path_filter.clone();
    let ruleset = if use_ignore_files {
        Some(load_rules(root, rules)?)
    } else {
        None
    };
    let excluded: Vec<String> = if use_ignore_files {
        excluded_paths
            .iter()
            .map(|path| normalize_rel(path))
            .filter(|path| !path.is_empty())
            .collect()
    } else {
        Vec::new()
    };
    let nested: Mutex<HashMap<PathBuf, Gitignore>> = Mutex::new(HashMap::new());
    let root_for_filter = root.to_path_buf();
    let mut walk = WalkBuilder::new(root);
    walk.standard_filters(false)
        .hidden(false)
        .parents(false)
        .follow_links(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .filter_entry(move |entry| {
            let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
            let Some(rel) = rel_path(&root_for_filter, entry.path()) else {
                return true;
            };
            if let Some(ruleset) = ruleset.as_ref() {
                if hard_skip(&rel) || user_excluded(&rel, &excluded) {
                    return false;
                }
                let matched = ruleset.matcher.matched(&rel, is_dir);
                if matched.is_whitelist() {
                    // A project rule re-included this path. Still apply the include/exclude box below.
                } else if matched.is_ignore() {
                    if !(is_dir && prefix_reaches(&ruleset.prefixes, &rel)) {
                        return false;
                    }
                } else if nested_denies(&root_for_filter, &rel, is_dir, &nested) {
                    return false;
                }
            } else if vcs_skip(&rel) {
                return false;
            }
            !is_dir || path_filter_walk.allows_dir(&rel)
        });

    let mut files = Vec::new();
    let mut match_count = 0usize;
    let mut truncated = false;
    for entry in walk.build() {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        let Some(rel) = rel_path(root, entry.path()) else { continue };
        if !path_filter.allows_file(&rel) {
            continue;
        }
        if std::fs::metadata(entry.path()).map(|meta| meta.len() > TEXT_MAX_FILE_BYTES).unwrap_or(true) {
            continue;
        }
        if files.len() >= max_files {
            let (extra, _) = matches_in_file(entry.path(), &matcher, &line_re, 1);
            if !extra.is_empty() {
                truncated = true;
                break;
            }
            continue;
        }
        let room = max_results.saturating_sub(match_count);
        if room == 0 {
            truncated = true;
            break;
        }
        let (found, limited) = matches_in_file(entry.path(), &matcher, &line_re, room);
        if found.is_empty() {
            continue;
        }
        match_count += found.len();
        files.push(TextSearchFileGroup { path: rel, matches: found });
        if limited {
            truncated = true;
            break;
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(TextSearchResponse {
        file_count: files.len(),
        match_count,
        files,
        truncated,
        error: None,
    })
}

fn user_excluded(rel: &str, paths: &[String]) -> bool {
    paths.iter().any(|ex| rel == ex || rel.starts_with(&format!("{ex}/")))
}

fn vcs_skip(rel: &str) -> bool {
    rel.split('/').any(|seg| ALWAYS_SKIP.contains(&seg))
}

fn text_pattern(query: &str, whole_word: bool, regex_mode: bool) -> String {
    let mut source = if regex_mode {
        query.to_string()
    } else {
        regex::escape(query)
    };
    if whole_word {
        if query.chars().next().is_some_and(is_word_char) {
            source = format!(r"(?-u:\b){source}");
        }
        if query.chars().next_back().is_some_and(is_word_char) {
            source = format!(r"{source}(?-u:\b)");
        }
    }
    source
}

fn matches_in_file(
    path: &Path,
    matcher: &grep_regex::RegexMatcher,
    re: &Regex,
    room: usize,
) -> (Vec<TextSearchMatch>, bool) {
    if room == 0 {
        return (Vec::new(), true);
    }
    let mut matches = Vec::new();
    let mut limited = false;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(b'\x00'))
        .line_number(true)
        .build();
    let sink = UTF8(|lnum, line| {
        if lnum > u32::MAX as u64 {
            return Ok(false);
        }
        let raw = line.trim_end_matches(['\r', '\n']);
        if matches.len() >= room {
            if re.is_match(raw) {
                limited = true;
                return Ok(false);
            }
            return Ok(true);
        }
        for found in re.find_iter(raw) {
            if found.as_str().is_empty() {
                continue;
            }
            if matches.len() >= room {
                limited = true;
                return Ok(false);
            }
            let Some(hit) = clip_match(raw, lnum as u32, found.start(), found.end()) else {
                continue;
            };
            matches.push(hit);
        }
        Ok(true)
    });
    let _ = searcher.search_path(matcher, path, sink);
    (matches, limited)
}

fn clip_match(line: &str, line_no: u32, byte_start: usize, byte_end: usize) -> Option<TextSearchMatch> {
    if !line.is_char_boundary(byte_start) || !line.is_char_boundary(byte_end) || byte_end < byte_start {
        return None;
    }
    let column = utf16_len(&line[..byte_start]);
    let end_column = column + utf16_len(&line[byte_start..byte_end]);
    if column > u32::MAX as usize || end_column > u32::MAX as usize {
        return None;
    }
    let (text, match_start, match_end) = clip_span(line, byte_start, byte_end);
    Some(TextSearchMatch {
        line: line_no,
        column: column as u32,
        end_column: end_column as u32,
        text,
        match_start,
        match_end,
    })
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn clip_span(line: &str, byte_start: usize, byte_end: usize) -> (String, u32, u32) {
    let char_count = line.chars().count();
    let match_chars = line[byte_start..byte_end].chars().count();
    if char_count <= TEXT_LINE_CHARS {
        let match_start = utf16_len(&line[..byte_start]) as u32;
        let match_end = match_start + utf16_len(&line[byte_start..byte_end]) as u32;
        return (line.to_string(), match_start, match_end);
    }
    if match_chars >= TEXT_LINE_CHARS {
        let text: String = line[byte_start..].chars().take(TEXT_LINE_CHARS).collect();
        return (text.clone(), 0, utf16_len(&text) as u32);
    }
    let mut from = byte_start;
    let mut taken = 0usize;
    let left = (TEXT_LINE_CHARS - match_chars) / 2;
    while from > 0 && taken < left {
        from -= 1;
        while from > 0 && !line.is_char_boundary(from) {
            from -= 1;
        }
        taken += 1;
    }
    let mut to = byte_end;
    let right_budget = TEXT_LINE_CHARS - taken - match_chars;
    let mut right = 0usize;
    while to < line.len() && right < right_budget {
        let ch = line[to..].chars().next().unwrap_or('\0');
        if ch == '\0' && !line[to..].starts_with('\0') {
            break;
        }
        to += ch.len_utf8();
        right += 1;
    }
    let text = line[from..to].to_string();
    let match_start = utf16_len(&line[from..byte_start]) as u32;
    let match_end = match_start + utf16_len(&line[byte_start..byte_end]) as u32;
    (text, match_start, match_end)
}

#[derive(Clone)]
struct GlobPat {
    body: String,
    has_slash: bool,
    glob: bool,
    regexes: Vec<Regex>,
}

#[derive(Clone)]
struct GlobFilter {
    positives: Vec<GlobPat>,
    negations: Vec<GlobPat>,
    excludes: Vec<GlobPat>,
}

impl GlobFilter {
    fn allows_file(&self, path: &str) -> bool {
        let rel = normalize_rel(path);
        if rel.is_empty() {
            return false;
        }
        if self.excludes.iter().any(|pat| pat_matches(pat, &rel)) {
            return false;
        }
        if self.negations.iter().any(|pat| pat_matches(pat, &rel)) {
            return false;
        }
        if self.positives.is_empty() {
            return true;
        }
        self.positives.iter().any(|pat| pat_matches(pat, &rel))
    }

    fn allows_dir(&self, path: &str) -> bool {
        let rel = normalize_rel(path);
        if rel.is_empty() {
            return true;
        }
        if self.excludes.iter().any(|pat| dir_excluded(pat, &rel)) {
            return false;
        }
        if self.positives.iter().any(|pat| pat.glob) || self.positives.is_empty() {
            return true;
        }
        if self.positives.iter().any(|pat| !pat.has_slash) {
            return true;
        }
        self.positives
            .iter()
            .any(|pat| covers(&pat.body, &rel) || covers(&rel, &pat.body))
    }
}

fn compile_glob_filter(include: &str, exclude: &str) -> GlobFilter {
    let mut positives = Vec::new();
    let mut negations = Vec::new();
    for raw in split_glob_list(include) {
        let Some(pat) = compile_glob_pat(&raw, true) else { continue };
        if pat.body.is_empty() {
            continue;
        }
        if raw_is_negated(&raw) {
            negations.push(pat);
        } else {
            positives.push(pat);
        }
    }
    let excludes = split_glob_list(exclude)
        .into_iter()
        .filter_map(|raw| compile_glob_pat(&raw, false))
        .filter(|pat| !pat.body.is_empty())
        .collect();
    GlobFilter { positives, negations, excludes }
}

fn raw_is_negated(raw: &str) -> bool {
    raw.trim().starts_with('!')
}

fn compile_glob_pat(raw: &str, honor_negate: bool) -> Option<GlobPat> {
    let mut source = raw.trim().replace('\\', "/");
    if source.starts_with('!') {
        if !honor_negate && source.starts_with('!') {
            source = source[1..].trim().to_string();
        } else {
            source = source[1..].trim().to_string();
        }
    }
    let body = normalize_rel(&source);
    if body.is_empty() {
        return Some(GlobPat { body, has_slash: false, glob: false, regexes: Vec::new() });
    }
    let has_slash = body.contains('/');
    let glob = body.contains(['*', '?', '[', '{']);
    if !glob {
        return Some(GlobPat { body, has_slash, glob: false, regexes: Vec::new() });
    }
    let mut regexes = Vec::new();
    for alt in expand_braces(&body) {
        regexes.push(glob_regex(&alt).ok()?);
    }
    Some(GlobPat { body, has_slash, glob: true, regexes })
}

fn pat_matches(pat: &GlobPat, path: &str) -> bool {
    if pat.glob {
        return pat.regexes.iter().any(|re| re.is_match(path));
    }
    plain_matches(path, &pat.body)
}

fn dir_excluded(pat: &GlobPat, dir: &str) -> bool {
    if pat.glob || pat.body.is_empty() {
        return false;
    }
    if pat.has_slash {
        return covers(&pat.body, dir);
    }
    dir.split('/').any(|part| part == pat.body)
}

fn covers(prefix: &str, path: &str) -> bool {
    path == prefix || path.starts_with(&format!("{prefix}/"))
}

fn plain_matches(path: &str, pattern: &str) -> bool {
    if path == pattern || path.starts_with(&format!("{pattern}/")) {
        return true;
    }
    if pattern.contains('/') {
        return false;
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.last().copied() == Some(pattern) {
        return true;
    }
    parts.iter().take(parts.len().saturating_sub(1)).any(|part| *part == pattern)
}

fn normalize_rel(raw: &str) -> String {
    let mut source = raw.trim().replace('\\', "/");
    while let Some(rest) = source.strip_prefix("./") {
        source = rest.to_string();
    }
    while source.starts_with('/') {
        source.remove(0);
    }
    while source.ends_with('/') {
        source.pop();
    }
    if source == "." { String::new() } else { source }
}

fn split_glob_list(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut depth = 0i32;
    for ch in input.chars() {
        if ch == '{' {
            depth += 1;
            current.push(ch);
        } else if ch == '}' && depth > 0 {
            depth -= 1;
            current.push(ch);
        } else if ch == ',' && depth == 0 {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                parts.push(trimmed.to_string());
            }
            current.clear();
        } else {
            current.push(ch);
        }
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_string());
    }
    parts
}

fn expand_braces(pattern: &str) -> Vec<String> {
    let Some(start) = pattern.find('{') else {
        return vec![pattern.to_string()];
    };
    let bytes = pattern.as_bytes();
    let mut depth = 0i32;
    let mut end = None;
    let mut i = start;
    while i < bytes.len() {
        let ch = pattern[i..].chars().next().unwrap();
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                end = Some(i);
                break;
            }
        }
        i += ch.len_utf8();
    }
    let Some(end) = end else {
        return vec![pattern.to_string()];
    };
    let prefix = &pattern[..start];
    let suffix = &pattern[end + 1..];
    let alts = split_glob_list(&pattern[start + 1..end]);
    if alts.is_empty() {
        return vec![pattern.to_string()];
    }
    let mut out = Vec::new();
    for alt in alts {
        out.extend(expand_braces(&format!("{prefix}{alt}{suffix}")));
    }
    out
}

fn glob_regex(glob: &str) -> Result<Regex, regex::Error> {
    let source = glob_source(glob);
    let anchored = if glob.contains('/') {
        format!("^{source}$")
    } else {
        format!("(?:^|/){source}$")
    };
    RegexBuilder::new(&anchored).build()
}

fn glob_source(glob: &str) -> String {
    let bytes = glob.as_bytes();
    let mut i = 0;
    let mut out = String::new();
    while i < bytes.len() {
        if bytes[i] == b'*' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'*' {
                if i + 2 < bytes.len() && bytes[i + 2] == b'/' {
                    out.push_str("(?:.*/)?");
                    i += 3;
                    continue;
                }
                out.push_str(".*");
                i += 2;
                continue;
            }
            out.push_str("[^/]*");
            i += 1;
            continue;
        }
        if bytes[i] == b'?' {
            out.push_str("[^/]");
            i += 1;
            continue;
        }
        let ch = glob[i..].chars().next().unwrap();
        out.push_str(&regex::escape(&ch.to_string()));
        i += ch.len_utf8();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{compile_glob_filter, scope_dir, search_dir, search_text};

    const PHP_RULES: &str = "\
# PHP: vendor не ищем, кроме исходников .php.
# !vendor/**/ нужен, чтобы поиск зашёл в каталог, который уже закрыт .gitignore.
vendor/**
!vendor/**/
!vendor/**/*.php
# Тесты, документация и миграции внутри vendor снова скрыты.
vendor/**/tests/**
vendor/**/test/**
vendor/**/docs/**
vendor/**/migrations/**
";

    struct Tmp {
        path: std::path::PathBuf,
    }

    impl Tmp {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU64, Ordering};
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "icoder-search-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn php_rules_search_vendor_php_and_skip_the_rest() {
        let tmp = Tmp::new();
        let root = &tmp.path;
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("vendor/pkg/tests")).unwrap();
        std::fs::create_dir_all(root.join("vendor/pkg/cache")).unwrap();
        std::fs::write(root.join(".gitignore"), "vendor/\nsecret.txt\n").unwrap();
        std::fs::write(root.join("src/main.ts"), "export function needle() {}\n").unwrap();
        std::fs::write(root.join("vendor/pkg/Keep.php"), "<?php // needle\n").unwrap();
        std::fs::write(root.join("vendor/pkg/tests/Skip.php"), "<?php // needle\n").unwrap();
        std::fs::write(root.join("vendor/pkg/cache/Nope.php"), "<?php // needle\n").unwrap();
        std::fs::write(root.join("secret.txt"), "needle\n").unwrap();

        let hits = search_dir(root, "needle", None, 20, false, false, PHP_RULES).unwrap();
        let paths: Vec<&str> = hits.iter().map(|hit| hit.path.as_str()).collect();
        assert!(paths.contains(&"src/main.ts"), "{paths:?}");
        assert!(paths.contains(&"vendor/pkg/Keep.php"), "{paths:?}");
        assert!(!paths.iter().any(|path| path.contains("tests")), "{paths:?}");
        assert!(!paths.iter().any(|path| path.contains("cache")), "{paths:?}");
        assert!(!paths.contains(&"secret.txt"), "{paths:?}");

        let by_name = search_dir(root, "Keep.php", None, 20, false, false, PHP_RULES).unwrap();
        assert!(by_name.iter().any(|hit| hit.kind == "file" && hit.path == "vendor/pkg/Keep.php"));

        let scoped = search_dir(root, "needle", Some("src"), 20, false, false, PHP_RULES).unwrap();
        assert!(scoped.iter().all(|hit| hit.path.starts_with("src/")));
        assert!(!scoped.is_empty());
    }

    #[test]
    fn explicit_path_returns_only_that_file() {
        let tmp = Tmp::new();
        let root = &tmp.path;
        let doc = "vendor/nikic/php-parser/lib/PhpParser/Comment/Doc.php";
        std::fs::create_dir_all(root.join("vendor/nikic/php-parser/lib/PhpParser/Comment")).unwrap();
        std::fs::create_dir_all(root.join("vendor/nikic/php-parser/lib/PhpParser/Node")).unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join(doc), "<?php\n").unwrap();
        std::fs::write(root.join("vendor/nikic/php-parser/lib/PhpParser/Comment.php"), "<?php\n").unwrap();
        std::fs::write(root.join("vendor/nikic/php-parser/lib/PhpParser/Node/Arg.php"), "<?php\n").unwrap();
        std::fs::write(root.join("src/note.ts"), format!("see {doc}\n")).unwrap();

        let hits = search_dir(root, doc, None, 20, false, false, PHP_RULES).unwrap();
        let paths: Vec<&str> = hits.iter().map(|hit| hit.path.as_str()).collect();
        assert_eq!(paths, vec![doc]);
        assert!(hits.iter().all(|hit| hit.kind == "file"));

        let missing = search_dir(
            root,
            "vendor/nikic/php-parser/lib/PhpParser/Comment/Missing.php",
            None,
            20,
            false,
            false,
            PHP_RULES,
        )
        .unwrap();
        assert!(missing.is_empty());

        let by_name = search_dir(root, "Doc.php", None, 20, false, false, PHP_RULES).unwrap();
        assert!(by_name.iter().any(|hit| hit.kind == "file" && hit.path == doc));
    }

    #[test]
    fn skips_binary_content() {
        let tmp = Tmp::new();
        std::fs::write(tmp.path.join("notes.txt"), "needle in text\n").unwrap();
        std::fs::write(tmp.path.join("blob.bin"), b"needle\0binary\n").unwrap();
        let hits = search_dir(&tmp.path, "needle", None, 20, false, false, "").unwrap();
        assert!(hits.iter().any(|hit| hit.path == "notes.txt" && hit.kind == "content"));
        assert!(!hits.iter().any(|hit| hit.path == "blob.bin" && hit.kind == "content"));
    }

    #[test]
    fn content_snippet_is_ten_lines_around_the_match() {
        let tmp = Tmp::new();
        let mut body = String::new();
        for i in 1..=30 {
            if i == 15 {
                body.push_str("call needle()\n");
            } else {
                body.push_str(&format!("line {i}\n"));
            }
        }
        std::fs::write(tmp.path.join("main.ts"), body).unwrap();
        let hits = search_dir(&tmp.path, "needle", None, 10, false, false, "").unwrap();
        let hit = hits.iter().find(|hit| hit.kind == "content").unwrap();
        let snippet = hit.snippet.as_ref().unwrap();
        assert_eq!(snippet.len(), 10);
        assert_eq!(snippet[0].line, 11);
        assert_eq!(snippet[9].line, 20);
        assert!(snippet.iter().any(|row| row.line == 15 && row.text.contains("needle")));
    }

    #[test]
    fn comments_do_not_exclude_files() {
        let tmp = Tmp::new();
        std::fs::write(tmp.path.join("main.ts"), "export const value = 1;\n").unwrap();
        let hits = search_dir(
            &tmp.path,
            "value",
            None,
            10,
            false,
            false,
            "# main.ts\n# dist/**\n",
        )
        .unwrap();
        assert!(hits.iter().any(|hit| hit.path == "main.ts"));
    }

    #[test]
    fn scope_file_path_searches_its_directory() {
        let tmp = Tmp::new();
        let root = &tmp.path;
        std::fs::create_dir_all(root.join("path/src")).unwrap();
        std::fs::write(root.join("file.txt"), "needle\n").unwrap();
        std::fs::write(root.join("path/src/file.txt"), "needle\n").unwrap();
        std::fs::write(root.join("path/src/other.txt"), "needle\n").unwrap();
        std::fs::write(root.join("path/elsewhere.txt"), "needle\n").unwrap();

        assert_eq!(scope_dir(root, None).unwrap(), root.as_path());
        assert_eq!(scope_dir(root, Some(".")).unwrap(), root.as_path());
        assert_eq!(scope_dir(root, Some("./")).unwrap(), root.as_path());
        assert_eq!(scope_dir(root, Some("file.txt")).unwrap(), root.as_path());
        assert_eq!(
            scope_dir(root, Some("path/src/file.txt")).unwrap(),
            root.join("path/src")
        );
        assert_eq!(
            scope_dir(root, Some("path/src/missing.txt")).unwrap(),
            root.join("path/src")
        );

        let scoped = search_dir(root, "needle", Some("path/src/file.txt"), 20, false, false, "").unwrap();
        let paths: Vec<&str> = scoped.iter().map(|hit| hit.path.as_str()).collect();
        assert!(paths.iter().any(|path| path.starts_with("path/src/")), "{paths:?}");
        assert!(!paths.iter().any(|path| *path == "file.txt"), "{paths:?}");
        assert!(!paths.iter().any(|path| *path == "path/elsewhere.txt"), "{paths:?}");

        assert!(scope_dir(root, Some("missing-dir")).is_err());
    }

    #[test]
    fn glob_filter_matches_directories_braces_and_negation() {
        let src = compile_glob_filter("src", "");
        assert!(src.allows_file("src/a.ts"));
        assert!(src.allows_file("packages/src/index.ts"));
        assert!(!src.allows_file("source/a.ts"));
        assert!(src.allows_dir("packages"));
        assert!(!compile_glob_filter("client/src", "").allows_dir("other"));
        assert!(compile_glob_filter("client/src", "").allows_dir("client"));

        let both = compile_glob_filter("**/*.{ts,svelte}", "");
        assert!(both.allows_file("a.ts"));
        assert!(both.allows_file("x/b.svelte"));
        assert!(!both.allows_file("a.js"));

        let negated = compile_glob_filter("src, !src/secret.ts", "*.test.ts");
        assert!(negated.allows_file("src/a.ts"));
        assert!(!negated.allows_file("src/secret.ts"));
        assert!(!negated.allows_file("src/a.test.ts"));
        assert!(compile_glob_filter("./", "").allows_file("src/a.ts"));
        assert!(!compile_glob_filter("./, *.md", "").allows_file("src/a.ts"));
        assert!(compile_glob_filter("./, *.md", "").allows_file("src/a.md"));
    }

    #[test]
    fn text_search_case_word_regex_globs_and_utf16() {
        let tmp = Tmp::new();
        let root = &tmp.path;
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("dist")).unwrap();
        std::fs::create_dir_all(root.join("cache")).unwrap();
        std::fs::write(root.join(".gitignore"), "secret.txt\n").unwrap();
        std::fs::write(root.join("src/main.ts"), "const needle = 1;\nconst Needle = 2;\nneedless\n").unwrap();
        std::fs::write(root.join("src/note.md"), "needle\n").unwrap();
        std::fs::write(root.join("dist/skip.ts"), "needle\n").unwrap();
        std::fs::write(root.join("secret.txt"), "needle\n").unwrap();
        std::fs::write(root.join("cache/notes.txt"), "needle\n").unwrap();
        std::fs::write(root.join("src/utf.ts"), "привет needle\na👍b needle\n").unwrap();

        let loose = search_text(root, "needle", false, false, false, "", "", false, "", &[], 100, 50).unwrap();
        assert!(loose.error.is_none());
        let main = loose.files.iter().find(|file| file.path == "src/main.ts").unwrap();
        assert_eq!(main.matches.len(), 3);
        assert!(loose.files.iter().any(|file| file.path == "secret.txt"));
        assert!(loose.files.iter().any(|file| file.path == "cache/notes.txt"));

        let sensitive = search_text(root, "needle", true, false, false, "", "", false, "", &[], 100, 50).unwrap();
        let main = sensitive.files.iter().find(|file| file.path == "src/main.ts").unwrap();
        assert_eq!(main.matches.len(), 2);
        assert!(main.matches.iter().all(|hit| hit.column == "const ".len() as u32 || hit.text.contains("needless")));

        let word = search_text(root, "needle", false, true, false, "", "", false, "", &[], 100, 50).unwrap();
        let main = word.files.iter().find(|file| file.path == "src/main.ts").unwrap();
        assert_eq!(main.matches.len(), 2);
        assert!(main.matches.iter().all(|hit| {
            let text = &hit.text[hit.match_start as usize..hit.match_end as usize];
            text.eq_ignore_ascii_case("needle")
        }));

        let scoped = search_text(root, "nee+dle", false, false, true, "*.ts", "dist", false, "", &[], 100, 50).unwrap();
        assert!(scoped.files.iter().any(|file| file.path == "src/main.ts"));
        assert!(scoped.files.iter().all(|file| file.path.ends_with(".ts")));
        assert!(scoped.files.iter().all(|file| !file.path.starts_with("dist/")));

        let bad = search_text(root, "(", false, false, true, "", "", false, "", &[], 20, 10).unwrap();
        assert!(bad.error.is_some());
        assert!(bad.files.is_empty());

        let utf = search_text(root, "needle", true, false, false, "src/utf.ts", "", false, "", &[], 20, 10).unwrap();
        let file = utf.files.iter().find(|file| file.path == "src/utf.ts").unwrap();
        assert_eq!(file.matches[0].column, 7);
        assert_eq!(file.matches[1].column, 5);

        let ignored = search_text(root, "needle", false, false, false, "", "", true, "", &[], 100, 50).unwrap();
        assert!(ignored.files.iter().all(|file| file.path != "secret.txt"));
        assert!(ignored.files.iter().all(|file| !file.path.starts_with("cache/")));
        assert!(ignored.files.iter().any(|file| file.path == "src/main.ts"));

        let excluded = search_text(
            root,
            "needle",
            false,
            false,
            false,
            "",
            "",
            true,
            "",
            &["src".to_string()],
            100,
            50,
        )
        .unwrap();
        assert!(excluded.files.iter().all(|file| !file.path.starts_with("src/")));
    }
}

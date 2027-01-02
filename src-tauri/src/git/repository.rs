//! Inspect a deliberately small, non-executable subset of ordinary Git worktrees.
//! Never run Git in an untrusted working directory to discover its configuration.
use crate::{library::sync::scope::Root, storage};
use serde::Serialize;
use std::{collections::BTreeMap, fs, io::Read, path::Path};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize, Debug)]
pub struct Repository {
    pub remotes: BTreeMap<String, String>,
    pub branch: String,
    pub format: String,
    pub fingerprint: String,
    pub unborn: bool,
    #[serde(skip)]
    pub tip: Option<String>,
    #[serde(skip)]
    pub born_fingerprint: String,
    pub author: Option<String>,
}

pub fn branch_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 240
        && !s.starts_with('-')
        && s != "HEAD"
        && s != "@"
        && !s.starts_with("refs/")
        && !s.contains("..")
        && !s.ends_with('.')
        && s.split('/').all(|p| {
            crate::names::segment(p).is_ok() && !p.starts_with('.') && !p.ends_with(".lock")
        })
        && s.chars()
            .all(|c| c.is_alphanumeric() || "_-./+".contains(c))
}

pub fn url(value: &str) -> Result<String> {
    let raw = value.strip_prefix("https://").ok_or("address")?;
    let (host, path) = raw.split_once('/').ok_or("address")?;
    let path = path.strip_suffix('/').unwrap_or(path);
    if host.is_empty()
        || host.ends_with(':')
        || !path.is_ascii()
        || value.len() > 650
        || host.contains(['@', '%', '\\', '?', '#'])
        || value.chars().any(|c| c.is_whitespace() || c.is_control())
        || path.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || !part
                    .chars()
                    .all(|c| c.is_alphanumeric() || "._~-+".contains(c))
        })
    {
        return Err("address");
    }
    let parsed = reqwest::Url::parse(value).map_err(|_| "address")?;
    if !parsed.username().is_empty() || parsed.password().is_some() || !parsed.has_host() {
        return Err("address");
    }
    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}

#[derive(Default)]
struct Remote {
    fetch: Option<String>,
    push: Option<String>,
}

type LocalConfig = (BTreeMap<String, String>, String, Option<String>);
fn config(text: &str) -> Result<LocalConfig> {
    let mut remotes = BTreeMap::<String, Remote>::new();
    let mut section = String::new();
    let mut remote: Option<&str> = None;
    let mut format = None;
    let mut author = None;
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with(['#', ';']) {
            continue;
        }
        if line.starts_with('[') {
            let head = line
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .ok_or("config")?;
            let (name, sub) = head.split_once(char::is_whitespace).unwrap_or((head, ""));
            section = name.to_ascii_lowercase();
            remote = None;
            if section == "remote" {
                let name = sub
                    .trim()
                    .strip_prefix('"')
                    .and_then(|v| v.strip_suffix('"'))
                    .ok_or("config")?;
                if name.is_empty()
                    || name.len() > 100
                    || !name
                        .chars()
                        .all(|c| c.is_alphanumeric() || "_-.".contains(c))
                    || remotes.insert(name.to_owned(), Remote::default()).is_some()
                {
                    return Err("ambiguous");
                }
                remote = Some(name);
            } else if !matches!(
                section.as_str(),
                "core"
                    | "extensions"
                    | "branch"
                    | "user"
                    | "gui"
                    | "pull"
                    | "push"
                    | "init"
                    | "fetch"
                    | "maintenance"
                    | "gc"
            ) {
                return Err("config");
            }
            continue;
        }
        let (key, v) = line.split_once('=').ok_or("config")?;
        let key = key.trim().to_ascii_lowercase();
        let v = v.trim();
        if line.ends_with('\\') || key.contains('.') || section.is_empty() {
            return Err("config");
        }
        match (section.as_str(), key.as_str()) {
            ("remote", "url" | "pushurl") => {
                let r = remote
                    .and_then(|name| remotes.get_mut(name))
                    .ok_or("config")?;
                let field = if key == "url" {
                    &mut r.fetch
                } else {
                    &mut r.push
                };
                if field.replace(url(v)?).is_some() {
                    return Err("ambiguous");
                }
            }
            ("remote", "fetch" | "tagopt" | "prune") => (),
            ("remote", _) => return Err("config"),
            ("extensions", "objectformat")
                if format.is_none() && matches!(v, "sha1" | "sha256") =>
            {
                format = Some(v.to_owned())
            }
            ("extensions", _)
            | (
                "core",
                "worktree"
                | "hookspath"
                | "fsmonitor"
                | "sshcommand"
                | "sparsecheckout"
                | "alternaterefscommand",
            ) => return Err("config"),
            ("core", "repositoryformatversion") if !matches!(v, "0" | "1") => return Err("config"),
            ("core", "bare") if v != "false" => return Err("config"),
            ("user", "name") if v.len() <= 100 && !v.chars().any(char::is_control) => {
                author = Some(v.to_owned())
            }
            _ => (),
        }
    }
    if remotes.is_empty() {
        return Err("no_remote");
    }
    let mut targets = BTreeMap::new();
    for (name, r) in remotes {
        let target = r.fetch.ok_or("address")?;
        if r.push.is_some_and(|p| p != target) {
            return Err("ambiguous");
        }
        targets.insert(name, target);
    }
    Ok((targets, format.unwrap_or_else(|| "sha1".into()), author))
}

fn metadata(path: &Path) -> Result<String> {
    let _pin = storage::directory(path.parent().ok_or("repository")?).map_err(|_| "repository")?;
    let (file, _) = storage::binary(path).map_err(|_| "repository")?;
    let mut s = String::new();
    file.take(1024 * 1024 + 1)
        .read_to_string(&mut s)
        .map_err(|_| "config")?;
    if s.len() > 1024 * 1024 {
        return Err("config");
    }
    Ok(s)
}

fn exists(p: &Path) -> Result<bool> {
    match fs::symlink_metadata(p) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("repository"),
    }
}

fn layout(path: &Path) -> Result<()> {
    for parent in path.ancestors().skip(1) {
        if exists(&parent.join(".git"))? {
            return Err("nested");
        }
    }
    let mut dirs = vec![path.to_owned()];
    let mut count = 0;
    while let Some(dir) = dirs.pop() {
        let _pin = storage::directory(&dir).map_err(|_| "repository")?;
        for item in fs::read_dir(&dir).map_err(|_| "repository")? {
            let item = item.map_err(|_| "repository")?;
            count += 1;
            if count > 200_000 {
                return Err("limit");
            }
            if item.file_name().eq_ignore_ascii_case(".git") {
                if dir != path {
                    return Err("nested");
                }
                continue;
            }
            let kind = item.file_type().map_err(|_| "repository")?;
            if kind.is_symlink() {
                return Err("unsupported");
            }
            if kind.is_dir() {
                dirs.push(item.path())
            }
        }
    }
    Ok(())
}

// No borrowing packs or loose objects through hard links or directory junctions.
fn check_objects(objects: &Path) -> Result<()> {
    let mut dirs = vec![objects.to_owned()];
    let mut count = 0;
    while let Some(dir) = dirs.pop() {
        let _pin = storage::directory(&dir).map_err(|_| "unsupported")?;
        for entry in fs::read_dir(&dir).map_err(|_| "repository")? {
            let item = entry.map_err(|_| "repository")?;
            count += 1;
            if count > 200_000 {
                return Err("limit");
            }
            let path = item.path();
            if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("promisor"))
            {
                return Err("unsupported");
            }
            if item.file_type().map_err(|_| "repository")?.is_dir() {
                dirs.push(path);
            } else {
                storage::binary(&path).map_err(|_| "unsupported")?;
            }
        }
    }
    Ok(())
}

pub fn inspect(root: &Root) -> Result<Repository> {
    let _pin = root.pin()?;
    let git = root.path.join(".git");
    let git_dir = storage::directory(&git).map_err(|_| "repository")?;
    layout(&root.path)?;
    let objects = storage::directory(&git.join("objects")).map_err(|_| "repository")?;
    let refs = storage::directory(&git.join("refs")).map_err(|_| "repository")?;
    for name in [
        "worktrees",
        "commondir",
        "gitdir",
        "shallow",
        "config.worktree",
        "modules",
    ] {
        if exists(&git.join(name))? {
            return Err("unsupported");
        }
    }
    for parent in ["objects/info", "info"] {
        let dir = git.join(parent);
        if exists(&dir)? {
            let _pin = storage::directory(&dir).map_err(|_| "repository")?;
            for name in ["alternates", "http-alternates", "sparse-checkout"] {
                if exists(&dir.join(name))? {
                    return Err("unsupported");
                }
            }
        }
    }
    if exists(&git.join("index"))? {
        storage::binary(&git.join("index")).map_err(|_| "repository")?;
    }
    check_objects(&git.join("objects"))?;
    let raw = metadata(&git.join("config"))?;
    if raw.contains('\0') {
        return Err("config");
    }
    let (remotes, format, author) = config(&raw)?;
    let head = metadata(&git.join("HEAD"))?;
    let branch = head
        .trim_end_matches(['\r', '\n'])
        .strip_prefix("ref: refs/heads/")
        .ok_or("detached")?;
    if !branch_name(branch) {
        return Err("branch");
    }
    let mut path = git.join("refs");
    let mut pins = Vec::new();
    for part in std::iter::once("heads").chain(branch.split('/')) {
        path.push(part);
        if !exists(&path)? {
            break;
        }
        if path.is_dir() {
            pins.push(storage::directory(&path).map_err(|_| "repository")?);
        }
    }
    let full = git.join("refs/heads").join(branch);
    let mut tip = None;
    if path == full && exists(&full)? {
        tip = Some(metadata(&full)?.trim().to_owned());
    } else if exists(&git.join("packed-refs"))? {
        let target = format!("refs/heads/{branch}");
        for line in metadata(&git.join("packed-refs"))?.lines() {
            if let Some((oid, name)) = line.split_once(' ') {
                if name == target && tip.replace(oid.to_owned()).is_some() {
                    return Err("ambiguous");
                }
            }
        }
    }
    if tip.as_ref().is_some_and(|oid| {
        oid.len() != if format == "sha256" { 64 } else { 40 }
            || oid.bytes().all(|v| v == b'0')
            || !oid.bytes().all(|b| b.is_ascii_hexdigit())
    }) {
        return Err("branch");
    }
    let fingerprint = |born: bool| {
        serde_json::to_vec(&(
            &root.id,
            &git_dir.id,
            &objects.id,
            &refs.id,
            &raw,
            branch,
            born,
        ))
        .map(crate::library::dav::hash)
        .map_err(|_| "repository")
    };
    let current = fingerprint(tip.is_some())?;
    let born_fingerprint = fingerprint(true)?;
    Ok(Repository {
        remotes,
        format,
        branch: branch.to_owned(),
        author,
        unborn: tip.is_none(),
        tip,
        fingerprint: current,
        born_fingerprint,
    })
}

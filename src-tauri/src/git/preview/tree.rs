use super::{advertisement, hash, isolated::Private, Result};
use crate::{
    library::{
        attachments,
        sync::{
            manifest::{self, Content, Kind, Paths},
            scope::{self, Names},
        },
    },
    names,
};
use std::{collections::BTreeMap, path::Path};

pub(super) type Files = BTreeMap<String, Content>;
pub(super) type Entries = BTreeMap<String, (String, String)>;
#[derive(Default, Clone)]
pub(super) struct Tree {
    pub entries: Entries,
    pub ancestors: Vec<String>,
    pub id: Option<String>,
    pub files: Files,
    pub skipped: BTreeMap<String, &'static str>,
    pub unreferenced: Paths,
}
fn text(bytes: &[u8]) -> Result<&str> {
    std::str::from_utf8(bytes).map_err(|_| "encoding")
}
fn eligible(path: &str) -> bool {
    !path.split('/').any(scope::excluded)
        && ((!manifest::managed(path) && crate::check_path(Path::new(path)).is_ok())
            || manifest::attachment(path))
}
fn lfs(bytes: &[u8]) -> bool {
    bytes.starts_with(b"version https://git-lfs.github.com/spec/")
        || bytes.starts_with(b"version https://hawser.github.com/spec/")
}
pub(super) fn check_pointer(bytes: &[u8]) -> Result<()> {
    if lfs(bytes) {
        return Err("lfs");
    }
    Ok(())
}

impl Tree {
    pub fn load(
        db: &Private,
        tip: Option<&str>,
        format: &str,
        names: &mut Names,
        remote: bool,
    ) -> Result<Self> {
        Self::tracked(db, tip, format, names, remote, &Paths::new())
    }
    pub fn tracked(
        db: &Private,
        tip: Option<&str>,
        format: &str,
        names: &mut Names,
        remote: bool,
        tracked: &Paths,
    ) -> Result<Self> {
        let mut tree = Self::default();
        let Some(tip) = tip else { return Ok(tree) };
        if db.run(&["cat-file", "-t", tip], &[])? != b"commit\n" {
            return Err("objects");
        }
        let tree_ref = format!("{tip}^{{tree}}");
        tree.id = Some(
            text(&db.run(&["rev-parse", "--verify", &tree_ref], &[])?)?
                .trim()
                .to_owned(),
        );
        let commits = db.run(&["rev-list", tip, "--"], &[])?;
        for id in text(&commits)?.lines() {
            if !advertisement::oid(id, format) {
                return Err("objects");
            }
            tree.ancestors.push(id.to_owned());
        }
        if tree.ancestors.first().map(String::as_str) != Some(tip) {
            return Err("objects");
        }
        let listing = db.run(&["ls-tree", "-r", "-t", "-z", "-l", tip], &[])?;
        let mut blobs = Vec::new();
        let mut size = 0usize;
        for line in text(&listing)?.split_terminator('\0') {
            let (meta, path) = line.split_once('\t').ok_or("objects")?;
            if crate::library::exchange::marker(path) {
                return Err("joplin");
            }
            let fields = meta.split_ascii_whitespace().collect::<Vec<_>>();
            let [mode, kind, id, len] = fields.as_slice() else {
                return Err("objects");
            };
            if !advertisement::oid(id, format) {
                return Err("objects");
            }
            match (*mode, *kind) {
                ("040000", "tree") => {
                    names.register(path, true)?;
                    continue;
                }
                ("120000", _) => return Err("link"),
                ("160000", _) => return Err("submodule"),
                ("100644" | "100755", "blob") => (),
                _ => return Err("mode"),
            }
            names.register(path, false)?;
            if tree
                .entries
                .insert(path.into(), (mode.to_string(), id.to_string()))
                .is_some()
            {
                return Err("collision");
            }
            if !eligible(path) {
                tree.skipped.insert(
                    path.into(),
                    if path.split('/').any(scope::excluded) {
                        "excluded"
                    } else {
                        "tracked"
                    },
                );
                continue;
            }
            let len = len.parse::<usize>().map_err(|_| "objects")?;
            if len > manifest::LIMIT as usize {
                return Err("oversize");
            }
            size = size
                .checked_add(len + 128)
                .filter(|v| *v <= 256 * 1024 * 1024)
                .ok_or("limit")?;
            blobs.push((path, *id, len));
        }
        if remote && !blobs.is_empty() {
            let ids = blobs
                .iter()
                .map(|(_, id, _)| format!("{id}\n"))
                .collect::<String>();
            let (_, data) = db.exec(&["cat-file", "--batch"], ids.as_bytes(), size, false)?;
            let mut rest = data.as_slice();
            let mut links = Paths::new();
            for (path, id, len) in blobs {
                let header = format!("{id} blob {len}\n");
                rest = rest.strip_prefix(header.as_bytes()).ok_or("objects")?;
                let raw = rest.get(..len).ok_or("objects")?;
                rest = rest[len..].strip_prefix(b"\n").ok_or("objects")?;
                check_pointer(raw)?;
                let kind = if manifest::attachment(path) {
                    manifest::validate_header(path, len as u64, &raw[..len.min(512)])?;
                    if path.to_ascii_lowercase().ends_with(".txt") && raw.contains(&0) {
                        return Err("attachment");
                    }
                    Kind::Attachment
                } else {
                    let note = text(raw)?;
                    if raw.contains(&0) {
                        return Err("utf8");
                    }
                    for (_, href) in attachments::links(note) {
                        if let Ok(target) = names::target(path, &href) {
                            links.insert(target);
                        }
                    }
                    Kind::Note
                };
                tree.files.insert(
                    path.into(),
                    Content {
                        kind,
                        bytes: len as u64,
                        sha256: hash(raw),
                    },
                );
            }
            if !rest.is_empty() {
                return Err("objects");
            }
            tree.files.retain(|p, c| {
                if c.kind == Kind::Attachment && !links.contains(p) {
                    if !manifest::managed(p) && !tracked.contains(p) {
                        tree.skipped.insert(p.clone(), "unlinked");
                        return false;
                    }
                    tree.unreferenced.insert(p.clone());
                }
                true
            });
        }
        Ok(tree)
    }
}

pub(super) fn staged(db: &Private, tree: &Tree) -> Result<Vec<String>> {
    let data = db
        .run(&["ls-files", "--stage", "-v", "-z"], &[])
        .map_err(|_| "index")?;
    let mut entries = Entries::new();
    for row in text(&data)?.split_terminator('\0') {
        let (meta, path) = row.split_once('\t').ok_or("index")?;
        let fields = meta.split_ascii_whitespace().collect::<Vec<_>>();
        let [flag, mode, oid, stage] = fields.as_slice() else {
            return Err("index");
        };
        if *stage != "0" {
            return Err("unmerged");
        }
        if *flag != "H" {
            return Err("index");
        }
        scope::validate(path)?;
        if entries
            .insert(path.into(), (mode.to_string(), oid.to_string()))
            .is_some()
        {
            return Err("index");
        }
    }
    let paths: Paths = entries
        .keys()
        .chain(tree.entries.keys())
        .filter(|p| entries.get(*p) != tree.entries.get(*p))
        .cloned()
        .collect();
    Ok(paths.into_iter().collect())
}

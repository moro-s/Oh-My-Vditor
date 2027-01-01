//! Original bytes only. Resource discovery follows the checked Markdown parser,
//! but link text can never open a path outside the enumerated inventory.
use super::{
    scope::{self, Names, Root},
    Result,
};
use crate::{images, library::attachments, names, storage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Seek},
    path::Path,
};

pub(in crate::library) fn stream(
    file: &mut fs::File,
    hash: &mut Sha256,
    text: bool,
) -> Result<u64> {
    let mut buf = [0; 65536];
    let mut total = 0;
    loop {
        let n = file.read(&mut buf).map_err(|_| "read")?;
        if n == 0 {
            return Ok(total);
        }
        if text && buf[..n].contains(&0) {
            return Err("attachment");
        }
        hash.update(&buf[..n]);
        total += n as u64;
    }
}
pub(in crate::library) fn digest(hash: Sha256) -> String {
    use std::fmt::Write;
    hash.finalize()
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            write!(&mut s, "{b:02x}").unwrap();
            s
        })
}
pub(in crate::library) const LIMIT: u64 = 128 * 1024 * 1024;
pub(in crate::library) use super::compare::{Content, Kind};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(in crate::library) struct Entry {
    #[serde(flatten)]
    pub content: Content,
    pub id: storage::Id,
    pub revision: i64,
    pub parent: storage::Id,
}
pub(in crate::library) type Paths = BTreeSet<String>;
#[derive(Default, Clone, Debug, PartialEq, Serialize)]
pub(in crate::library) struct Manifest {
    pub files: BTreeMap<String, Entry>,
    pub skipped: BTreeMap<String, &'static str>,
    pub dirs: BTreeMap<String, storage::Id>,
    pub links: Paths,
    pub unreferenced: Paths,
}

pub(in crate::library) fn attachment(path: &str) -> bool {
    attachments::raster(path).is_some()
        || path
            .rsplit_once('.')
            .is_some_and(|(_, ext)| matches!(ext.to_ascii_lowercase().as_str(), "pdf" | "txt"))
}
pub(in crate::library) fn managed(path: &str) -> bool {
    matches!(
        path.split('/')
            .next()
            .unwrap()
            .to_ascii_lowercase()
            .as_str(),
        "_attachments" | "_resources"
    )
}

fn inspect(physical: &Path, path: &str, parent: &storage::Id, links: &mut Paths) -> Result<Entry> {
    let (mut file, id) = storage::binary(physical).map_err(|_| "unreadable")?;
    let bytes = file.metadata().map_err(|_| "metadata")?.len();
    let mut hash = Sha256::new();
    let kind = if attachment(path) {
        if bytes > LIMIT {
            return Err("oversize");
        }
        let mut header = vec![0; bytes.min(512) as usize];
        file.read_exact(&mut header).map_err(|_| "read")?;
        validate_header(path, bytes, &header)?;
        file.rewind().map_err(|_| "read")?;
        if stream(
            &mut file,
            &mut hash,
            path.to_ascii_lowercase().ends_with(".txt"),
        )? != bytes
        {
            return Err("changed");
        }
        Kind::Attachment
    } else {
        let mut text = String::new();
        file.read_to_string(&mut text).map_err(|_| "utf8")?;
        if text.contains('\0') {
            return Err("utf8");
        }
        hash.update(text.as_bytes());
        for (_, href) in attachments::links(&text) {
            if let Ok(target) = names::target(path, &href) {
                if attachment(&target) && scope::validate(&target).is_ok() {
                    links.insert(target);
                }
            }
        }
        Kind::Note
    };
    Ok(Entry {
        revision: storage::revision(&file)?,
        content: Content {
            kind,
            bytes,
            sha256: digest(hash),
        },
        id,
        parent: parent.clone(),
    })
}

impl Manifest {
    pub fn inventory(&self) -> Result<super::compare::Inventory<'_>> {
        super::compare::Inventory::complete(
            self.files
                .iter()
                .map(|(p, entry)| Ok((p.as_str(), &entry.content))),
        )
    }

    fn walk(
        &mut self,
        root: &Root,
        rel: &str,
        names: &mut Names,
        candidates: &mut BTreeMap<String, storage::Id>,
    ) -> Result<()> {
        let dir = root.path.join(rel);
        let parent = storage::directory(&dir).map_err(|_| "directory")?;
        self.dirs.insert(rel.to_owned(), parent.id.clone());
        for item in fs::read_dir(&dir).map_err(|_| "list")? {
            let item = item.map_err(|_| "list")?;
            let name = item.file_name().into_string().map_err(|_| "encoding")?;
            let path = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            if scope::excluded(&name) {
                self.skipped.insert(path, "excluded");
                continue;
            }
            let meta = item.metadata().map_err(|_| "metadata")?;
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err("reparse");
            }
            names.register(&path, meta.is_dir())?;
            if meta.is_dir() {
                if path.split('/').count() > 64 {
                    return Err("depth");
                }
                self.walk(root, &path, names, candidates)?;
            } else if !managed(&path) && crate::check_path(&item.path()).is_ok() {
                let info = inspect(&item.path(), &path, &parent.id, &mut self.links)?;
                self.files.insert(path, info);
            } else if attachment(&path) {
                candidates.insert(path, parent.id.clone());
            } else {
                self.skipped.insert(path, "type");
            }
        }
        Ok(())
    }
    pub fn scan(root: &Root, approved: &Paths, tracked: &Paths) -> Result<Self> {
        let _pin = root.pin()?;
        let mut data = Self::default();
        let mut candidates = BTreeMap::new();
        data.walk(root, "", &mut Names::default(), &mut candidates)?;
        // Sorted siblings share one pinned parent. Keep validating each
        // entry against the identity collected during enumeration.
        let mut pin = None;
        for (path, parent_id) in candidates {
            let linked = data.links.contains(&path);
            if !managed(&path) && !tracked.contains(&path) && !(approved.contains(&path) && linked)
            {
                data.skipped
                    .insert(path, if linked { "confirmation" } else { "unlinked" });
                continue;
            }
            if !linked {
                data.unreferenced.insert(path.clone());
            }
            let physical = root.path.join(&path);
            let dir = physical.parent().ok_or("directory")?;
            if !matches!(&pin, Some((p, _)) if p == dir) {
                let parent = storage::directory(dir).map_err(|_| "directory")?;
                pin = Some((dir.to_owned(), parent));
            }
            if pin.as_ref().ok_or("directory")?.1.id != parent_id {
                return Err("directory");
            }
            let info = inspect(&physical, &path, &parent_id, &mut data.links)?;
            data.files.insert(path, info);
        }
        for path in tracked {
            if data.skipped.keys().any(|skip| {
                path == skip || path.strip_prefix(skip).is_some_and(|s| s.starts_with('/'))
            }) {
                return Err("excluded-tracked");
            }
        }
        Ok(data)
    }
}

pub(in crate::library) fn validate_header(path: &str, bytes: u64, header: &[u8]) -> Result<()> {
    if let Some(mime) = attachments::raster(path) {
        if images::mime(header) != Some(mime)
            || (mime == "image/png" && (bytes < 45 || header.get(12..16) != Some(b"IHDR")))
        {
            return Err("image");
        }
    } else {
        attachments::validate(path, header).map_err(|_| "attachment")?;
    }
    Ok(())
}

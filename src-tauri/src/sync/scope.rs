//! Validate decoded paths before any filesystem operation. Encoded link syntax
//! is resolved separately by names::target, never by the filesystem transport.
use super::Result;
use crate::{names, storage};
use std::{collections::BTreeMap, path::PathBuf};
use windows_sys::Win32::Globalization::{NormalizationC, NormalizeString};

pub(in crate::library) fn validate(path: &str) -> Result<()> {
    if path.split('/').count() > 65 {
        return Err("depth");
    }
    for part in path.split('/') {
        names::segment(part).map_err(|_| "path")?;
        if part.encode_utf16().count() > 255
            || part
                .as_bytes()
                .windows(3)
                .any(|b| b[0] == b'%' && b[1..].iter().all(u8::is_ascii_hexdigit))
        {
            return Err("encoding");
        }
    }
    Ok(())
}
fn key(part: &str) -> Result<String> {
    let wide = part.encode_utf16().collect::<Vec<_>>();
    let mut buf = vec![0u16; wide.len() * 4];
    // SAFETY: both buffers are live and lengths are expressed in UTF-16 units.
    let n = unsafe {
        NormalizeString(
            NormalizationC,
            wide.as_ptr(),
            wide.len() as i32,
            buf.as_mut_ptr(),
            buf.len() as i32,
        )
    };
    if n <= 0 {
        return Err("normalization");
    }
    Ok(String::from_utf16(&buf[..n as usize])
        .map_err(|_| "normalization")?
        .to_uppercase())
}

// Compare every prefix, including empty directories and parents of remote entries.
#[derive(Default, Clone)]
pub(in crate::library) struct Names(BTreeMap<String, (String, bool)>);
impl Names {
    // Each inventory has already checked every component, including empty
    // directories. Compare normalized prefixes across independent inventories.
    pub fn check_against(&self, other: &Self) -> Result<()> {
        if self
            .0
            .iter()
            .any(|(key, entry)| other.0.get(key).is_some_and(|e| e != entry))
        {
            return Err("collision");
        }
        Ok(())
    }
    pub fn occupied(&self, path: &str) -> Result<bool> {
        let mut prefix = String::new();
        for seg in path.split('/') {
            prefix.push('/');
            prefix.push_str(&key(seg)?);
        }
        Ok(self.0.contains_key(&prefix))
    }
    pub fn register(&mut self, path: &str, dir: bool) -> Result<()> {
        validate(path)?;
        let mut prefix = String::new();
        let mut parts = path.split('/').peekable();
        while let Some(part) = parts.next() {
            prefix.push('/');
            prefix.push_str(&key(part)?);
            let kind = dir || parts.peek().is_some();
            let entry = self
                .0
                .entry(prefix.clone())
                .or_insert_with(|| (part.to_owned(), kind));
            if entry.0 != part || entry.1 != kind {
                return Err("collision");
            }
        }
        Ok(())
    }
}
pub(in crate::library) fn excluded(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.starts_with('.')
        || lower.starts_with('~')
        || lower.ends_with(".tmp")
        || matches!(
            lower.as_str(),
            "cache"
                | "caches"
                | "node_modules"
                | "target"
                | "dist"
                | "build"
                | "index-v1"
                | "drafts"
                | "history"
                | "recovery-v1"
                | "sync-state"
                | "credentials"
                | "secrets"
                | "private-keys"
        )
        || matches!(
            lower.split('.').next(),
            Some(
                "id_rsa"
                    | "id_ed25519"
                    | "private_key"
                    | "credentials"
                    | "credential"
                    | "password"
                    | "token"
                    | "secret"
                    | "secrets"
                    | "config"
                    | "settings"
                    | "tags"
                    | "favorites"
            )
        )
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
}

#[derive(Clone)]
pub(in crate::library) struct Root {
    pub path: PathBuf,
    pub id: storage::Id,
}
impl Root {
    pub fn pin(&self) -> Result<storage::Parent> {
        let p = storage::directory(&self.path).map_err(|_| "root")?;
        if p.id != self.id {
            return Err("root");
        }
        Ok(p)
    }
}

#[test]
fn reject_ambiguous_segments_and_prefixes() {
    for path in [
        "",
        "/x",
        "x//y",
        "./x",
        "../x",
        r"C:\x",
        r"\\host\dir",
        "x:y",
        "x.",
        "x ",
        "AUX.txt",
        "%2e%2e/x",
        "%252f",
        "n%00",
        "x/.git/a",
    ] {
        assert!(validate(path).is_err(), "{path}");
    }
    for (a, b) in [
        ("A/a", "a/b"),
        ("a", "a/b"),
        ("d/é.md", "d/e\u{301}.md"),
        ("x/abc", "x"),
    ] {
        let mut names = Names::default();
        names.register(a, false).unwrap();
        assert_eq!(names.register(b, false), Err("collision"));
    }
}

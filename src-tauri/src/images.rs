use base64::prelude::*;
use regex::Regex;
use std::{collections::HashMap, fs, io::Read, path::Path, sync::LazyLock};

// Only Joplin's inline raster resources. Never expose a path-taking IPC command.
static IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"!\[[^\]\r\n]*\]\(((?:\.\./)*(?:\./)?_resources/([0-9a-fA-F]{32}\.(?i:png|jpe?g|gif|webp)))(?:[ \t]+"[^"\r\n]*")?\)"#).unwrap()
});
const MIB: usize = 1024 * 1024;

pub(crate) fn mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => Some("image/png"),
        [255, 216, 255, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

fn load(dir: &Path, link: &str, name: &str, budget: &mut usize) -> Option<String> {
    // Resolve parent steps on the canonical note directory. Neither the
    // resource directory nor the file may redirect to another location.
    let levels = link.matches("../").count();
    let root = dir.ancestors().nth(levels)?.join("_resources");
    let file = root.join(name);
    if root.canonicalize().ok()? != root || file.canonicalize().ok()? != file {
        return None;
    }
    let input = fs::File::open(file).ok()?;
    let limit = (*budget).min(8 * MIB);
    let meta = input.metadata().ok()?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    input.take(limit as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > limit {
        return None;
    }
    *budget -= bytes.len();
    Some(format!(
        "data:{};base64,{}",
        mime(&bytes)?,
        BASE64_STANDARD.encode(bytes)
    ))
}

pub fn previews(path: &Path, text: &str) -> HashMap<String, String> {
    let mut images = HashMap::new();
    let Ok(note) = path.canonicalize() else {
        return images;
    };
    let Some(dir) = note.parent() else {
        return images;
    };
    let mut budget = 32 * MIB;
    for captures in IMAGE.captures_iter(text).take(512) {
        let link = &captures[1];
        if !images.contains_key(link) {
            if let Some(data) = load(dir, link, &captures[2], &mut budget) {
                images.insert(link.to_owned(), data);
            }
        }
    }
    images
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_joplin_previews() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("个人/测试");
        fs::create_dir_all(&dir).unwrap();
        let note = dir.join("正文.md");
        fs::write(&note, "").unwrap();
        let root = tmp.path().join("_resources");
        fs::create_dir(&root).unwrap();
        let name = "0123456789abcdef0123456789abcdef.png";
        let link = format!("../../_resources/{name}");
        let md = format!("![图]({link})\n![重复]({link} \"图\")");
        let file = root.join(name);
        fs::write(&file, b"\x89PNG\r\n\x1a\n").unwrap();
        let images = previews(&note, &md);
        assert_eq!(images.len(), 1);
        assert!(images[&link].starts_with("data:image/png;base64,"));
        for invalid in [
            "https://site/",
            "file:///",
            "/",
            "C:/",
            "../../_resources/../",
        ] {
            assert!(previews(&note, &format!("![]({invalid}{link})")).is_empty());
        }
        assert!(previews(&note, &md.replace(name, "../private.png")).is_empty());
        fs::write(&file, "<svg onload='bad()'/>").unwrap();
        assert!(previews(&note, &md).is_empty());
        fs::File::create(&file)
            .unwrap()
            .set_len(9 * MIB as u64)
            .unwrap();
        assert!(previews(&note, &md).is_empty());
    }
}

//! NTFS experiments only. No IPC or arbitrary paths from the renderer.
use super::*;
use std::{fs, os::windows::fs::symlink_file, path::PathBuf, process::Command};

#[test]
fn reject_ambiguous_paths_before_access() {
    for bad in [
        "",
        ".",
        "..",
        "/root",
        r"C:\x",
        "C:x",
        r"\\host\share",
        r"\\?\C:\x",
        "a/b",
        "a:b",
        "nul.txt",
        "PrN .md",
        "AUX",
        "CoM1.txt",
        "lpt²",
        "CONOUT$",
        "a.",
        "a ",
        "a*",
        "a\0",
        "a?",
        "a|",
        "a\"",
        "a<",
        "a>",
        ".OMV",
        ".git",
    ] {
        assert!(segment(bad).is_err(), "{bad:?}");
    }
    for bad in [
        "../../库外/x",
        "/file",
        "file:///C:/x",
        "%2e%2E/图",
        "..%2fx",
        "%5c%5chost",
        "a%3ab",
        "%252e%252e",
        "%FF",
        "%Z0",
        "%",
        "a//b",
        "CON.md",
        "a%00",
        "x?y",
        r"..\x",
        "a/%2F/../b",
    ] {
        assert!(resolve("项目甲", bad).is_err(), "{bad:?}");
    }
    assert_eq!(
        resolve("项目甲", "../图%20%28甲%29%23%25.png#片段").unwrap(),
        Path::new("图 (甲)#%.png")
    );
    assert_eq!(
        resolve("项目甲", "./%E5%9B%BE.png").unwrap(),
        Path::new("项目甲/图.png")
    );
}

#[test]
fn replaced_root_parent_leaf_and_revoked_session() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("库");
    let parent = root.join("目录");
    let note = parent.join("周报.md");
    fs::create_dir_all(&parent).unwrap();
    fs::write(&note, "原稿").unwrap();
    let session = Session::choose(&root).unwrap();
    let plan = session.preview("目录", "周报.md").unwrap();
    assert!(session.open(&plan).is_ok());
    assert!(Session::choose(&root).unwrap().open(&plan).is_err());
    for path in [&note, &parent, &root] {
        let moved = path.with_extension("old");
        fs::rename(path, &moved).unwrap();
        fs::create_dir_all(&parent).unwrap();
        fs::write(&note, "替换").unwrap();
        assert!(session.open(&plan).is_err());
        assert_eq!(fs::read(&note).unwrap(), "替换".as_bytes());
        fs::remove_file(&note).unwrap();
        if path != &note {
            fs::remove_dir(&parent).unwrap();
        }
        if path == &root {
            fs::remove_dir(&root).unwrap();
        }
        fs::rename(moved, path).unwrap();
    }
    assert_eq!(fs::read_to_string(&note).unwrap(), "原稿");
}

#[test]
fn outside_sentinel_hardlink_symlink_junction_and_loop() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("库");
    let outside = temp.path().join("库外");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&outside).unwrap();
    let marker = outside.join("哨兵.md");
    fs::write(&marker, "不动").unwrap();
    let stamp = fs::metadata(&marker).unwrap().modified().unwrap();
    let session = Session::choose(&root).unwrap();
    let alias = root.join("别名.md");
    fs::hard_link(&marker, &alias).unwrap();
    assert!(session
        .preview("", "别名.md")
        .unwrap_err()
        .contains("硬链接"));
    fs::remove_file(&alias).unwrap();
    symlink_file(&marker, &alias).unwrap();
    assert!(session
        .preview("", "别名.md")
        .unwrap_err()
        .contains("重解析点"));
    let folder = root.join("父级");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("哨兵.md"), "正常").unwrap();
    let plan = session.preview("父级", "哨兵.md").unwrap();
    fs::rename(&folder, root.join("原位")).unwrap();
    for target in [&outside, &root] {
        let command = "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:TEST_LINK -Target $env:TEST_TARGET | Out-Null";
        let result = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", command])
            .env("TEST_LINK", &folder)
            .env("TEST_TARGET", target)
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        assert!(session.open(&plan).err().unwrap().contains("重解析点"));
        assert!(Session::choose(&folder).is_err());
        fs::remove_dir(&folder).unwrap();
    }
    assert_eq!(fs::metadata(&marker).unwrap().modified().unwrap(), stamp);
    assert_eq!(fs::read_to_string(marker).unwrap(), "不动");
}

fn segment(name: &str) -> Result<(), String> {
    let stem = name
        .split('.')
        .next()
        .unwrap()
        .trim_end()
        .to_ascii_uppercase();
    if name.is_empty()
        || name.ends_with([' ', '.'])
        || name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        || matches!(
            stem.as_str(),
            "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$"
        )
        || ["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p)
                .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
        })
        || matches!(name.to_ascii_lowercase().as_str(), ".git" | ".omv")
    {
        return Err("不允许的名称".into());
    }
    Ok(())
}

// Only link syntax may traverse parents. Reject encoded structural delimiters.
pub(super) fn resolve(parent: &str, link: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::new();
    if !parent.is_empty() {
        for part in parent.split('/') {
            segment(part)?;
            path.push(part);
        }
    }
    let raw = link.split('#').next().unwrap();
    for part in raw.split('/') {
        match part {
            "." => continue,
            ".." => {
                if !path.pop() {
                    return Err("越根".into());
                }
                continue;
            }
            _ => {}
        }
        if part.match_indices('%').any(|(i, _)| {
            !part
                .as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|s| s.iter().all(u8::is_ascii_hexdigit))
        }) {
            return Err("转义不完整".into());
        }
        let bytes = percent_encoding::percent_decode_str(part).collect::<Vec<_>>();
        let name = std::str::from_utf8(&bytes).map_err(|_| "编码错误")?;
        if name
            .as_bytes()
            .windows(3)
            .any(|s| s[0] == b'%' && s[1..].iter().all(u8::is_ascii_hexdigit))
        {
            return Err("重复编码".into());
        }
        segment(name)?;
        path.push(name);
    }
    Ok(path)
}

struct Session {
    root: PathBuf,
    id: Id,
    epoch: uuid::Uuid,
}
#[derive(Debug)]
struct Plan {
    epoch: uuid::Uuid,
    dir: String,
    name: String,
    parent: Id,
    leaf: Id,
}
impl Session {
    fn choose(root: &Path) -> Result<Self, String> {
        let id = guard(&root.join("probe.md"))?.id;
        Ok(Self {
            root: root.into(),
            id,
            epoch: uuid::Uuid::new_v4(),
        })
    }
    fn locate(
        &self,
        dir: &str,
        name: &str,
        expected: Option<&Id>,
    ) -> Result<(Parent, File, Id), String> {
        segment(name)?;
        let mut path = self.root.clone();
        if !dir.is_empty() {
            for part in dir.split('/') {
                segment(part)?;
                path.push(part);
            }
        }
        let root = guard(&self.root.join("probe.md"))?;
        if root.id != self.id {
            return Err("根已改变".into());
        }
        let parent = guard(&path.join("probe.md"))?;
        if expected.is_some_and(|id| *id != parent.id) {
            return Err("父级已改变".into());
        }
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path.join(name))
            .map_err(|e| e.to_string())?;
        let id = identify(&file)?;
        Ok((parent, file, id))
    }
    fn preview(&self, dir: &str, name: &str) -> Result<Plan, String> {
        let (parent, _, leaf) = self.locate(dir, name, None)?;
        Ok(Plan {
            epoch: self.epoch,
            dir: dir.into(),
            name: name.into(),
            parent: parent.id,
            leaf,
        })
    }
    fn open(&self, plan: &Plan) -> Result<(Parent, File), String> {
        if plan.epoch != self.epoch {
            return Err("授权已过期".into());
        }
        let (parent, file, id) = self.locate(&plan.dir, &plan.name, Some(&plan.parent))?;
        if id != plan.leaf {
            return Err("目标已替换".into());
        }
        Ok((parent, file))
    }
}
// A failed second rewrite must never excuse overwriting a third-party edit
// to the first. The rollback requires both the identity and the exact bytes.
#[test]
fn interrupted_second_patch_preserves_external_edits() {
    for external in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let a = temp.path().join("首页.md");
        let b = temp.path().join("周报.md");
        let old = "\u{feff}[周报](周报.md#结论)\r\n";
        let new = "\u{feff}[周报](归档/周报.md#结论)\r\n";
        fs::write(&a, old).unwrap();
        fs::write(&b, "原稿").unwrap();
        let _guard = guard(&a).unwrap();
        let (id, original) = read(&a).unwrap();
        let receipt = replace(&a, &id, &original, new, |_, _| Ok(())).unwrap();
        let (id, base) = read(&b).unwrap();
        let failure = replace(&b, &id, &base, "第二处改写", |stage, _| {
            if stage == Step::Write {
                Err("模拟空间不足".into())
            } else {
                Ok(())
            }
        });
        assert_eq!(failure.unwrap_err(), "模拟空间不足");
        if external {
            fs::write(&a, "第三方改动").unwrap();
        }
        let rollback = replace(&a, &receipt, new, &original, |_, _| Ok(()));
        assert_eq!(rollback.is_err(), external);
        assert_eq!(
            fs::read(&a).unwrap(),
            if external { "第三方改动" } else { old }.as_bytes()
        );
        assert_eq!(read(&b).unwrap(), (id, base));
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 2);
    }
}

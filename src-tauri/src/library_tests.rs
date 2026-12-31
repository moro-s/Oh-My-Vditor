use super::*;
use std::os::windows::fs::symlink_file;

fn setup() -> (tempfile::TempDir, StateData, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("中文 库");
    fs::create_dir_all(root.join("甲")).unwrap();
    fs::create_dir_all(root.join("空")).unwrap();
    fs::create_dir_all(temp.path().join("private")).unwrap();
    fs::write(
        root.join("甲/周报.md"),
        "\u{feff}# 结论\r\n𠮷会议纪要 Alpha %_",
    )
    .unwrap();
    let state = StateData::new(temp.path().join("private"));
    (temp, state, root)
}
#[test]
fn isolation_and_replacement() {
    let (_dir, mut state, root) = setup();
    let a = state.register(&root, None).unwrap();
    assert_eq!(a, state.register(&root, Some("别名".into())).unwrap());
    assert_eq!(state.registry.entries.len(), 1);
    let scan = Scan::build(state.entry(&a).unwrap(), &AtomicBool::new(false)).unwrap();
    let doc = scan.nodes.iter().find(|n| !n.directory).unwrap().clone();
    assert_eq!(scan.nodes.len(), 3);
    assert_eq!(scan.search("ALPHA").unwrap().len(), 1);
    assert_eq!(scan.search("%_").unwrap().len(), 1);
    assert_eq!(scan.search("纪").unwrap().len(), 1);
    assert_eq!(scan.search("甲/周报").unwrap().len(), 1);
    assert_eq!(scan.search("会议纪要").unwrap()[0].offset, 7);
    assert!(scan.search("缺失").unwrap().is_empty());
    assert!(state.entry("伪造").is_err());
    for invalid in [
        "../越界.md",
        "C:/库外.md",
        "甲/周报.md",
        "%2e%2e",
        "bad:stream",
    ] {
        assert!(scan.read(invalid).is_err());
    }
    let epoch = scan.epoch.clone();
    state.active = Some(scan);
    assert!(state.current("wrong").is_err());
    assert!(state
        .current(&epoch)
        .unwrap()
        .read(&doc.id)
        .unwrap()
        .contains("Alpha"));
    fs::rename(root.join("甲"), root.join("原位")).unwrap();
    fs::create_dir(root.join("甲")).unwrap();
    fs::write(root.join("甲/周报.md"), "替换").unwrap();
    assert!(state.current(&epoch).unwrap().read(&doc.id).is_err());
    fs::rename(&root, root.with_extension("old")).unwrap();
    fs::create_dir(&root).unwrap();
    assert!(state.current(&epoch).unwrap().search("甲").is_err());
    assert!(Scan::build(state.entry(&a).unwrap(), &AtomicBool::new(false)).is_err());
    state.active = None;
    assert!(state.current(&epoch).is_err());
}
#[test]
fn abnormal_entries_are_not_indexed() {
    let (t, mut state, root) = setup();
    let out = t.path().join("哨兵.md");
    fs::write(&out, "外部").unwrap();
    fs::hard_link(&out, root.join("硬链接.md")).unwrap();
    symlink_file(&out, root.join("链接.md")).unwrap();
    fs::write(root.join("坏.md"), [0xff]).unwrap();
    for excluded in [".git", ".omv", "_attachments", "_resources"] {
        fs::create_dir(root.join(excluded)).unwrap();
        fs::write(root.join(excluded).join("隐藏.md"), "外部").unwrap();
    }
    let key = state.register(&root, None).unwrap();
    assert!(Scan::build(state.entry(&key).unwrap(), &AtomicBool::new(true)).is_err());
    let scan = Scan::build(state.entry(&key).unwrap(), &AtomicBool::new(false)).unwrap();
    assert!(scan.warnings.len() >= 7);
    assert!(scan.search("外部").unwrap().is_empty());
    assert_eq!(scan.nodes.len(), 3);
    assert_eq!(fs::read_to_string(&out).unwrap(), "外部");
    assert!(state.register(t.path(), None).is_err());
}
thread_local! {
    static DENY_NEXT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

// Only the dedicated test thread changes a freshly allocated subdirectory.
// Run after the parent listing, before opening the child.
pub(super) fn before_descent(child: &Path) {
    if child.ends_with("甲") && DENY_NEXT.replace(false) {
        list_permission(child, true);
    }
}

fn list_permission(path: &Path, deny: bool) {
    let script = r#"
        $ErrorActionPreference='Stop'
        $p=$env:TEST_CHILD
        $a=[IO.Directory]::GetAccessControl($p)
        $r=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'ListDirectory','Deny')
        if ($env:TEST_DENY -eq 'yes') {$a.AddAccessRule($r)} else {$a.RemoveAccessRuleSpecific($r)}
        [IO.Directory]::SetAccessControl($p,$a)
    "#;
    let result = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", script])
        .env("TEST_CHILD", path)
        .env("TEST_DENY", if deny { "yes" } else { "no" })
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
}

#[test]
fn revoked_during_enumeration_and_restored() {
    let (_temp, mut state, root) = setup();
    fs::write(root.join("保留.md"), "正常").unwrap();
    let key = state.register(&root, None).unwrap();
    let entry = state.entry(&key).unwrap();
    let cancel = AtomicBool::new(false);
    DENY_NEXT.set(true);
    let restricted = Scan::build(entry.clone(), &cancel);
    list_permission(&root.join("甲"), false);
    let scan = restricted.unwrap();
    assert!(scan.warnings.iter().any(|w| w.contains("无法枚举目录")));
    assert!(scan.search("会议").unwrap().is_empty());
    assert_eq!(scan.search("正常").unwrap().len(), 1);
    let refreshed = Scan::build(entry, &cancel).unwrap();
    assert!(refreshed.warnings.is_empty());
    assert_eq!(refreshed.search("会议").unwrap().len(), 1);
}

#[test]
fn registry_reloads_without_trusting_changed_files() {
    let (temp, mut state, root) = setup();
    for bad in ["", "   ", "a\nb", &"长".repeat(101)] {
        assert!(state.register(&root, Some(bad.into())).is_err());
    }
    let key = state.register(&root, Some(" 测试 ".into())).unwrap();
    let dir = temp.path().join("private");
    let reloaded = StateData::new(dir.clone());
    let entry = reloaded.entry(&key).unwrap();
    assert_eq!(entry.name, "测试");
    let scan = Scan::build(entry, &AtomicBool::new(false)).unwrap();
    let doc = scan.nodes.iter().find(|n| !n.directory).unwrap();
    let path = root.join("甲/周报.md");
    fs::rename(&path, root.join("原件.md")).unwrap();
    fs::write(path, "替代内容").unwrap();
    assert!(scan.read(&doc.id).is_err());
    fs::write(&state.file, b"broken").unwrap();
    let mut broken = StateData::new(dir);
    assert!(broken.register(&root, None).is_err());
    assert_eq!(fs::read(&state.file).unwrap(), b"broken");
}

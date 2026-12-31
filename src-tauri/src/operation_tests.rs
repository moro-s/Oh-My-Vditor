use super::*;

fn setup() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("库");
    let private = tmp.path().join("private");
    fs::create_dir_all(root.join("项目/一/空")).unwrap();
    fs::create_dir_all(root.join("归档")).unwrap();
    fs::create_dir_all(&private).unwrap();
    fs::write(root.join("项目/一/Test.md"), "正文").unwrap();
    fs::write(root.join("项目/一/data.bin"), [0, 255, 1]).unwrap();
    StateData::new(private).register(&root, None).unwrap();
    tmp
}
fn load(tmp: &Path) -> StateData {
    let private = tmp.join("private");
    let mut state = StateData::new(private.clone());
    let key = state.registry.entries[0].key.clone();
    state.vaults.insert(
        key.clone(),
        vault::Vault::scoped(private.join("v")).unwrap(),
    );
    recover(&mut state, &key).unwrap();
    recover(&mut state, &key).unwrap();
    state.active = Some(Scan::build(state.entry(&key).unwrap(), &AtomicBool::new(false)).unwrap());
    state
}
fn plan(s: &StateData, kind: Kind, source: &str, folder: &str, name: &str) -> Result<Plan> {
    let scan = s.active.as_ref().unwrap();
    let node = |p: &str| {
        scan.nodes
            .iter()
            .find(|n| n.path == p)
            .map(|n| n.id.as_str())
            .unwrap_or(p)
            .to_owned()
    };
    let source = if kind == Kind::Restore {
        scan.entry.changes.trash[0].id.clone()
    } else {
        node(source)
    };
    let change = Change {
        selection: None,
        kind,
        source,
        parent: node(folder),
        name: name.to_owned(),
    };
    Ok(Plan {
        epoch: scan.epoch.clone(),
        preview: preview(scan, &change, token())?,
        change,
    })
}
fn run(s: &mut StateData, kind: Kind, source: &str, folder: &str, name: &str) -> Result<String> {
    let p = plan(s, kind, source, folder, name)?;
    apply(s, p, |_| {})
}
#[test]
fn invalid_requests_races_and_references() {
    let t = setup();
    let mut s = load(t.path());
    let root = t.path().join("库");
    for bad in [
        "",
        "  ",
        "x.",
        "CON.md",
        "a/b",
        "../x",
        "%2e%2e%2fx",
        "a%3ab",
        "%252e%252e",
        r"c:\x",
        r"\\other\file",
        "bad:s",
        ".omv",
        ".git",
        "file ",
        "_resources",
        &"长".repeat(260),
    ] {
        assert!(plan(&s, Kind::Note, "", "", bad).is_err(), "{bad}");
    }
    for bad in ["..", "C:/", "项目/假", "%2e%2e", r"\\?\C:\"] {
        assert!(plan(&s, Kind::Folder, "", bad, "x").is_err());
        assert!(plan(&s, Kind::Delete, bad, "", "").is_err());
    }
    assert!(plan(&s, Kind::Move, "项目", "项目/一", "项目").is_err());
    assert!(plan(&s, Kind::Move, "项目", "项目", "项目").is_err());
    assert!(plan(&s, Kind::Note, "", "项目/一", "test.MD").is_err());
    let p = plan(&s, Kind::Note, "", "归档", "新建").unwrap();
    fs::write(root.join("归档/新建.md"), "先到").unwrap();
    assert!(apply(&mut s, p, |_| {}).is_err());
    assert_eq!(
        fs::read_to_string(root.join("归档/新建.md")).unwrap(),
        "先到"
    );
    let p = plan(&s, Kind::Folder, "", "归档", "目录").unwrap();
    fs::rename(root.join("归档"), root.join("旧位置")).unwrap();
    fs::create_dir(root.join("归档")).unwrap();
    assert!(apply(&mut s, p, |_| {}).is_err());
    assert!(!root.join("归档/目录").exists());
    let p = plan(&s, Kind::Delete, "项目", "", "").unwrap();
    fs::write(root.join("入链.md"), "[a](项目/一/Test.md#标题)").unwrap();
    assert!(apply(&mut s, p, |_| {}).is_err());
    assert!(root.join("项目/一/Test.md").exists());
    fs::write(root.join("入链.md"), "").unwrap();
    fs::write(root.join(".omv"), "不动").unwrap();
    assert!(run(&mut s, Kind::Delete, "项目", "", "").is_err());
    assert_eq!(fs::read_to_string(root.join(".omv")).unwrap(), "不动");
}

#[test]
fn rename_move_and_restore_integrity() {
    let t = setup();
    let mut s = load(t.path());
    let root = t.path().join("库");
    let original = inventory(&root.join("项目")).unwrap();
    let p = plan(&s, Kind::Delete, "项目", "", "").unwrap();
    assert_eq!((p.preview.files, p.preview.folders), (2, 3));
    apply(&mut s, p, |_| {}).unwrap();
    drop(s);
    let mut s = load(t.path());
    let r = &s.registry.entries[0].changes.trash[0];
    let manifest = physical(&root, &r.folder()).join("manifest.json");
    let bytes = fs::read(&manifest).unwrap();
    for bad in ["{", r#"{"original":"../库外"}"#] {
        fs::write(&manifest, bad).unwrap();
        assert!(plan(&s, Kind::Restore, "", "", "项目").is_err());
    }
    fs::write(&manifest, bytes).unwrap();
    fs::create_dir(root.join("项目")).unwrap();
    assert!(plan(&s, Kind::Restore, "", "", "项目").is_err());
    run(&mut s, Kind::Restore, "", "归档", "重命名").unwrap();
    assert_eq!(inventory(&root.join("归档/重命名")).unwrap(), original);
    drop(s);
    let mut s = load(t.path());
    assert!(s.registry.entries[0].changes.trash.is_empty());
    run(
        &mut s,
        Kind::Rename,
        "归档/重命名/一/Test.md",
        "归档/重命名/一",
        "test.md",
    )
    .unwrap();
    assert!(fs::read_dir(root.join("归档/重命名/一"))
        .unwrap()
        .any(|f| f.unwrap().file_name() == "test.md"));
}

#[test]
fn worker() {
    let Some(home) = std::env::var_os("OMV_OPERATION_CHILD") else {
        return;
    };
    let mut s = load(Path::new(&home));
    let stage = std::env::var("OMV_OPERATION_STEP").unwrap();
    let p = match std::env::var("OMV_OPERATION_KIND").unwrap().as_str() {
        "delete" => plan(&s, Kind::Delete, "项目", "", ""),
        "restore" => plan(&s, Kind::Restore, "", "", "项目"),
        "case" => plan(&s, Kind::Rename, "项目/一/Test.md", "项目/一", "test.md"),
        _ => plan(&s, Kind::Move, "项目", "归档", "项目"),
    }
    .unwrap();
    apply(&mut s, p, |step| {
        if matches!(
            (step, stage.as_str()),
            (Step::Logged, "logged")
                | (Step::Moved, "moved")
                | (Step::Intermediate, "intermediate")
                | (Step::Patched, "patched")
                | (Step::Committed, "committed")
        ) {
            std::process::exit(73);
        }
    })
    .unwrap();
}
#[test]
fn process_interruptions() {
    for (kind, stage) in [
        ("move", "logged"),
        ("move", "moved"),
        ("delete", "logged"),
        ("delete", "moved"),
        ("restore", "logged"),
        ("restore", "moved"),
        ("case", "intermediate"),
    ] {
        let t = setup();
        let root = t.path().join("库");
        let before = inventory(&root.join("项目")).unwrap();
        if kind == "restore" {
            run(&mut load(t.path()), Kind::Delete, "项目", "", "").unwrap();
        }
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "library::operations::tests::worker"])
            .env("OMV_OPERATION_CHILD", t.path())
            .env("OMV_OPERATION_KIND", kind)
            .env("OMV_OPERATION_STEP", stage)
            .output()
            .unwrap();
        assert_eq!(child.status.code(), Some(73), "{kind} {stage} {child:?}");
        let s = load(t.path());
        let log = &s.registry.entries[0].changes;
        let trash =
            (kind == "delete" && stage == "moved") || (kind == "restore" && stage == "logged");
        assert_eq!(log.trash.len(), usize::from(trash));
        let path = if trash {
            physical(&root, &log.trash[0].payload())
        } else if kind == "move" && stage == "moved" {
            root.join("归档/项目")
        } else {
            root.join("项目")
        };
        assert_eq!(inventory(&path).unwrap(), before);
        assert_eq!(path == root.join("项目"), root.join("项目").exists());
        assert!(!log.pending());
    }
}

#[test]
fn checked_member_rejects_substitution_and_retries_own_commit() {
    let t = setup();
    let mut state = load(t.path());
    let scan = state.active.as_ref().unwrap();
    let epoch = scan.epoch.clone();
    let id = scan.nodes.iter().find(|n| !n.directory).unwrap().id.clone();
    let doc = members::open(&mut state, &epoch, &id).unwrap();
    let file = t.path().join("库/项目/一/Test.md");
    let catalog = t.path().join("private/v/catalog.json");
    let save = |state: &mut StateData, text: &str| {
        members::execute(
            state,
            &epoch,
            members::Request::SaveDocument {
                node: id.clone(),
                handle: doc.handle.clone(),
                text: text.into(),
            },
        )
    };
    fs::rename(&catalog, catalog.with_extension("bak")).unwrap();
    fs::create_dir(&catalog).unwrap();
    assert!(save(&mut state, "已提交").is_err());
    let receipt = storage::read(&file).unwrap();
    assert_eq!(receipt.1, "已提交");
    fs::remove_dir(&catalog).unwrap();
    save(&mut state, "已提交").unwrap();
    assert_eq!(storage::read(&file).unwrap(), receipt);
    fs::rename(&file, file.with_extension("old")).unwrap();
    // Identity must be checked before decoding even an invalid replacement.
    fs::write(&file, [0xff, 0xfe]).unwrap();
    assert!(save(&mut state, "不可写入").unwrap_err().contains("替换"));
    assert_eq!(fs::read(&file).unwrap(), [0xff, 0xfe]);
}

#[test]
fn rejected_subtrees_and_stale_directory_preview() {
    let t = setup();
    let mut s = load(t.path());
    let root = t.path().join("库");
    let change = plan(&s, Kind::Move, "项目", "归档", "项目").unwrap();
    fs::write(root.join("项目/一/data.bin"), "新内容").unwrap();
    assert!(apply(&mut s, change, |_| {}).is_err());
    assert_eq!(
        fs::read_to_string(root.join("项目/一/data.bin")).unwrap(),
        "新内容"
    );
    fs::create_dir(root.join("项目/_resources")).unwrap();
    assert!(plan(&s, Kind::Delete, "项目", "", "").is_err());
    assert!(!root.join(".omv").exists());
}

const HOME:&str="\u{feff}[周报](项目/一/Test.md#结论 \"标题\")\r\n\n[引用][a]\n\n[a]: <项目/一/Test.md#结论>\r\n\n`[代码](项目/一/Test.md)`\n\n~~~\n[代码](项目/一/Test.md)\n~~~\n";
const REPORT:&str="## 结论\r\n\n![图](../../_attachments/图%20%281%29.png)\n\n[内部](内.md) [页内](#结论) [网页](https://example.invalid/)\n\n文字[^1]\n\n[^1]: 内容\r\n\r\n末段";
fn linked() -> tempfile::TempDir {
    let t = setup();
    let root = t.path().join("库");
    fs::create_dir(root.join("_attachments")).unwrap();
    fs::write(root.join("_attachments/图 (1).png"), "bytes").unwrap();
    fs::write(root.join("首页.md"), HOME).unwrap();
    fs::write(root.join("项目/一/Test.md"), REPORT).unwrap();
    fs::write(root.join("项目/一/内.md"), "[周报](Test.md)").unwrap();
    t
}

fn check_links_after(root: &Path) {
    assert_eq!(
        fs::read_to_string(root.join("首页.md")).unwrap(),
        HOME.replacen("项目/", "归档/项目/", 2)
    );
    assert_eq!(
        fs::read_to_string(root.join("归档/项目/一/Test.md")).unwrap(),
        REPORT.replace("../../", "../../../")
    );
    assert_eq!(
        fs::read_to_string(root.join("归档/项目/一/内.md")).unwrap(),
        "[周报](Test.md)"
    );
}
fn moving(s: &StateData) -> Plan {
    plan(s, Kind::Move, "项目", "归档", "项目").unwrap()
}

#[test]
fn subtree_exact_ranges_and_interrupted_repair() {
    for stage in ["moved", "patched", "committed"] {
        let t = linked();
        let s = load(t.path());
        let p = moving(&s);
        assert!(
            p.preview.impact.issues.is_empty(),
            "{:?}",
            p.preview.impact.issues
        );
        assert_eq!(p.preview.impact.patches.len(), 2);
        drop(s);
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "library::operations::tests::worker"])
            .env("OMV_OPERATION_CHILD", t.path())
            .env("OMV_OPERATION_KIND", "move")
            .env("OMV_OPERATION_STEP", stage)
            .output()
            .unwrap();
        assert_eq!(child.status.code(), Some(73), "{stage} {child:?}");
        let s = load(t.path());
        assert!(!s.registry.entries[0].changes.pending());
        check_links_after(&t.path().join("库"));
    }
}
#[test]
fn reject_stale_and_divergent_repair() {
    for target in ["首页.md", "_attachments/图 (1).png", "归档/项目"] {
        let t = linked();
        let mut s = load(t.path());
        let p = moving(&s);
        let file = t.path().join("库").join(target);
        if file.exists() {
            fs::rename(&file, file.with_extension("bak")).unwrap();
        }
        fs::write(&file, "外部").unwrap();
        assert!(apply(&mut s, p, |_| {}).is_err());
        assert!(t.path().join("库/项目").exists());
        assert_eq!(fs::read_to_string(file).unwrap(), "外部");
    }
    let t = linked();
    let mut s = load(t.path());
    let p = moving(&s);
    let home = t.path().join("库/首页.md");
    assert!(apply(&mut s, p, |step| if step == Step::Patched {
        fs::write(&home, "外部").unwrap();
    })
    .is_err());
    let key = s.registry.entries[0].key.clone();
    assert!(recover(&mut s, &key).is_err());
    assert!(s.registry.entries[0].changes.pending());
    assert_eq!(fs::read_to_string(home).unwrap(), "外部");
}
#[test]
fn require_consent_and_durable_backup() {
    let t = linked();
    let mut s = load(t.path());
    let p = moving(&s);
    let log = t.path().join("private/workspaces.json");
    fs::rename(&log, log.with_extension("bak")).unwrap();
    fs::create_dir(&log).unwrap();
    assert!(apply(&mut s, p, |_| {}).is_err());
    assert!(t.path().join("库/项目").exists());
    let t = linked();
    fs::write(
        t.path().join("库/未知.md"),
        "<img src=\"a\">\n\n[id](:/unknown)",
    )
    .unwrap();
    fs::write(t.path().join("库/不可读.md"), [255, 255]).unwrap();
    let mut s = load(t.path());
    let p = moving(&s);
    let issues = p.preview.impact.issues.join("\n");
    for k in ["HTML", "unknown", "不可读"] {
        assert!(issues.contains(k), "{issues}");
    }
    assert!(apply(&mut s, p, |_| {}).is_err());
    let p = moving(&s);
    execute(&mut s, p, true, |_| {}).unwrap();
    assert_eq!(
        fs::read_to_string(t.path().join("库/首页.md")).unwrap(),
        HOME
    );
}

#[test]
fn restore_rebuilds_references_without_touching_shared_resources() {
    let t = linked();
    let mut s = load(t.path());
    let p = plan(&s, Kind::Delete, "项目", "", "").unwrap();
    assert!(p
        .preview
        .impact
        .issues
        .iter()
        .any(|i| i.contains("首页.md")));
    execute(&mut s, p, true, |_| {}).unwrap();
    let root = t.path().join("库");
    assert_eq!(fs::read_to_string(root.join("首页.md")).unwrap(), HOME);
    drop(s);
    let mut s = load(t.path());
    run(&mut s, Kind::Restore, "", "归档", "项目").unwrap();
    check_links_after(&root);
    assert_eq!(
        fs::read_to_string(root.join("_attachments/图 (1).png")).unwrap(),
        "bytes"
    );
}

#[test]
fn readonly_reference_prevents_move_before_logging() {
    let t = linked();
    let home = t.path().join("库/首页.md");
    let original = fs::metadata(&home).unwrap().permissions();
    let mut permissions = original.clone();
    permissions.set_readonly(true);
    fs::set_permissions(&home, permissions).unwrap();
    let mut s = load(t.path());
    let p = moving(&s);
    let result = apply(&mut s, p, |_| panic!("unexpected write"));
    fs::set_permissions(&home, original).unwrap();
    assert!(result.is_err());
    assert!(t.path().join("库/项目").exists());
    assert_eq!(fs::read_to_string(home).unwrap(), HOME);
}

#[test]
fn prevent_silent_binding_of_missing_links() {
    let t = linked();
    let path = t.path().join("库/缺失.md");
    let text = "[旧](项目/一/空缺.md) [新](归档/项目/一/Test.md)";
    fs::write(&path, text).unwrap();
    let mut state = load(t.path());
    let change = moving(&state);
    let issues = change.preview.impact.issues.join("\n");
    assert!(
        issues.contains("原目录内目标缺失") && issues.contains("目标位置已有引用"),
        "{issues}"
    );
    assert!(apply(&mut state, change, |_| panic!()).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), text);
    assert!(t.path().join("库/项目/一/Test.md").exists());
}

#[test]
fn wiki_and_markdown_move_together() {
    let t = setup();
    let root = t.path().join("库");
    let src = root.join("首页.md");
    fs::write(
        &src,
        "\u{feff}[[项目/一/Test#标题|甲]]\r\n\r\n[甲](项目/一/Test.md) [[Test]] `[[项目/一/Test]]`",
    )
    .unwrap();
    fs::write(root.join("项目/一/Test.md"), "## 标题").unwrap();
    let mut s = load(t.path());
    let p = plan(&s, Kind::Move, "项目/一/Test.md", "归档", "Test.md").unwrap();
    assert_eq!(p.preview.impact.changes.len(), 2);
    apply(&mut s, p, |_| {}).unwrap();
    assert_eq!(
        fs::read_to_string(src).unwrap(),
        "\u{feff}[[归档/Test#标题|甲]]\r\n\r\n[甲](归档/Test.md) [[Test]] `[[项目/一/Test]]`"
    );
}
#[test]
fn repair_shared_destination_requires_fresh_snapshot() {
    let t = setup();
    let root = t.path().join("库");
    let src = root.join("首页.md");
    let original = "\u{feff}[甲][r] [乙][r]\r\n\r\n[r]: old.md \"原题\"";
    fs::write(&src, original).unwrap();
    let mut s = load(t.path());
    let scan = s.active.as_ref().unwrap();
    let id = |path: &str| {
        scan.nodes
            .iter()
            .find(|n| n.path == path)
            .unwrap()
            .id
            .clone()
    };
    let change = Change {
        kind: Kind::Repair,
        source: id("首页.md"),
        parent: String::new(),
        name: String::new(),
        selection: Some(citations::Selection {
            target: id("项目/一/Test.md"),
            heading: String::new(),
            ordinal: 1,
            digest: vault::digest(original),
        }),
    };
    let p = Plan {
        preview: preview(scan, &change, token()).unwrap(),
        epoch: scan.epoch.clone(),
        change: change.clone(),
    };
    assert_eq!(p.preview.impact.changes.len(), 1);
    let valid = Plan {
        preview: preview(scan, &change, token()).unwrap(),
        epoch: scan.epoch.clone(),
        change,
    };
    fs::write(&src, "第三方").unwrap();
    assert!(apply(&mut s, p, |_| {}).is_err());
    assert_eq!(fs::read_to_string(&src).unwrap(), "第三方");
    fs::write(&src, original).unwrap();
    apply(&mut s, valid, |_| {}).unwrap();
    assert_eq!(
        fs::read_to_string(&src).unwrap(),
        "\u{feff}[甲][r] [乙][r]\r\n\r\n[r]: 项目/一/Test.md \"原题\""
    );
}

#[test]
fn wiki_journal_survives_each_interruption_and_repeated_recovery() {
    for stage in ["logged", "moved", "patched", "committed"] {
        let t = linked();
        let root = t.path().join("库");
        let entry = root.join("互引.md");
        let original = "\u{feff}[[项目/一/Test#结论|查阅]]\r\n\r\n[[Test]]";
        fs::write(&entry, original).unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "library::operations::tests::worker"])
            .env("OMV_OPERATION_CHILD", t.path())
            .env("OMV_OPERATION_KIND", "move")
            .env("OMV_OPERATION_STEP", stage)
            .output()
            .unwrap();
        assert_eq!(child.status.code(), Some(73), "{stage} {child:?}");
        let s = load(t.path());
        assert!(!s.registry.entries[0].changes.pending());
        let saved = fs::read_to_string(&entry).unwrap();
        if stage == "logged" {
            assert_eq!(saved, original);
            assert_eq!(fs::read_to_string(root.join("首页.md")).unwrap(), HOME);
        } else {
            check_links_after(&root);
            assert_eq!(saved, original.replace("项目/", "归档/项目/"));
        }
        let files = || {
            ["项目", "归档", "互引.md", "首页.md", "_attachments"]
                .iter()
                .map(|name| root.join(name))
                .filter(|p| p.exists())
                .map(|p| inventory(&p).unwrap())
                .collect::<Vec<_>>()
        };
        let before = files();
        drop(s);
        drop(load(t.path()));
        assert_eq!(files(), before);
    }
}
#[test]
fn short_wiki_is_disambiguated_only_when_necessary() {
    let t = setup();
    let root = t.path().join("库");
    fs::write(root.join("首页.md"), "[[Test|访问]] [[Test.md]]").unwrap();
    fs::write(root.join("归档/第二.md"), "另一份").unwrap();
    let mut state = load(t.path());
    let change = plan(&state, Kind::Rename, "归档/第二.md", "归档", "Test.md").unwrap();
    assert_eq!(change.preview.impact.changes.len(), 2);
    apply(&mut state, change, |_| {}).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("首页.md")).unwrap(),
        "[[项目/一/Test|访问]] [[项目/一/Test.md]]"
    );
}

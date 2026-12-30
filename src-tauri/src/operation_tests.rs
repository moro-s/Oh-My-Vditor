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

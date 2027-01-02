use super::*;
use std::io::Read;

#[test]
#[ignore]
fn je_official_exchange() {
    let root = std::env::current_dir().unwrap();
    assert!(root
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("je-"));
    let mut password = Zeroizing::new(String::new());
    std::io::stdin().read_to_string(&mut password).unwrap();
    assert_eq!(password.len(), 64);
    let a = root.join("A-exchange");
    let files = disk::read(&a).unwrap();
    let before = disk::digest(&files);
    let plan = Plan::load(&files, false, &password).unwrap();
    assert_eq!(plan.warnings.len(), 1);
    assert_eq!(plan.items.len(), 15);
    assert_eq!(plan.blobs.len(), 5);
    assert_eq!(plan.keys.len(), 2);
    assert!(is_exchange(&a));
    let empty = |name: &str| {
        let target = root.join(name);
        fs::create_dir(&target).unwrap();
        target
    };
    let dest = empty("import");
    assert!(fs::read_dir(&dest).unwrap().next().is_none());
    let local = plan.render(&files, "").unwrap();
    let b = disk::publish(&a, &dest, false, &local, |_| Ok(())).unwrap();
    assert!(!is_exchange(&b));
    let mut changed = None;
    for (id, item) in &plan.items {
        if item.kind == 1 {
            let path = b.join(&item.path);
            let text = fs::read_to_string(&path).unwrap();
            if item.tags.len() == 2 {
                assert!(
                    text.contains("虚构正文")
                        && text.contains("[失效](:/")
                        && text.contains("_resources/")
                );
                fs::write(&path, format!("{text}\n\n本机追加 ✅")).unwrap();
                changed = Some(id.clone());
            }
        }
    }
    let changed = changed.unwrap();
    let source = disk::read(&b).unwrap();
    let output = Plan::load(&source, true, &password).unwrap();
    let chosen = output
        .keys
        .keys()
        .find(|k| k.as_str() != output.info.active["value"])
        .unwrap();
    let encrypted = output.render(&source, chosen).unwrap();
    assert!(encrypted
        .values()
        .all(|data| !String::from_utf8_lossy(data).contains("本机追加")));
    let c = disk::publish(&b, &empty("export"), true, &encrypted, |_| Ok(())).unwrap();
    let back = Plan::load(&disk::read(&c).unwrap(), false, &password).unwrap();
    assert_eq!(back.info.active["value"], chosen.as_str());
    for (name, data) in &encrypted {
        if name.ends_with(".md") || name.starts_with(".resource/") {
            let v = std::str::from_utf8(data)
                .unwrap()
                .split("JED01")
                .nth(1)
                .unwrap();
            assert_eq!(&v[8..40], chosen);
        }
    }
    assert!(plan.blobs == back.blobs);
    assert_eq!(disk::digest(&disk::read(&a).unwrap()), before);
    assert_eq!(
        disk::digest(&disk::read(&b).unwrap()),
        disk::digest(&source)
    );
    fs::write(root.join("edited"), changed).unwrap();
    println!("JE05–08 import, links, tags, modified copy, active key switch and re-open OK");
}

#[test]
#[ignore]
fn je_desktop_worker() {
    let id = uuid::Uuid::parse_str(&std::env::var("OMV_TEST_PROFILE").unwrap()).unwrap();
    assert!(std::env::temp_dir()
        .join(format!("omv-test-{id}/workspaces.json"))
        .is_file());
    crate::main();
}

#[test]
fn je_local_format() {
    let mut input = Files::from([("普通.md".into(), b"markdown".to_vec())]);
    assert_eq!(check_manifest(&input, false).err(), Some(ORDINARY));
    let id = "b".repeat(32);
    let mut info = json!({"version":3,"e2ee":{"value":true},"masterKeys":[{"id":id,"content":"invalid","created_time":1,"updated_time":1,"encryption_method":8}],"activeMasterKeyId":{"value":id}});
    input.insert("info.json".into(), info.to_string().into_bytes());
    assert!(check_manifest(&input, false).is_err());
    input.remove("普通.md");
    assert!(check_manifest(&input, false).is_ok());
    for (k, v) in [
        ("masterKeys", json!([])),
        ("activeMasterKeyId", json!({"value":"bad"})),
        ("version", json!(99)),
        ("e2ee", json!({"value":false})),
    ] {
        let saved = info[k].take();
        info[k] = v;
        assert!(Info::read(info.to_string().as_bytes()).is_err());
        info[k] = saved;
    }
    let key = Zeroizing::new("fixture".to_owned());
    let mut encrypted = native::encrypt(b"synthetic", true, &id, &key).unwrap();
    assert!(native::decrypt(&encrypted, true, &Keys::new()).is_err());
    let keys = Keys::from([(id, key)]);
    assert!(native::decrypt(&encrypted, false, &keys).is_err());
    let at = encrypted.len() - 10;
    encrypted[at] = if encrypted[at] == b'A' { b'B' } else { b'A' };
    assert!(native::decrypt(&encrypted, true, &keys).is_err());
    encrypted.truncate(48);
    assert!(native::decrypt(&encrypted, true, &keys).is_err());
    assert!(serde_json::from_value::<ui::Request>(
        json!({"action":"preview","export":false,"path":"D:/user"})
    )
    .is_err());
    assert!(serde_json::from_value::<ui::Request>(
        json!({"action":"preview","export":false,"password":"no"})
    )
    .is_err());
}

#[test]
fn je_local_io() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let source = root.join("source");
    fs::create_dir(&source).unwrap();
    let files = Files::from([
        ("folder/test.md".into(), b"synthetic".to_vec()),
        ("other.md".into(), vec![1]),
    ]);
    assert!(disk::require_space(101, 100).is_err());
    for export in [true, false] {
        let dest = root.join(export.to_string());
        fs::create_dir(&dest).unwrap();
        assert!(disk::publish(&source, &source, export, &files, |_| Ok(())).is_err());
        for stop in [0, 1, 2] {
            assert_eq!(
                disk::publish(&source, &dest, export, &files, |i| if i == stop {
                    Err("interrupted")
                } else {
                    Ok(())
                })
                .unwrap_err(),
                "interrupted"
            );
            assert_eq!(fs::read_dir(&dest).unwrap().count(), 0);
        }
        let target = disk::publish(&source, &dest, export, &files, |_| Ok(())).unwrap();
        assert_eq!(disk::read(&target).unwrap(), files);
        assert!(disk::publish(&source, &dest, export, &files, |_| Ok(())).is_err());
        assert_eq!(disk::read(&target).unwrap(), files);
    }
    fs::write(source.join("original"), b"sentinel").unwrap();
    fs::hard_link(source.join("original"), source.join("reference")).unwrap();
    assert!(disk::read(&source).is_err());
}

#[test]
fn je_local_sync_boundary() {
    use crate::library::sync::{
        manifest::{Manifest, Paths},
        scope::Root,
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_owned();
    let root = Root {
        id: storage::directory(&path).unwrap().id.clone(),
        path: path.clone(),
    };
    fs::write(path.join("ordinary.md"), "离线迁移").unwrap();
    assert!(Manifest::scan(&root, &Paths::new(), &Paths::new()).is_ok());
    fs::write(path.join("info.json"), r#"{"masterKeys":[]}"#).unwrap();
    assert!(matches!(
        Manifest::scan(&root, &Paths::new(), &Paths::new()),
        Err("joplin")
    ));
    assert!(marker("snapshot/.resource/test"));
    assert!(marker(".SYNC/version.txt"));
    assert!(!marker("资料/_resources/file.png"));
    assert_eq!(
        fs::read_to_string(path.join("ordinary.md")).unwrap(),
        "离线迁移"
    );
}

#[test]
fn je_local_process_exit() {
    const WORK: &str = "OMV_JE_CRASH_ROOT";
    if let Ok(path) = std::env::var(WORK) {
        let src = Path::new(&path);
        assert!(src.starts_with(std::env::temp_dir()));
        assert!(src
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("je-crash-"));
        let files = Files::from([("a.md".into(), b"test".to_vec()), ("b.md".into(), vec![2])]);
        let _ = disk::publish(
            &src.join("source"),
            &src.join("dest"),
            std::env::var_os("OMV_JE_EXPORT").is_some(),
            &files,
            |i| {
                if i == 1 {
                    std::process::exit(73);
                }
                Ok(())
            },
        );
        panic!("child never reached controlled exit");
    }
    for export in [false, true] {
        let dir = tempfile::Builder::new()
            .prefix("je-crash-")
            .tempdir()
            .unwrap();
        let source = dir.path().join("source");
        let dest = dir.path().join("dest");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&dest).unwrap();
        let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
        cmd.env(WORK, dir.path())
            .env_remove("OMV_JE_EXPORT")
            .arg("je_local_process_exit");
        if export {
            cmd.env("OMV_JE_EXPORT", "1");
        }
        assert_eq!(cmd.status().unwrap().code(), Some(73));
        let residue = fs::read_dir(&dest).unwrap().next().unwrap().unwrap().path();
        assert!(residue
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .ends_with(".tmp"));
        assert_eq!(fs::metadata(residue.join(".incomplete")).unwrap().len(), 36);
        assert!(disk::publish(&source, &dest, export, &Files::new(), |_| Ok(())).is_err());
        fs::rename(residue, dir.path().join("quarantine")).unwrap();
        let new = Files::from([("a.md".into(), b"test".to_vec()), ("b.md".into(), vec![2])]);
        let out = disk::publish(&source, &dest, export, &new, |_| Ok(())).unwrap();
        assert_eq!(disk::read(&out).unwrap(), new);
    }
}

#[test]
#[ignore]
fn je_mixed_keys() {
    let root = std::env::current_dir().unwrap();
    assert!(root
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("je-"));
    let mut password = Zeroizing::new(String::new());
    std::io::stdin().read_to_string(&mut password).unwrap();
    assert_eq!(password.len(), 64);
    let source = root.join("A-exchange");
    let old = disk::read(&source).unwrap();
    let plan = Plan::load(&old, false, &password).unwrap();
    let local = plan.render(&old, "").unwrap();
    let local = local
        .into_iter()
        .filter(|(k, _)| !k.ends_with('/'))
        .collect();
    let copy = Plan::load(&local, true, &password).unwrap();
    let next = copy
        .keys
        .keys()
        .find(|k| k.as_str() != copy.info.active["value"])
        .unwrap();
    let mut mixed = copy.render(&local, next).unwrap();
    // Model a historical object still encrypted by the previous active key.
    for (id, item) in &plan.items {
        if item.kind == 1 && item.tags.is_empty() || item.kind == 4 {
            let name = format!("{id}.md");
            mixed.insert(name.clone(), old[&name].clone());
            if item.kind == 4 {
                let path = format!(".resource/{id}");
                mixed.insert(path.clone(), old[&path].clone());
            }
        }
    }
    let key_ids = mixed
        .values()
        .filter_map(|bytes| {
            std::str::from_utf8(bytes)
                .ok()?
                .split_once("JED01")?
                .1
                .get(8..40)
        })
        .collect::<BTreeSet<_>>();
    assert_eq!(key_ids.len(), 2);
    let reopened = Plan::load(&mixed, false, &password).unwrap();
    assert_eq!(reopened.notes, plan.notes);
    assert!(reopened.blobs == plan.blobs);
    let target = root.join("mixed");
    fs::create_dir(&target).unwrap();
    disk::publish(&source, &target, true, &mixed, |_| Ok(())).unwrap();
    assert_eq!(
        disk::digest(&disk::read(&source).unwrap()),
        disk::digest(&old)
    );
    println!("JE08 mixed encrypted items and historical resources OK");
}

#[test]
fn je_local_selection_limits() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    fs::write(root.join("ordinary.md"), b"untouched").unwrap();
    assert_eq!(disk::check_source(root, false), Err(ORDINARY));
    fs::write(root.join("info.json"), b"{}").unwrap();
    disk::check_source(root, false).unwrap();
    assert!(disk::check_source(root, true).is_err());
    fs::create_dir(root.join(".omv-joplin")).unwrap();
    fs::write(root.join(".omv-joplin/info.json"), b"{}").unwrap();
    disk::check_source(root, true).unwrap();
    let mut output: Files = (0..4999).map(|n| (format!("test/{n}"), vec![])).collect();
    disk::check_output(&output).unwrap();
    output.insert("another".into(), vec![]);
    assert_eq!(disk::check_output(&output), Err(LIMIT));
    output.clear();
    output.insert(".omv-joplin/info.json".into(), vec![0; 1024 * 1024 + 1]);
    assert_eq!(disk::check_output(&output), Err(LIMIT));
}

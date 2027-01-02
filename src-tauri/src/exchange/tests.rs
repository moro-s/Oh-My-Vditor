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

// Remove only our temporary logical drive during the write. This does not
// unmount any volume or simulate exhaustion of a physical device.
#[test]
#[ignore]
fn je_drive_loss() {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        DefineDosDeviceW, QueryDosDeviceW, DDD_EXACT_MATCH_ON_REMOVE, DDD_NO_BROADCAST_SYSTEM,
        DDD_REMOVE_DEFINITION,
    };
    struct Alias {
        name: Vec<u16>,
        target: Vec<u16>,
    }
    impl Drop for Alias {
        fn drop(&mut self) {
            // SAFETY: both strings are live and NUL terminated. Only remove the
            // exact mapping that we created, even if another mapping appeared.
            let ok = unsafe {
                DefineDosDeviceW(
                    DDD_EXACT_MATCH_ON_REMOVE | DDD_REMOVE_DEFINITION | DDD_NO_BROADCAST_SYSTEM,
                    self.name.as_ptr(),
                    self.target.as_ptr(),
                )
            };
            assert_ne!(ok, 0, "failed to remove fixture alias");
        }
    }
    let tmp = tempfile::Builder::new()
        .prefix("je-drive-")
        .tempdir()
        .unwrap();
    let root = tmp.path();
    let source = root.join("source");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("sentinel"), b"unchanged").unwrap();
    let mount = |parent: &Path| {
        let target: Vec<_> = parent.as_os_str().encode_wide().chain([0]).collect();
        for letter in (b'G'..=b'Z').rev() {
            let name = vec![letter as u16, 58, 0];
            let mut buf = [0u16; 1024];
            // SAFETY: the name is NUL terminated and buf has 1024 code units.
            let used = unsafe { QueryDosDeviceW(name.as_ptr(), buf.as_mut_ptr(), 1024) };
            if used != 0 || std::io::Error::last_os_error().raw_os_error() != Some(2) {
                continue;
            }
            // SAFETY: both paths are valid NUL terminated UTF-16 strings.
            let ok = unsafe {
                DefineDosDeviceW(DDD_NO_BROADCAST_SYSTEM, name.as_ptr(), target.as_ptr())
            };
            assert_ne!(ok, 0);
            let alias = Alias { name, target };
            let drive = PathBuf::from(format!("{}:\\", char::from(letter)));
            assert_eq!(
                storage::directory(parent).unwrap().id,
                storage::directory(&drive).unwrap().id
            );
            return (drive, alias);
        }
        panic!("no free drive for fixture");
    };
    for export in [false, true] {
        let parent = root.join(export.to_string());
        let dest = parent.join("empty");
        fs::create_dir_all(&dest).unwrap();
        let (drive, alias) = mount(&parent);
        let mut alias = Some(alias);
        let files = Files::from([
            ("a.md".into(), b"fixture".to_vec()),
            ("b.md".into(), vec![7; 1024]),
        ]);
        let result = disk::publish(&source, &drive.join("empty"), export, &files, |i| {
            if i == 1 {
                drop(alias.take());
            }
            Ok(())
        });
        assert!(alias.is_none());
        assert!(result.is_err());
        let staged = fs::read_dir(&dest).unwrap().next().unwrap().unwrap().path();
        assert!(staged.join(".incomplete").is_file());
        assert!(staged.join("a.md").is_file());
        assert!(!staged.join("b.md").exists());
        fs::rename(staged, parent.join("isolated")).unwrap();
        let (drive, _alias) = mount(&parent);
        let published =
            disk::publish(&source, &drive.join("empty"), export, &files, |_| Ok(())).unwrap();
        assert_eq!(disk::read(&published).unwrap(), files);
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 1);
        assert_eq!(fs::read(source.join("sentinel")).unwrap(), b"unchanged");
    }
}

// A separate elevated helper owns only the disposable VHDX. Application I/O
// stays in the normal Windows session. No drive or paths are supplied by IPC.
#[test]
#[ignore]
fn je_virtual_volume() {
    use std::time::{Duration, Instant};
    let id = uuid::Uuid::new_v4().to_string();
    let base = std::env::temp_dir().join(format!("je09-{id}"));
    fs::create_dir(&base).unwrap();
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/joplin/volume.ps1");
    assert!(script.is_file());
    let mut helper=std::process::Command::new("pwsh.exe")
        .args(["-NoProfile","-NonInteractive","-Command",r#"$ErrorActionPreference='Stop'; $h=Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -ArgumentList @('-NoProfile','-NonInteractive','-File',('"'+$env:OMV_JE_HELPER+'"'),'-Run',$env:OMV_JE_RUN) -Verb RunAs -WindowStyle Hidden -PassThru -Wait; exit $h.ExitCode"#])
        .env("OMV_JE_HELPER",script).env("OMV_JE_RUN",&id).spawn().unwrap();
    struct Signal(PathBuf);
    impl Drop for Signal {
        fn drop(&mut self) {
            let _ = fs::File::create_new(self.0.join("stop"));
        }
    }
    let stop = Signal(base.clone());
    let wait = |name: String| {
        let start = Instant::now();
        loop {
            if let Ok(e) = fs::read_to_string(base.join("error")) {
                panic!("VHD error {e}");
            }
            if let Ok(v) = fs::read_to_string(base.join(&name)) {
                if !v.is_empty() {
                    return v;
                }
            }
            assert!(
                start.elapsed() < Duration::from_secs(180),
                "VHD timeout {name}"
            );
            std::thread::sleep(Duration::from_millis(150));
        }
    };
    let volume = |i: usize| {
        let letter = wait(format!("ready-{i}"));
        assert!(letter.len() == 1 && letter.as_bytes()[0].is_ascii_uppercase());
        let dir = PathBuf::from(format!(r"{letter}:\je09-{id}"));
        assert_eq!(fs::read_to_string(dir.join("nonce")).unwrap(), id);
        dir
    };
    let signal = |s: String| {
        fs::File::create_new(base.join(s)).unwrap();
    };
    let source = base.join("source");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("original"), b"safe").unwrap();
    println!("JE09 waiting for UAC");
    while !base.join("ready-0").exists() && !base.join("error").exists() {
        assert!(
            helper.try_wait().unwrap().is_none(),
            "VHD helper unavailable"
        );
        std::thread::sleep(Duration::from_millis(150));
    }
    let mut drive = volume(0);
    for (i, export) in [false, true].into_iter().enumerate() {
        let dest = drive.join(format!("output-{i}"));
        fs::create_dir(&dest).unwrap();
        let large = Files::from([
            ("_resources/one".into(), vec![1; 56 << 20]),
            ("_resources/two".into(), vec![2; 56 << 20]),
        ]);
        assert_eq!(
            disk::publish(&source, &dest, export, &large, |_| Ok(())).unwrap_err(),
            "目标磁盘可用空间不足"
        );
        drop(large);
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 0);
        println!("JE09 volume free space refused oversized output {i}");
        let small = Files::from([
            ("a.md".into(), b"one".to_vec()),
            ("b.md".into(), b"two".to_vec()),
        ]);
        let result = disk::publish(&source, &dest, export, &small, |n| {
            if n == 1 {
                signal(format!("cut-{i}"));
                wait(format!("detached-{i}"));
                assert!(!dest.exists());
            }
            Ok(())
        });
        assert!(result.is_err());
        signal(format!("retry-{i}"));
        drive = volume(i + 1);
        let dest = drive.join(format!("output-{i}"));
        let entries = fs::read_dir(&dest)
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(entries.len(), 1);
        let residue = entries[0].path();
        assert!(residue.join(".incomplete").is_file());
        assert!(residue.join("a.md").is_file());
        assert!(!residue.join("b.md").exists());
        fs::rename(residue, drive.join(format!("quarantine-{i}"))).unwrap();
        let out = disk::publish(&source, &dest, export, &small, |_| Ok(())).unwrap();
        assert_eq!(disk::read(&out).unwrap(), small);
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 1);
        assert_eq!(fs::read(source.join("original")).unwrap(), b"safe");
        println!("JE09 detach, remount and recovery passed {i}");
    }
    signal("done".into());
    assert!(helper.wait().unwrap().success());
    wait("finished".into());
    drop(stop);
    fs::remove_file(source.join("original")).unwrap();
    fs::remove_dir(source).unwrap();
    for entry in fs::read_dir(&base).unwrap() {
        fs::remove_file(entry.unwrap().path()).unwrap();
    }
    fs::remove_dir(base).unwrap();
}

use super::*;

// Exercise the same shell call as PDF/TXT without changing the operator's
// file associations. No new type is accepted by the application's open().
#[test]
#[ignore = "interactive Windows shell check on an isolated plain-text file"]
fn shell_without_association() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp
        .path()
        .join(format!("无关联.omv{}", uuid::Uuid::new_v4().simple()));
    fs::write(&file, "普通附件").unwrap();
    let message = check_association(&file).unwrap_err();
    assert_eq!(launch(&file).unwrap_err(), message);
    assert_eq!(fs::read_to_string(&file).unwrap(), "普通附件");
    println!("{message}");
    assert!(message.contains("默认应用") && message.contains("重试"));
    for good in ["报告 (1).pdf", "文本.txt"] {
        check_association(Path::new(good)).unwrap();
    }
}

fn fixture() -> (tempfile::TempDir, Entry) {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("库");
    let private = t.path().join("private");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&private).unwrap();
    let mut s = StateData::new(private);
    s.register(&root, None).unwrap();
    (t, s.registry.entries.remove(0))
}
#[test]
fn interrupted_upload_and_concurrent_names() {
    let (_tmp, e) = fixture();
    let dir = e.path.join("_attachments");
    for name in ["../外部.txt", "C:foo.txt", "NUL.txt", "x.exe", "x.svg"] {
        assert!(start(&e, "n".into(), name.into(), 2).is_err());
    }
    assert!(start(&e, "n".into(), "图.png".into(), 129 * MIB).is_err());
    let upload = || start(&e, "n".into(), "文本 (1)#%.txt".into(), 2).unwrap();
    for stage in ["cancel", "partial", "sync", "link"] {
        let mut u = upload();
        u.append(b"a").unwrap();
        if stage == "cancel" {
            drop(u);
        } else {
            if stage != "partial" {
                u.append(b"b").unwrap();
            }
            assert!(u
                .finish("甲/n.md", |step| if stage == step {
                    Err(io(std::io::Error::from_raw_os_error(112)))
                } else {
                    Ok(())
                })
                .is_err());
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    }
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        for bytes in [b"aa", b"bb"] {
            let mut u = upload();
            let barrier = &barrier;
            let e = &e;
            scope.spawn(move || {
                u.append(bytes).unwrap();
                barrier.wait();
                let r = u.finish("甲/n.md", |_| Ok(())).unwrap();
                let href = r["href"].as_str().unwrap();
                assert!(href.starts_with("../_attachments/文本%20%281%29%23%25"));
                assert_eq!(
                    fs::read(physical(
                        &e.path,
                        &crate::names::target("甲/n.md", href).unwrap()
                    ))
                    .unwrap(),
                    bytes
                );
            });
        }
    });
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
}

#[test]
fn explicit_open_only() {
    let (_tmp, e) = fixture();
    for (name, bytes) in [
        ("文.txt", "普通附件"),
        ("文.pdf", "%PDF-1.4"),
        ("坏.pdf", "MZ"),
        ("坏.txt", "MZ"),
        ("坏.exe", "MZ"),
    ] {
        fs::write(e.path.join(name), bytes).unwrap();
    }
    for name in ["文.txt", "文.pdf"] {
        let text = format!("[文件]({name})");
        assert!(open(&e, "n.md", "", name, |_| panic!()).is_err());
        assert_eq!(
            open(&e, "n.md", &text, name, |_| Err("无关联".into())).unwrap_err(),
            "无关联"
        );
        open(&e, "n.md", &text, name, |file| {
            assert_eq!(file, e.path.join(name));
            Ok(())
        })
        .unwrap();
    }
    for name in [
        "坏.pdf",
        "坏.exe",
        "坏.txt",
        "file:///C:/test.txt",
        "../文.txt",
        "https://example.invalid/a.pdf",
        "javascript:alert(1)",
        "%2e%2e/文.txt",
    ] {
        assert!(open(&e, "n.md", &format!("[文件]({name})"), name, |_| panic!()).is_err());
    }
}

#[test]
fn preview_budgets() {
    let (_tmp, e) = fixture();
    let mut md = String::new();
    for i in 0..6 {
        let name = format!("{i}.png");
        let mut f = fs::File::create(e.path.join(&name)).unwrap();
        f.write_all(b"\x89PNG\r\n\x1a\n").unwrap();
        f.set_len((8 * MIB + usize::from(i == 0)) as u64).unwrap();
        md.push_str(&format!("![]({name})\n\n"));
    }
    let r = resources(&e.path, "n.md", &md);
    assert_eq!(r["images"].as_object().unwrap().len(), 4);
    assert!(r["images"]["0.png"].is_null() && r["images"]["5.png"].is_null());
    drop(r);
    fs::write(e.path.join("小.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    let md = "![](缺失.png)\n\n".repeat(511) + "![](小.png)\n\n![](1.png)";
    let r = resources(&e.path, "n.md", &md);
    assert!(r["images"]["小.png"].is_string() && r["images"]["1.png"].is_null());
    assert!(r["warnings"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .as_str()
        .unwrap()
        .contains("512"));
}

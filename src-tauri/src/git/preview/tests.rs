use super::*;
use crate::library::sync::manifest::{Content, Kind};
use oh_my_vditor::compare::{Action, Checkpoint};
use std::path::Path;

#[test]
fn git03_tickets() {
    let token = Uuid::new_v4();
    let mut input = Input {
        epoch: "A".into(),
        revision: Uuid::new_v4(),
        request: Uuid::new_v4(),
        command: Command::Verify { ticket: token },
    };
    let ticket = |at| {
        Some(Ticket {
            token,
            at,
            digest: "plan".into(),
            approved: Paths::new(),
            choices: Default::default(),
        })
    };
    let mut s = Session {
        epoch: input.epoch.clone(),
        revision: input.revision,
        request: input.request,
        ticket: ticket(Instant::now() - TTL),
    };
    assert_eq!(s.consume(&input, token).err(), Some("stale"));
    s.ticket = ticket(Instant::now());
    input.epoch = "B".into();
    assert_eq!(s.consume(&input, token).err(), Some("stale"));
    input.epoch = "A".into();
    assert_eq!(s.consume(&input, token).unwrap().digest, "plan");
    assert_eq!(s.consume(&input, token).err(), Some("stale"));
    for field in ["url", "path", "args", "password", "execute"] {
        let value = serde_json::json!({"epoch":"A","revision":input.revision,"request":input.request,"command":{"action":"compare",(field):true}});
        assert!(serde_json::from_value::<Input>(value).is_err());
    }
}
#[test]
fn git03_byte_comparison() {
    let value = |s: &str| Content {
        kind: Kind::Note,
        bytes: s.len() as u64,
        sha256: hash(s),
    };
    let file = "one.md";
    let decision = |base: Option<&str>, local: Option<&str>, remote: Option<&str>| {
        let make = |s: Option<&str>| s.map(|v| (file.into(), value(v))).into_iter().collect();
        let base = base
            .map(|s| (file.into(), Checkpoint::Present(value(s))))
            .into_iter()
            .collect();
        compare::plan(&base, inventory(&make(local)), inventory(&make(remote)))
            .unwrap()
            .steps
            .first()
            .map(|s| s.action)
    };
    assert_eq!(decision(None, Some("a"), None), Some(Action::Upload));
    assert_eq!(decision(None, None, Some("a")), Some(Action::Download));
    assert_eq!(
        decision(None, Some("a\r\n"), Some("a\n")),
        Some(Action::Conflict)
    );
    assert_eq!(
        decision(Some("a"), Some("a"), Some("b")),
        Some(Action::Download)
    );
    assert_eq!(
        decision(Some("a"), Some("b"), Some("a")),
        Some(Action::Upload)
    );
}
#[test]
fn git03_object_boundaries() {
    let db = Private::new("sha1").unwrap();
    let run = |args: &[&str], bytes: &[u8]| {
        String::from_utf8(db.run(args, bytes).unwrap())
            .unwrap()
            .trim()
            .to_owned()
    };
    let blob = run(&["hash-object", "-w", "--stdin"], b"note");
    let raw_tree = |lines: String| run(&["mktree", "--missing"], lines.as_bytes());
    let check = |tree: &str, names: &mut Names| {
        let header=format!("tree {tree}\nauthor Test <n@example.invalid> 1010101010 +0000\ncommitter Test <n@example.invalid> 1010101010 +0000\n\nsample\n");
        let commit = run(
            &["hash-object", "-t", "commit", "-w", "--stdin"],
            header.as_bytes(),
        );
        Tree::load(&db, Some(&commit), "sha1", names, true).err()
    };
    for (line, reason) in [
        (format!("120000 blob {blob}\tlink.md\n"), "link"),
        (
            format!("160000 commit {}\tchild\n", "b".repeat(40)),
            "submodule",
        ),
        (format!("100644 blob {blob}\tCON.md\n"), "path"),
        (
            format!("100644 blob {blob}\tA.md\n100644 blob {blob}\ta.md\n"),
            "collision",
        ),
        (
            format!("100644 blob {blob}\té.md\n100644 blob {blob}\te\u{301}.md\n"),
            "collision",
        ),
        (
            format!("100644 blob {}\tmissing.md\n", "b".repeat(40)),
            "objects",
        ),
        (
            format!("040000 tree {}\tmissing\n", "c".repeat(40)),
            "objects",
        ),
    ] {
        assert_eq!(check(&raw_tree(line), &mut Names::default()), Some(reason));
    }
    let mut names = Names::default();
    names.register("one.md/child.md", false).unwrap();
    assert_eq!(
        check(
            &raw_tree(format!("100644 blob {blob}\tone.md\n")),
            &mut names
        ),
        Some("collision")
    );
    let pointer = run(
        &["hash-object", "-w", "--stdin"],
        b"version https://git-lfs.github.com/spec/v1\n",
    );
    assert_eq!(
        check(
            &raw_tree(format!("100644 blob {pointer}\tbig.md\n")),
            &mut Names::default()
        ),
        Some("lfs")
    );
    assert_eq!(db.unpack(b"PACK"), Err("objects"));
}
fn file_tree(path: &Path) -> BTreeMap<String, String> {
    let mut files = BTreeMap::new();
    for e in fs::read_dir(path).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            files.extend(file_tree(&p))
        } else {
            files.insert(p.to_str().unwrap().into(), hash(fs::read(p).unwrap()));
        }
    }
    files
}
#[test]
fn git03_local_operations() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("work");
    fs::create_dir_all(path.join(".git/refs/heads")).unwrap();
    fs::create_dir_all(path.join(".git/objects")).unwrap();
    fs::write(path.join(".git/HEAD"), "ref: refs/heads/notes").unwrap();
    fs::write(
        path.join(".git/config"),
        "[remote \"origin\"]\nurl=https://example.invalid/notes.git\n",
    )
    .unwrap();
    let root = Root {
        id: storage::directory(&path).unwrap().id,
        path: path.clone(),
    };
    let repo = repository::inspect(&root).unwrap();
    let t = Target {
        fingerprint: repo.fingerprint,
        remote: "origin".into(),
        url: repo.remotes["origin"].clone(),
        reference: "refs/heads/notes".into(),
        format: "sha1".into(),
        account: "fixture".into(),
        author: "Tester".into(),
        email: "fixture@example.invalid".into(),
    };
    for (name, reason) in [
        ("index.lock", "locked"),
        ("MERGE_HEAD", "merge"),
        ("rebase-apply", "rebase"),
        ("rebase-merge", "rebase"),
        ("CHERRY_PICK_HEAD", "cherry"),
        ("sequencer", "cherry"),
        ("shallow", "unsupported"),
        ("info/sparse-checkout", "unsupported"),
    ] {
        let p = path.join(".git").join(name);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, "fixture").unwrap();
        let before = file_tree(&path);
        assert_eq!(
            local(&root, &t, &Paths::new(), &Paths::new()).err(),
            Some(reason)
        );
        assert_eq!(before, file_tree(&path));
        fs::remove_file(p).unwrap();
    }
    let parent = path.join("note");
    fs::create_dir(&parent).unwrap();
    fs::write(parent.join("doc.md"), "saved").unwrap();
    let before = local(&root, &t, &Paths::new(), &Paths::new())
        .unwrap()
        .stamp()
        .unwrap();
    let old = folder.path().join("old");
    fs::rename(&parent, &old).unwrap();
    fs::create_dir(&parent).unwrap();
    fs::rename(old.join("doc.md"), parent.join("doc.md")).unwrap();
    assert_ne!(
        before,
        local(&root, &t, &Paths::new(), &Paths::new())
            .unwrap()
            .stamp()
            .unwrap()
    );
    let sentinel = folder.path().join("sentinel");
    fs::hard_link(parent.join("doc.md"), &sentinel).unwrap();
    assert_eq!(
        local(&root, &t, &Paths::new(), &Paths::new()).err(),
        Some("unreadable")
    );
    assert_eq!(fs::read(sentinel).unwrap(), b"saved");
}

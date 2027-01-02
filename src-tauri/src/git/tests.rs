use super::*;
use crate::storage;
use std::fs;
const CONFIG: &str = "[remote \"origin\"]\nurl = https://example.invalid/notes.git\n";
fn fixture() -> (tempfile::TempDir, Root) {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("专用 库");
    let git = path.join(".git");
    for p in ["objects/info", "refs/heads"] {
        fs::create_dir_all(git.join(p)).unwrap()
    }
    fs::write(git.join("config"), CONFIG).unwrap();
    fs::write(git.join("HEAD"), "ref: refs/heads/notes\n").unwrap();
    let id = storage::directory(&path).unwrap().id;
    (temp, Root { path, id })
}
#[test]
fn git02_repository() {
    let (_temp, root) = fixture();
    let git = root.path.join(".git");
    let read = || repository::inspect(&root);
    let initial = read().unwrap();
    assert!(initial.unborn);
    for name in [
        "worktrees",
        "commondir",
        "gitdir",
        "shallow",
        "config.worktree",
        "modules",
        "objects/info/alternates",
        "info/sparse-checkout",
        "objects/pack/partial.promisor",
    ] {
        let path = git.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "").unwrap();
        assert_eq!(read().unwrap_err(), "unsupported");
        fs::remove_file(path).unwrap();
    }
    let child = root.path.join("子目录");
    fs::create_dir_all(child.join(".git")).unwrap();
    assert_eq!(read().unwrap_err(), "nested");
    fs::remove_dir(child.join(".git")).unwrap();
    let sub = Root {
        path: child.clone(),
        id: storage::directory(&child).unwrap().id,
    };
    assert!(repository::inspect(&sub).is_err());
    fs::write(git.join("HEAD"), "f".repeat(40)).unwrap();
    assert_eq!(read().unwrap_err(), "detached");
    fs::write(git.join("HEAD"), "ref: refs/heads/other").unwrap();
    assert_ne!(read().unwrap().fingerprint, initial.fingerprint);
    fs::write(
        git.join("packed-refs"),
        format!("{} refs/heads/other\n", "f".repeat(40)),
    )
    .unwrap();
    assert!(!read().unwrap().unborn);
    fs::rename(&git, root.path.join("external")).unwrap();
    fs::write(&git, "gitdir: external").unwrap();
    assert_eq!(read().unwrap_err(), "repository");
    fs::rename(&root.path, root.path.with_file_name("old")).unwrap();
    fs::create_dir(&root.path).unwrap();
    assert_eq!(read().unwrap_err(), "root");
}
#[test]
fn git02_target() {
    let (_temp, root) = fixture();
    for extra in [
        CONFIG,
        "url = https://example.invalid/second",
        "pushurl=https://example.invalid/second",
        "promisor=true",
        "[core]\nworktree = external",
        "[include]\npath = other",
        "[url \"https://example.invalid/\"]\ninsteadOf = https://example.invalid/notes.git",
        "[extensions]\npartialClone = origin",
        "[credential]\nhelper = avoid",
    ] {
        fs::write(root.path.join(".git/config"), format!("{CONFIG}{extra}")).unwrap();
        assert!(repository::inspect(&root).is_err());
    }
    for name in [
        "",
        "@",
        "../a",
        "a..b",
        "A.lock",
        "a/.b",
        "HEAD",
        "-x",
        "x//y",
        "refs/heads/a",
        "a:b",
        "a~",
        "a@{1}",
        "nul",
        "a b",
        "a\\b",
    ] {
        assert!(!repository::branch_name(name));
    }
    for url in [
        "http://example.invalid/git",
        "https://user@example.invalid/git",
        "https://example.invalid/git?x",
        "https://example.invalid/git#x",
        "https://example.invalid/../other",
        "https://example.invalid/a%2Fb",
    ] {
        assert!(repository::url(url).is_err())
    }
    for extra in ["url", "password", "path", "args", "git"] {
        assert!(serde_json::from_value::<Input>(
            serde_json::json!({"epoch":"one","command":{"action":"status", (extra):"invalid"}})
        )
        .is_err())
    }
}
fn target() -> Target {
    Target {
        fingerprint: "a".repeat(64),
        remote: "origin".into(),
        url: "https://example.invalid/R.git".into(),
        reference: "refs/heads/notes".into(),
        format: "sha1".into(),
        account: "demo".into(),
        author: "Example".into(),
        email: "test@example.invalid".into(),
    }
}
#[test]
fn git02_pending() {
    let (temp, _) = fixture();
    let profile = Profile {
        dir: temp.path().into(),
        scope: "a".repeat(64),
    };
    let id = Uuid::new_v4();
    let b = Binding {
        checkpoint: None,
        observed: None,
        schema: 1,
        id,
        target: target(),
        scope: profile.scope.clone(),
        recovery: None,
        published: None,
        conflicts: Default::default(),
        compare_again: false,
        rejected: None,
        pending: Some("a".repeat(40)),
    };
    let cfg = Config {
        git: Some(b),
        ..Default::default()
    };
    profile.write(&cfg).unwrap();
    let mut active = profile.load().unwrap();
    assert_eq!(ensure(&active, Some(id), false), Err("pending"));
    assert_eq!(
        profile.commit(active.clone(), None, true, &Windows).err(),
        Some("backend")
    );
    let b = active.git.as_mut().unwrap();
    assert_eq!(b.verify(None), Err("pending"));
    assert_eq!(b.verify(Some(&"b".repeat(40))), Err("pending"));
    assert!(profile.load().unwrap().git.unwrap().pending.is_some());
    b.verify(Some(&"a".repeat(40))).unwrap();
    profile.write(&active).unwrap();
    assert!(ensure(&profile.load().unwrap(), Some(id), false).is_ok());
    assert!(ensure(&active, None, false).is_err());
    let expired = Candidate {
        observed: None,
        epoch: "a".into(),
        revision: Some(id),
        target: target(),
        secret: Default::default(),
        ticket: Uuid::new_v4(),
        at: Instant::now() - TTL,
        initial: false,
    };
    assert_eq!(
        commit(&profile, active, Some(expired), &Windows).err(),
        Some("stale")
    );
    assert_eq!(status(&profile.load().unwrap()).revision, Some(id));
}

#[test]
fn git02_shared_objects() {
    let (temp, root) = fixture();
    let file = temp.path().join("shared");
    fs::write(&file, "fixture").unwrap();
    let path = root.path.join(".git/objects/object");
    fs::hard_link(&file, &path).unwrap();
    assert_eq!(repository::inspect(&root).unwrap_err(), "unsupported");
    assert_eq!(fs::read_to_string(&file).unwrap(), "fixture");
    fs::remove_file(&path).unwrap();
    fs::write(
        root.path.join(".git/config"),
        format!("{CONFIG}[core]\nrepositoryformatversion = 100"),
    )
    .unwrap();
    assert_eq!(repository::inspect(&root).unwrap_err(), "config");
}
#[test]
fn git02_credential_rollback() {
    struct Unavailable;
    impl Store for Unavailable {
        fn write(&self, _: &str, _: &Secret) -> Result<()> {
            Err("credentials")
        }
        fn read(&self, _: &str) -> Result<Secret> {
            panic!("unexpected read")
        }
        fn remove(&self, key: &str) -> Result<()> {
            assert!(key.starts_with("Oh-My-Vditor/Git/"));
            Err("credentials")
        }
    }
    let (tmp, _) = fixture();
    let profile = Profile {
        dir: tmp.path().into(),
        scope: "b".repeat(64),
    };
    let id = Uuid::new_v4();
    let b = Binding {
        checkpoint: None,
        observed: None,
        schema: 1,
        id,
        target: target(),
        scope: profile.scope.clone(),
        recovery: None,
        published: None,
        conflicts: Default::default(),
        compare_again: false,
        rejected: None,
        pending: None,
    };
    let cfg = Config {
        git: Some(b.clone()),
        ..Default::default()
    };
    profile.write(&cfg).unwrap();
    let p = Candidate {
        observed: None,
        epoch: "a".into(),
        revision: Some(id),
        target: target(),
        secret: Default::default(),
        ticket: Uuid::new_v4(),
        at: Instant::now(),
        initial: false,
    };
    assert_eq!(
        commit(&profile, cfg, Some(p), &Unavailable).err(),
        Some("credentials")
    );
    let saved = profile.load().unwrap();
    assert_eq!(status(&saved).revision, Some(id));
    assert_eq!(saved.retired.len(), 1);
    assert!(!saved.retired.contains(&b.slot()));
}

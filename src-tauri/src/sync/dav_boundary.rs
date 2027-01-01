//! DAV01.5: the disk mock and independent normalized observations must agree.
use super::{
    compare::{self, Action::*, Baseline, Checkpoint, Content, Inventory, Kind},
    manifest::{digest, Manifest, Paths},
    mock::{Fault, Remote},
    scope::Root,
};
use crate::storage;
use sha2::{Digest, Sha256};
use std::fs;

fn value(bytes: &[u8], kind: Kind) -> Content {
    Content {
        bytes: bytes.len() as u64,
        sha256: digest(Sha256::new_with_prefix(bytes)),
        kind,
    }
}

#[test]
fn dav01_comparison() {
    let dir = tempfile::tempdir().unwrap();
    let root = |name| {
        let path = dir.path().join(name);
        fs::create_dir(&path).unwrap();
        let id = storage::directory(&path).unwrap().id;
        Root { path, id }
    };
    let a = root("A");
    let mut r = Remote::new(root("R"));
    let note = value(b"old", Kind::Note);
    let other = value(b"new", Kind::Note);
    let asset = value(b"txt", Kind::Attachment);
    let key = "_resources/test.txt";
    fs::create_dir(a.path.join("_resources")).unwrap();
    for (p, bytes) in [
        (key, "txt"),
        ("a.md", "new"),
        ("c.md", "new"),
        ("d.md", "old"),
    ] {
        fs::write(a.path.join(p), bytes).unwrap();
    }
    for (p, bytes) in [("b.md", "new"), ("c.md", "old"), ("e.md", "old")] {
        fs::write(r.root.path.join(p), bytes).unwrap();
    }
    let mut base = Baseline::new();
    for path in ["d.md", "e.md"] {
        base.insert(path.into(), Checkpoint::Present(note.clone()));
    }
    let local = Manifest::scan(&a, &Paths::new(), &Paths::new()).unwrap();
    let left = [
        ("c.md", &other),
        ("d.md", &note),
        ("a.md", &other),
        (key, &asset),
    ];
    let right = [("e.md", &note), ("c.md", &note), ("b.md", &other)];
    let normalized = compare::plan(
        &base,
        Inventory::complete(left.map(Ok)),
        Inventory::complete(right.map(Ok)),
    )
    .unwrap();
    assert_eq!(normalized.transfer_bytes, 9);
    assert_eq!(
        normalized
            .steps
            .iter()
            .map(|s| (s.path.as_str(), s.action))
            .collect::<Vec<_>>(),
        [
            (key, Upload),
            ("a.md", Upload),
            ("b.md", Download),
            ("c.md", Conflict),
            ("d.md", DeleteLocal),
            ("e.md", DeleteRemote)
        ]
    );
    let list =
        |r: &mut Remote, reverse, fault| r.list(&Paths::new(), &Paths::new(), reverse, fault);
    for reverse in [true, false] {
        let remote = list(&mut r, reverse, Fault::None).unwrap();
        assert_eq!(
            compare::plan(&base, local.inventory(), remote.inventory()).unwrap(),
            normalized
        );
    }
    for fault in [Fault::Disconnect, Fault::Truncate, Fault::Denied] {
        let failed = list(&mut r, false, fault);
        let error = failed.as_ref().unwrap_err();
        assert_eq!(
            compare::plan(
                &base,
                local.inventory(),
                failed
                    .as_ref()
                    .map_err(|e| *e)
                    .and_then(Manifest::inventory)
            ),
            Err(*error)
        );
    }
    for rows in [
        vec![Ok(right[0]), Err("unknown")],
        vec![Ok(right[0]), Ok(right[0])],
    ] {
        assert!(compare::plan(
            &base,
            Inventory::complete(rows.clone()),
            Inventory::complete(right.map(Ok))
        )
        .is_err());
        assert!(compare::plan(
            &base,
            Inventory::complete(left.map(Ok)),
            Inventory::complete(rows)
        )
        .is_err());
    }
    assert_eq!(r.counts.attempts, 0);
}

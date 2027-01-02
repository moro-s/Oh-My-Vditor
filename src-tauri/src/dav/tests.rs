use super::*;
use crate::storage;
use std::fs;

fn draft() -> Draft {
    Draft {
        service: "https://127.0.0.1".into(),
        directory: "测试库".into(),
        account: "OMV-Demo".into(),
    }
}
fn candidate(draft: Draft, secret: Secret, cfg: &Config) -> Pending {
    Pending {
        epoch: super::super::token(),
        request: super::super::token(),
        ticket: super::super::token(),
        draft,
        secret,
        at: Instant::now(),
        revision: cfg.status().revision,
    }
}
fn profile(dir: &std::path::Path) -> Profile {
    Profile::new(
        dir.into(),
        "synthetic",
        &storage::directory(dir).unwrap().id,
        dir,
    )
    .unwrap()
}
fn credential(profile: &Profile, cfg: &Config) -> String {
    let b = cfg.binding.as_ref().unwrap();
    profile.key(&slot(&b.draft, &b.credential))
}
struct Cleanup(Profile);
impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Ok(cfg) = self.0.load() {
            if cfg.binding.is_some() {
                let _ = Windows.remove(&credential(&self.0, &cfg));
            }
            for id in cfg.retired {
                let _ = Windows.remove(&self.0.key(&id));
            }
        }
    }
}

// Interactive only. No network; supplied values must be invented for this run.
#[test]
#[ignore]
fn dav02_manual() {
    let temp = tempfile::tempdir().unwrap();
    let _cleanup = Cleanup(profile(temp.path()));
    let get = || {
        credentials::prompt(
            0,
            &draft().account,
            "https://127.0.0.1/测试库（隔离验证，不联网）",
        )
    };
    let p = profile(temp.path());
    let update_only = std::env::var_os("OMV_TEST_UPDATE_ONLY").is_some();
    let first = if update_only {
        Zeroizing::new(super::super::token())
    } else {
        println!("1/3 enter a synthetic value");
        get().unwrap()
    };
    let cfg = p.load().unwrap();
    let c = candidate(draft(), first.clone(), &cfg);
    let status = p.commit(cfg, Some(c), true, &Windows).unwrap();
    let config = fs::read_to_string(p.file()).unwrap();
    assert!(
        !config.contains(first.as_str())
            && !serde_json::to_string(&status)
                .unwrap()
                .contains(first.as_str())
    );
    let restarted = profile(temp.path());
    let cfg = restarted.load().unwrap();
    let key = credential(&restarted, &cfg);
    assert!(Windows.read(&key).unwrap() == first);
    if !update_only {
        println!("2/3 cancel");
        assert!(matches!(get(), Err("cancelled")));
    }
    assert!(Windows.read(&key).unwrap() == first);
    assert!(fs::read_to_string(p.file()).unwrap() == config);
    println!("3/3 enter a different synthetic value");
    let second = loop {
        match get() {
            Err("empty") => println!("No input, please try again"),
            result => break result.unwrap(),
        }
    };
    assert!(first != second);
    let c = candidate(draft(), second.clone(), &cfg);
    let before = cfg.binding.as_ref().unwrap().id.clone();
    let updated = p.commit(cfg, Some(c), true, &Windows).unwrap();
    assert!(!updated.cleanup && updated.revision != status.revision);
    let cfg = p.load().unwrap();
    let new_key = credential(&p, &cfg);
    assert!(Windows.read(&key).is_err() && Windows.read(&new_key).unwrap() == second);
    assert_eq!(before, cfg.binding.as_ref().unwrap().id);
    assert!(!fs::read_to_string(p.file())
        .unwrap()
        .contains(second.as_str()));
    assert!(!p.commit(cfg, None, true, &Windows).unwrap().cleanup);
    assert!(Windows.read(&new_key).is_err());
    println!("CredUI and CredMan rotation OK; temporary keys removed");
}

#[test]
fn dav02_addresses() {
    let bad = [
        "http://server",
        "https://me:pass@host",
        "https://host?x",
        "https://host/#f",
        "https://host/a/..",
        "https://host/%2E",
        "https://host:",
        "https://user@host",
        "https://host/%2fpath",
        "https:///empty",
    ];
    for service in bad {
        assert!(Draft {
            service: service.into(),
            ..draft()
        }
        .normalize()
        .is_err());
    }
    for directory in [
        "",
        "/",
        "a/..",
        "/root",
        "a/./b",
        "a//b",
        "a\\b",
        "a%2fb",
        "%252E%252E",
        "a/..%5C",
        "a#b",
        "a?b",
    ] {
        assert!(Draft {
            directory: directory.into(),
            ..draft()
        }
        .normalize()
        .is_err());
    }
    let d = Draft {
        service: "https://EXAMPLE.com:443/base/".into(),
        directory: "项目 甲/资料".into(),
        ..draft()
    };
    let (cfg, url) = d.normalize().unwrap();
    assert_eq!(
        url.as_str(),
        "https://example.com/base/%E9%A1%B9%E7%9B%AE%20%E7%94%B2/%E8%B5%84%E6%96%99"
    );
    assert!(cfg.normalize().unwrap().0 == cfg);
    assert!(serde_json::from_str::<Command>(r#"{"action":"status","password":"fake"}"#).is_err());
}

#[test]
#[ignore]
fn dav02_https() {
    use rustls::{
        pki_types::{pem::PemObject, CertificateDer},
        ClientConfig, RootCertStore,
    };
    use std::{
        io::{BufRead, BufReader, Write},
        process::{Command as Process, Stdio},
    };
    let cert_only = std::env::var_os("OMV_TEST_TLS_ONLY").is_some();
    let mut proc = Process::new("wsl.exe")
        .args([
            "-d",
            "Ubuntu-24.04",
            "--exec",
            "python3",
            "-B",
            "-u",
            "tests/webdav/binding.py",
            ".m0-test/m40-packages",
        ])
        .current_dir(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stream = BufReader::new(proc.stdout.take().unwrap()).lines();
    let mut input = proc.stdin.take().unwrap();
    let users = ["A", "B", "C", "D"]
        .map(|k| (k, super::super::token()))
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    writeln!(input, "{}", serde_json::to_string(&users).unwrap()).unwrap();
    let setup: serde_json::Value = serde_json::from_str(&stream.next().unwrap().unwrap()).unwrap();
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from_pem_slice(setup["ca"].as_str().unwrap().as_bytes()).unwrap())
        .unwrap();
    tauri::async_runtime::block_on(async {
        let client = http::client(
            ClientConfig::builder_with_provider(<ClientConfig as rustls_platform_verifier::ConfigVerifierExt>::with_platform_verifier().unwrap().crypto_provider().clone())
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(roots)
                .with_no_client_auth(),
        )
        .unwrap();
        let system = http::system().unwrap();
        let mut failures = 0;
        for (server, dir, user, expected) in [
            ("port", "R/项目 甲", "A", Ok(())),
            ("port", "R", "B", Ok(())),
            ("port", "R2", "D", Ok(())),
            ("port", "R", "bad", Err("auth")),
            ("port", "R/absent", "A", Err("missing")),
            ("port", "R/note.md", "A", Err("file")),
            ("cert", "denied", "A", Err("denied")),
            ("expired", "expired", "A", Err("tls")),
            ("wrong", "wrong", "A", Err("tls")),
            ("port", "R", "untrusted", Err("tls")),
            ("cert", "cross", "A", Err("redirect")),
            ("cert", "downgrade", "A", Err("redirect")),
        ] {
            if cert_only && expected != Err("tls") {
                continue;
            }
            let account = if user == "untrusted" { "A" } else { user };
            let cfg = Draft {
                service: format!("https://127.0.0.1:{}", setup[server]),
                directory: dir.into(),
                account: account.into(),
            };
            let url = cfg.normalize().unwrap().1;
            let password = Zeroizing::new(users.get(account).cloned().unwrap_or_default());
            let conn = if user == "untrusted" {
                &system
            } else {
                &client
            };
            let actual = http::check(conn, url, account, &password).await.map(|_| ());
            println!("DAV02 {server} {dir} {user}: {actual:?}");
            failures += usize::from(actual != expected);
        }
        drop(input);
        let report: serde_json::Value =
            serde_json::from_str(&stream.next().unwrap().unwrap()).unwrap();
        println!("{report}");
        assert!(proc.wait().unwrap().success());
        assert_eq!(failures, 0);
        if cert_only {
            assert_eq!(report["apache"], serde_json::json!([]));
            assert_eq!(report["injected"], serde_json::json!([]));
            return;
        }
        assert_eq!(
            report["apache"],
            serde_json::json!([
                "PROPFIND 207",
                "PROPFIND 207",
                "PROPFIND 207",
                "PROPFIND 401",
                "PROPFIND 404",
                "PROPFIND 207"
            ])
        );
        assert_eq!(
            report["injected"],
            serde_json::json!(["/denied", "/cross", "/downgrade"])
        );
    });
}

// Simulate a failing credential service at the same boundary as CredMan.
enum Fault {
    Write,
    Read,
    Delete,
}
impl Store for Fault {
    fn write(&self, key: &str, value: &Secret) -> Result<()> {
        if matches!(self, Self::Write) {
            Err("credentials")
        } else {
            Windows.write(key, value)
        }
    }
    fn read(&self, key: &str) -> Result<Secret> {
        if matches!(self, Self::Read) {
            Err("credentials")
        } else {
            Windows.read(key)
        }
    }
    fn remove(&self, key: &str) -> Result<()> {
        if matches!(self, Self::Delete) {
            Err("credentials")
        } else {
            Windows.remove(key)
        }
    }
}

#[test]
#[ignore]
fn dav02_profiles() {
    let mut profiles = Vec::new();
    for _ in 0..2 {
        let temp = tempfile::tempdir().unwrap();
        let p = profile(temp.path());
        let cleanup = Cleanup(profile(temp.path()));
        let secret = Zeroizing::new(super::super::token());
        let c = candidate(draft(), secret.clone(), &Config::default());
        let state = p
            .commit(Config::default(), Some(c), true, &Windows)
            .unwrap();
        assert!(!serde_json::to_string(&state)
            .unwrap()
            .contains(secret.as_str()));
        profiles.push((p, secret, cleanup, temp));
    }
    let (p, secret, _, _) = &profiles[0];
    let (b, other, _, _) = &profiles[1];
    let key = credential(p, &p.load().unwrap());
    let other_key = credential(b, &b.load().unwrap());
    assert_ne!(key, other_key);
    let before = fs::read(p.file()).unwrap();
    for fault in [Fault::Write, Fault::Read] {
        let cfg = p.load().unwrap();
        let c = candidate(draft(), Zeroizing::new(super::super::token()), &cfg);
        assert!(matches!(
            p.commit(cfg, Some(c), true, &fault),
            Err("credentials")
        ));
        assert!(Windows.read(&key).unwrap() == *secret);
        assert!(before == fs::read(p.file()).unwrap());
    }
    // Revocation failure is not a reason to keep a binding live.
    let status = p
        .commit(p.load().unwrap(), None, true, &Fault::Delete)
        .unwrap();
    assert!(status.draft.is_none() && status.cleanup);
    let mut cfg = p.load().unwrap();
    p.cleanup(&mut cfg, &Fault::Delete).unwrap();
    assert!(p.load().unwrap().status().cleanup);
    assert!(Windows.read(&key).is_ok());
    p.cleanup(&mut cfg, &Windows).unwrap();
    assert!(!p.load().unwrap().status().cleanup && Windows.read(&key).is_err());
    assert!(Windows.read(&other_key).unwrap() == *other);
    let status = b.commit(b.load().unwrap(), None, false, &Windows).unwrap();
    assert!(status.cleanup && Windows.read(&other_key).unwrap() == *other);
    b.cleanup(&mut b.load().unwrap(), &Windows).unwrap();
    assert!(Windows.read(&other_key).is_err());
}

#[test]
#[ignore]
fn dav02_generation() {
    let temp = tempfile::tempdir().unwrap();
    let p = profile(temp.path());
    let _cleanup = Cleanup(profile(temp.path()));
    let mut seen = std::collections::HashSet::new();
    let mut stale = None;
    let mut files = Vec::new();
    for d in [
        draft(),
        Draft {
            account: "B".into(),
            ..draft()
        },
        draft(),
        Draft {
            service: "https://localhost:1234".into(),
            ..draft()
        },
        draft(),
        Draft {
            directory: "另外".into(),
            ..draft()
        },
        draft(),
    ] {
        let cfg = p.load().unwrap();
        let c = candidate(d.clone(), Zeroizing::new(super::super::token()), &cfg);
        let delayed = candidate(d, Zeroizing::new(super::super::token()), &cfg);
        if let Some(old) = stale.take() {
            assert!(matches!(
                p.commit(cfg.clone(), Some(old), true, &Windows),
                Err("stale")
            ));
        }
        stale = Some(delayed);
        let status = p.commit(cfg, Some(c), true, &Windows).unwrap();
        let next = p.load().unwrap();
        let binding = next.binding.as_ref().unwrap();
        assert!(seen.insert(binding.id.clone()));
        assert!(!status.cleanup);
        let path = p.dir.join(&binding.id);
        assert!(!path.exists());
        fs::write(&path, b"pending delete, baseline, last success").unwrap();
        files.push(path);
        assert!(files
            .iter()
            .all(|f| fs::read(f).unwrap() == b"pending delete, baseline, last success"));
    }
    let cfg = p.load().unwrap();
    let mut expired = candidate(draft(), Zeroizing::new(String::new()), &cfg);
    expired.at -= TTL;
    assert!(matches!(
        p.commit(cfg.clone(), Some(expired), true, &Windows),
        Err("stale")
    ));
    assert!(!p.commit(cfg, None, true, &Windows).unwrap().cleanup);
}

#[test]
fn dav02_epoch() {
    let private = tempfile::tempdir().unwrap();
    let books = Books::new(private.path().into());
    let root_a = tempfile::tempdir().unwrap();
    let root_b = tempfile::tempdir().unwrap();
    let switch = |root: &std::path::Path| {
        let mut s = books.lock().unwrap();
        let key = s.register(root, None).unwrap();
        let scan = super::super::Scan::build(
            s.entry(&key).unwrap(),
            &std::sync::atomic::AtomicBool::new(false),
        )
        .unwrap();
        let epoch = scan.epoch.clone();
        s.active = Some(scan);
        epoch
    };
    let mut reply = candidate(draft(), Zeroizing::new(String::new()), &Config::default());
    reply.epoch = switch(root_a.path());
    let gate = &books.1;
    gate.state.lock().unwrap().request = Some(reply.request.clone());
    let b = switch(root_b.path());
    assert!(matches!(gate.finish(&books, reply, false), Err("stale")));
    let later = switch(root_a.path());
    assert!(matches!(
        with_profile(&books, &b, |_, _| Ok(())),
        Err("stale")
    ));
    let mut reply = candidate(draft(), Zeroizing::new(String::new()), &Config::default());
    reply.epoch = later;
    gate.state.lock().unwrap().request = Some(reply.request.clone());
    gate.discard(&reply.request).unwrap();
    assert!(matches!(gate.finish(&books, reply, false), Err("stale")));
}

pub(super) static GIT_PACK: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
pub(super) static DESKTOP: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

#[test]
#[ignore]
fn dav02_desktop_worker() {
    use rustls::{
        pki_types::{pem::PemObject, CertificateDer},
        ClientConfig, RootCertStore,
    };
    let profile = Uuid::parse_str(&std::env::var("OMV_TEST_PROFILE").unwrap()).unwrap();
    let private = std::env::temp_dir().join(format!("omv-test-{profile}"));
    assert!(private.join("workspaces.json").is_file());
    let ca = std::env::var("OMV_TEST_DAV_CA").unwrap();
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from_pem_slice(ca.as_bytes()).unwrap())
        .unwrap();
    let tls = ClientConfig::builder_with_provider(
        <ClientConfig as rustls_platform_verifier::ConfigVerifierExt>::with_platform_verifier()
            .unwrap()
            .crypto_provider()
            .clone(),
    )
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_root_certificates(roots)
    .with_no_client_auth();
    GIT_PACK
        .set(http::configured(tls.clone(), 25).unwrap())
        .unwrap();
    DESKTOP.set(http::client(tls).unwrap()).unwrap();
    crate::main()
}

#[test]
fn dav02_xml() {
    let url = reqwest::Url::parse("https://localhost/R").unwrap();
    let body = r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/R/</D:href><D:propstat><D:prop>
    <D:resourcetype><D:collection/></D:resourcetype>
    <D:current-user-privilege-set><D:privilege><D:read/></D:privilege></D:current-user-privilege-set>
    </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#;
    assert_eq!(
        http::collection(body.as_bytes(), &url),
        Ok(http::Access::ReadOnly)
    );
    assert_eq!(
        http::collection(
            body.replace("<D:read/>", "<D:read/><D:write/>").as_bytes(),
            &url
        ),
        Ok(http::Access::Unverified)
    );
    for bad in [
        body.replace("DAV:", "unknown:"),
        body.replace("/R/", "https://other/R/"),
        body.replace("200", "403"),
        body.replace("200", "500"),
        body.replace("</D:response>", ""),
        format!("<!DOCTYPE x>{body}"),
    ] {
        assert!(http::collection(bad.as_bytes(), &url).is_err());
    }
}

#[test]
fn je_local_bound_migration() {
    use crate::library::{exchange, joplin, Scan, StateData};
    use std::sync::atomic::AtomicBool;
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("settings");
    let root = tmp.path().join("普通笔记");
    let encrypted = tmp.path().join("密文");
    for p in [&root, &home, &encrypted] {
        fs::create_dir(p).unwrap();
    }
    let note = root.join("文档.md");
    let text = "[链接](目标.md)\n";
    fs::write(&note, text).unwrap();
    fs::write(root.join("目标.md"), "正文").unwrap();
    fs::write(
        encrypted.join("info.json"),
        r#"{"version":3,"masterKeys":[]}"#,
    )
    .unwrap();
    let mut state = StateData::new(home.clone());
    assert!(state.register(&encrypted, None).is_err());
    let key = state.register(&root, None).unwrap();
    let entry = state.entry(&key).unwrap();
    let p = Profile::new(home, &key, &entry.identity, &entry.path).unwrap();
    let cfg = serde_json::json!({"binding":null,"retired":[],"s3":{"target":{"endpoint":"https://127.0.0.1","region":"us-east-1","bucket":"test-notes","prefix":"notes","virtual_host":false},
        "identity":hash("demo"),"id":Uuid::new_v4(),"revision":Uuid::new_v4()}});
    fs::write(p.file(), serde_json::to_vec(&cfg).unwrap()).unwrap();
    let before = fs::read(p.file()).unwrap();
    for bound in [true, false] {
        let scan = Scan::build(state.entry(&key).unwrap(), &AtomicBool::new(false)).unwrap();
        assert_eq!(joplin::report(&scan).unwrap()[0]["status"], "成功");
        assert_eq!(fs::read_to_string(&note).unwrap(), text);
        assert_eq!(p.load().unwrap().status().s3, bound);
        if bound {
            assert!(exchange::is_exchange(&encrypted));
            assert_eq!(fs::read(p.file()).unwrap(), before);
            // Simulate returning to a pre-binding profile, no real credential IO.
            p.write(&Config::default()).unwrap();
        }
    }
}

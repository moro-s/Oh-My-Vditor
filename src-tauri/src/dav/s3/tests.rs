use super::*;
use crate::{
    library::dav::transfer::{self, Approval, Session},
    storage,
};
use rustls::{
    pki_types::{pem::PemObject, CertificateDer},
    ClientConfig, RootCertStore,
};
use rustls_platform_verifier::ConfigVerifierExt;
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
};
use uuid::Uuid;
pub(super) struct Lab {
    child: Child,
    output: BufReader<ChildStdout>,
    pub(super) client: Client,
    target: Target,
    login: Secret,
    home: tempfile::TempDir,
}
impl Lab {
    pub(super) fn new(independent: bool) -> Self {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let mut cmd = Command::new("python");
        cmd.current_dir(root)
            .args(["-X", "utf8", "-u", "tests/s3/service.py"]);
        if independent {
            cmd.arg(".m0-test/s3-service/bin/s3s-fs.exe");
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut line = Secret::default();
        output.read_line(&mut line).unwrap();
        let data: Value = serde_json::from_str(&line).unwrap();
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(data["ca"].as_str().unwrap().as_bytes()).unwrap())
            .unwrap();
        let client = http::client(
            ClientConfig::builder_with_provider(
                ClientConfig::with_platform_verifier()
                    .unwrap()
                    .crypto_provider()
                    .clone(),
            )
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth(),
        )
        .unwrap();
        Self {
            child,
            output,
            client,
            target: Target {
                endpoint: format!("https://127.0.0.1:{}", data["port"]),
                bucket: "test-notes".into(),
                region: "us-east-1".into(),
                prefix: "notes".into(),
                virtual_host: false,
            },
            login: Secret::new(data["login"].as_str().unwrap().to_owned()),
            home: tempfile::tempdir().unwrap(),
        }
    }
    pub(super) fn control(&mut self, action: Value) -> Value {
        writeln!(self.child.stdin.as_mut().unwrap(), "{action}").unwrap();
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
    pub(super) fn bucket(&self) -> Bucket {
        Bucket {
            target: self.target.clone(),
            login: self.login.clone(),
            mode: Mode::Conditional,
        }
    }
    fn session(&self, side: &str) -> Session {
        self.with_mode(side, Mode::Conditional)
    }
    fn compatible(&self, side: &str) -> Session {
        self.with_mode(side, Mode::Compatible)
    }
    fn with_mode(&self, side: &str, mode: Mode) -> Session {
        let dir = |name: &str| {
            let path = self.home.path().join(name);
            fs::create_dir_all(&path).unwrap();
            let id = storage::directory(&path).unwrap().id.clone();
            scope::Root { path, id }
        };
        Session::qualified(
            dir(side),
            dir(&format!("private-{side}")),
            remote::Remote {
                client: self.client.clone(),
                root: self.target.root().unwrap(),
                account: "fake".into(),
                password: Secret::default(),
                s3: Some(Bucket {
                    mode,
                    ..self.bucket()
                }),
            },
            Uuid::nil(),
        )
        .unwrap()
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        assert!(self.child.wait().unwrap().success());
    }
}
struct Stop(usize);
impl transfer::Guard for Stop {
    fn check(&mut self, stage: &str, _: &str) -> Result<()> {
        if stage == "part" {
            self.0 -= 1;
            if self.0 == 0 {
                return Err("cancelled");
            }
        }
        Ok(())
    }
}
async fn ticket(s: &mut Session) -> Uuid {
    serde_json::from_value(s.preview().await.unwrap()["token"].clone()).unwrap()
}
async fn apply(s: &mut Session) {
    let id = ticket(s).await;
    let out = s
        .confirm(
            id,
            Approval {
                updates: true,
                ..Default::default()
            },
            &mut Stop(99),
        )
        .await;
    assert_eq!(out.error, None);
}
#[test]
fn s3_scope() {
    let mut t = Target {
        endpoint: "https://s3.example.org".into(),
        region: "us-east-1".into(),
        bucket: "my-bucket".into(),
        prefix: "中文 工作区".into(),
        virtual_host: true,
    };
    assert_eq!(
        t.root().unwrap().host_str(),
        Some("my-bucket.s3.example.org")
    );
    for p in [
        "",
        "/root",
        "../a",
        "a//b",
        "%2e%2e",
        "Joplin",
        ".resource",
        "a\\b",
        "a/",
    ] {
        t.prefix = p.into();
        assert!(t.root().is_err(), "{p}")
    }
    t.prefix = "notes".into();
    for addr in [
        "http://example.com",
        "https://x@y",
        "https://host/?a",
        "https://host/path",
        "https://host/../",
        "https://host/#",
    ] {
        t.endpoint = addr.into();
        assert!(t.root().is_err(), "{addr}")
    }
}
#[test]
#[ignore]
fn s3_independent() {
    tauri::async_runtime::block_on(async {
        let lab = Lab::new(true);
        let b = lab.bucket();
        let client = &lab.client;
        let name = "中文 路径/a +#&.md";
        b.inventory(client).await.expect("empty list");
        let tag = b
            .change(client, name, None, Some(b"demo".to_vec()), |_| Ok(()))
            .await
            .expect("first create")
            .unwrap();
        let list = b.inventory(client).await.expect("list");
        assert_eq!(list[name].tag.as_ref(), Some(&tag));
        assert_eq!(b.head(client, name).await.unwrap(), list[name]);
        let response = b.get(client, name, &tag).await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(limited(response).await.unwrap(), b"demo");
        let mut wrong = lab.bucket();
        wrong.login.push('x');
        assert!(wrong.inventory(client).await.is_err());
        let result = b.probe(client).await;
        println!("s3s-fs signed list/put/head/get verified; condition probe {result:?}");
        assert!(
            result.is_err(),
            "deployment changed: re-evaluate independently"
        );
    })
}
#[test]
#[ignore]
fn s3_listing() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let b = lab.bucket();
        let client = lab.client.clone();
        assert!(b.inventory(&http::system().unwrap()).await.is_err());
        b.probe(&client).await.unwrap();
        lab.control(json!({"mode":"ignore"}));
        assert!(b.probe(&client).await.is_err());
        lab.control(json!({"reset":true,"many":true,"put":{"中文/":"","中文/文 +#&.md":"hi"}}));
        let list = b.inventory(&client).await.unwrap();
        assert_eq!(list.values().filter(|i| !i.dir).count(), 1002);
        assert!(list.contains_key("中文/文 +#&.md"));
        for (mode, code) in [
            ("partial", "incomplete"),
            ("duplicate", "incomplete"),
            ("scope", "scope"),
            ("wrongregion", "region"),
            ("denied", "denied"),
            ("throttle", "later"),
            ("redirect", "redirect"),
        ] {
            lab.control(json!({"mode":mode}));
            assert_eq!(b.inventory(&client).await.unwrap_err(), code, "{mode}");
        }
        lab.control(json!({"mode":"drop"}));
        assert!(b.inventory(&client).await.is_err());
        for (paths, code) in [
            (json!({"A.md":"","a.md":""}), "collision"),
            (json!({"e\u{301}.md":"","é.md":""}), "collision"),
            (json!({"dir/":"x"}), "collision"),
            (json!({"info.json":"{}"}), "joplin"),
            (json!({"a/../b":""}), "path"),
        ] {
            lab.control(json!({"reset":true,"put":paths}));
            assert_eq!(b.inventory(&client).await.unwrap_err(), code);
        }
    })
}
#[test]
#[ignore]
fn s3_pair() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let mut a = lab.session("A");
        let mut b = lab.session("B");
        let root = lab.home.path().to_owned();
        fs::create_dir(root.join("A/_attachments")).unwrap();
        let files = [
            ("_attachments/例.txt", "data"),
            ("a.md", "[link](b.md)\n[txt](_attachments/例.txt)"),
            ("b.md", "[back](a.md)"),
            ("c.md", "test"),
        ];
        for (name, body) in files {
            fs::write(root.join("A").join(name), body).unwrap()
        }
        assert_eq!(a.readonly().await.unwrap()["writable"], false);
        apply(&mut a).await;
        apply(&mut b).await;
        for (name, body) in files {
            assert_eq!(fs::read_to_string(root.join("B").join(name)).unwrap(), body)
        }
        fs::write(root.join("B/c.md"), "next").unwrap();
        apply(&mut b).await;
        apply(&mut a).await;
        assert_eq!(fs::read(root.join("A/c.md")).unwrap(), b"next");
        fs::write(root.join("A/c.md"), "edit-A").unwrap();
        fs::write(root.join("B/c.md"), "edit-B").unwrap();
        apply(&mut a).await;
        let token = ticket(&mut b).await;
        let review = b
            .review(
                token,
                serde_json::from_value(json!({"decisions":{"c.md":{"merge":"both"}}})).unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(review["writable"], true);
        let outcome = b
            .confirm(
                serde_json::from_value(review["token"].clone()).unwrap(),
                Approval {
                    updates: true,
                    ..Default::default()
                },
                &mut Stop(99),
            )
            .await;
        assert_eq!(outcome.error, None);
        apply(&mut a).await;
        assert_eq!(fs::read(root.join("A/c.md")).unwrap(), b"both");
        let before = lab.control(json!({"mode":"omit"}))["writes"].clone();
        assert_eq!(a.preview().await.unwrap_err(), "omitted");
        lab.control(json!({}));
        for _ in 0..2 {
            apply(&mut a).await;
            apply(&mut b).await;
        }
        assert_eq!(before, lab.control(json!({}))["writes"]);
        fs::remove_file(root.join("A/c.md")).unwrap();
        let token = ticket(&mut a).await;
        let out = a
            .confirm(
                token,
                Approval {
                    updates: true,
                    confirm_deletes: ["c.md".into()].into(),
                    selected: None,
                },
                &mut Stop(99),
            )
            .await;
        assert_eq!(out.error, None);
        let view = b.preview().await.unwrap();
        assert_eq!(view["plan"]["steps"][0]["action"], "delete_local");
    })
}
#[test]
#[ignore]
fn s3_interruptions() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let name = "_attachments/测试.txt";
        let mut a = lab.session("A");
        let dir = lab.home.path().join("A");
        fs::create_dir(dir.join("_attachments")).unwrap();
        let bytes = vec![b'x'; 8 * 1024 * 1024 + 1];
        fs::write(dir.join(name), &bytes).unwrap();
        for (mode, n) in [("", 2), ("losepart", 99), ("embedded", 99)] {
            let id = ticket(&mut a).await;
            lab.control(json!({"mode":mode}));
            let out = a.confirm(id, Approval::default(), &mut Stop(n)).await;
            assert!(out.error.is_some());
            assert_eq!(lab.control(json!({}))["uploads"], 1);
            a = lab.session("A");
            assert!(a.status().unwrap().1);
            a.recover().await.unwrap();
            assert_eq!(lab.control(json!({}))["uploads"], 0);
        }
        apply(&mut a).await;
        assert_eq!(
            lab.control(json!({}))["files"][format!("notes/{name}")],
            hash(&bytes)
        );
        fs::write(dir.join("a.md"), "1").unwrap();
        let id = ticket(&mut a).await;
        lab.control(json!({"mode":"lost"}));
        let out = a.confirm(id, Approval::default(), &mut Stop(99)).await;
        assert!(out.error.is_some());
        let before = lab.control(json!({}))["writes"].clone();
        a = lab.session("A");
        assert_eq!(a.recover().await.unwrap()["status"], "verified");
        apply(&mut a).await;
        assert_eq!(lab.control(json!({}))["writes"], before);
    })
}
#[test]
#[ignore]
fn s3_races() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let b = lab.bucket();
        for (prior, body) in [
            (None, Some(vec![1])),
            (Some("old"), Some(vec![2])),
            (Some("old"), None),
        ] {
            lab.control(json!({"reset":true,"put":{"a.md":prior}}));
            let tag = b
                .head(&lab.client, "a.md")
                .await
                .ok()
                .and_then(|item| item.tag);
            lab.control(json!({"mode":"race"}));
            assert_eq!(
                b.change(
                    &lab.client,
                    "a.md",
                    tag.as_deref().map(|v| (v, b"old".as_slice())),
                    body,
                    |_| Ok(())
                )
                .await
                .unwrap_err(),
                "changed"
            );
            assert_eq!(lab.control(json!({}))["files"]["notes/a.md"], hash(b"C"));
        }
    })
}

#[test]
#[ignore]
fn s3_extra_marker() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let mut a = lab.session("A");
        lab.control(json!({"put":{"目录.md/":"","资料/":"","资料/中文.md":"hi"}}));
        assert_eq!(
            a.preview().await.unwrap()["plan"]["steps"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        fs::write(lab.home.path().join("A/目录.md"), "local").unwrap();
        assert_eq!(a.preview().await.unwrap_err(), "collision");
        assert_eq!(lab.control(json!({}))["writes"], 0);
    })
}

#[test]
fn s3_extra_legacy_profile() {
    use crate::library::dav::Profile;
    let dir = tempfile::tempdir().unwrap();
    let p = Profile {
        dir: dir.path().to_owned(),
        scope: hash("fixture"),
    };
    let original = json!({"binding":{"draft":{"service":"https://127.0.0.1","directory":"测试库","account":"OMV-Demo"},
        "id":Uuid::new_v4(),"credential":Uuid::new_v4()},"retired":[]});
    fs::write(p.file(), serde_json::to_vec(&original).unwrap()).unwrap();
    let cfg = p.load().unwrap();
    assert!(!cfg.status().s3);
    p.write(&cfg).unwrap();
    assert_eq!(serde_json::to_value(p.load().unwrap()).unwrap(), original);
    let mut conflict = original;
    conflict["s3"] = json!({"target":{"endpoint":"https://127.0.0.1","region":"us-east-1","bucket":"test-notes","prefix":"notes","virtual_host":false},
        "identity":hash("demo"),"id":Uuid::new_v4(),"revision":Uuid::new_v4()});
    fs::write(p.file(), serde_json::to_vec(&conflict).unwrap()).unwrap();
    assert!(matches!(p.load(), Err("local")));
    conflict["binding"] = Value::Null;
    fs::write(p.file(), serde_json::to_vec(&conflict).unwrap()).unwrap();
    assert!(p.load().unwrap().status().s3);
}

#[test]
#[ignore]
fn s3_independent_conditions() {
    tauri::async_runtime::block_on(async {
        let lab = Lab::new(true);
        let b = lab.bucket();
        let client = &lab.client;
        let mut refused = 0;
        for (path, method, create) in [
            ("new.md", "PUT", true),
            ("replace.md", "PUT", false),
            ("remove.md", "DELETE", false),
        ] {
            let prior = b
                .change(client, path, None, Some(vec![1]), |_| Ok(()))
                .await
                .unwrap()
                .unwrap();
            let current = b
                .send(client, "PUT", path, &[], None, vec![2])
                .await
                .unwrap();
            assert_eq!(current.status(), 200);
            let tag = etag(&current).unwrap();
            assert_ne!(tag, prior);
            let condition = if create {
                ("if-none-match", "*")
            } else {
                ("if-match", prior.as_str())
            };
            let r = b
                .send(
                    client,
                    method,
                    path,
                    &[],
                    Some(condition),
                    if method == "PUT" { vec![3] } else { vec![] },
                )
                .await
                .unwrap();
            let unchanged = b
                .head(client, path)
                .await
                .is_ok_and(|item| item.tag == Some(tag));
            println!(
                "s3s-fs {path} HTTP {} unchanged={unchanged}",
                r.status().as_u16()
            );
            if r.status() == 412 && unchanged {
                refused += 1;
            }
        }
        assert!(refused < 3, "deployment changed: re-evaluate independently");
    })
}

#[test]
#[ignore]
fn s3_disk_pages() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(true);
        let before = lab.control(json!({"disk":"seed"}));
        let expected = before["files"].as_object().unwrap();
        assert_eq!(expected.len(), 1004);
        let mut b = lab.bucket();
        b.mode = Mode::ReadOnly;
        let list = b.inventory(&lab.client).await;
        let probe = lab.control(json!({"disk":"inspect"}));
        println!(
            "S305 pages with continuation {:?}, inventory {:?}",
            probe["pages"],
            list.as_ref().map(|m| m.len())
        );
        assert_eq!(probe["files"], before["files"]);
        assert_eq!(probe["writes"], 0);
        let rows = list.expect("independent pagination");
        assert_eq!(rows.len(), expected.len() - 1);
        assert_eq!(probe["pages"], json!([false, true]));
        for (path, item) in rows {
            let key = format!("notes/{path}");
            let data = limited(
                b.get(&lab.client, &path, item.tag.as_deref().unwrap())
                    .await
                    .unwrap(),
            )
            .await
            .unwrap();
            assert_eq!(expected[&key], hash(&data));
        }
        let after = lab.control(json!({"disk":"inspect"}));
        assert_eq!(after["files"], before["files"]);
        assert_eq!(after["writes"], 0);
        println!("S303/S305 disk manifest, 1003 downloads, outside sentinel, zero writes OK");
    })
}

#[test]
#[ignore]
fn s3_disk_changes() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(true);
        let mut b = lab.bucket();
        b.mode = Mode::ReadOnly;
        let before = lab.control(json!({"disk":"initial"}));
        let client = &lab.client.clone();
        assert!(b.inventory(&http::system().unwrap()).await.is_err());
        let mut alternate = lab.bucket();
        alternate.mode = Mode::ReadOnly;
        alternate.target.region = "eu-west-1".into();
        println!(
            "S301 alternative region {:?}",
            alternate.inventory(client).await.map(|m| m.len())
        );
        let path = "中文 +#.md";
        let old = b.inventory(client).await.unwrap();
        assert_eq!(old.len(), 2);
        assert!(old.contains_key("remove.md"));
        let first = old[path].tag.as_deref().unwrap();
        let data = limited(b.get(client, path, first).await.unwrap())
            .await
            .unwrap();
        assert_eq!(hash(&data), before["files"]["notes/中文 +#.md"]);
        let changed = lab.control(json!({"disk":"change"}));
        let latest = b.inventory(client).await.unwrap();
        assert_eq!(latest.len(), 1);
        let last = latest[path].tag.as_deref().unwrap();
        assert_eq!(old[path].bytes, latest[path].bytes);
        assert_ne!(first, last);
        let data = limited(b.get(client, path, last).await.unwrap())
            .await
            .unwrap();
        assert_eq!(hash(&data), changed["files"]["notes/中文 +#.md"]);
        assert_ne!(
            before["files"]["notes/中文 +#.md"],
            changed["files"]["notes/中文 +#.md"]
        );
        let duplicate = lab.control(json!({"disk":"ambiguous"}));
        assert_eq!(b.inventory(client).await.unwrap_err(), "collision");
        let after = lab.control(json!({"disk":"inspect"}));
        assert_eq!(after["files"], duplicate["files"]);
        assert_eq!(
            after["files"]["outside/control"],
            before["files"]["outside/control"]
        );
        assert_eq!(after["writes"], 0);
        println!("S301 untrusted CA; S303 normalization; S306 same length, remote removal, zero writes OK");
    })
}

#[test]
#[ignore]
fn s3_disk_interrupted() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(true);
        let before = lab.control(json!({"disk":"seed","mode":"cut-page"}));
        let mut b = lab.bucket();
        b.mode = Mode::ReadOnly;
        let error = b.inventory(&lab.client).await.unwrap_err();
        let after = lab.control(json!({"disk":"inspect"}));
        let requests = after["pages"].as_array().unwrap();
        assert_eq!(requests.first(), Some(&json!(false)));
        assert!((2..=4).contains(&requests.len()));
        assert!(requests[1..].iter().all(|v| v == true));
        assert_eq!(after["files"], before["files"]);
        assert_eq!(after["writes"], 0);
        println!("S305 continuation dropped, inventory refused ({error}), {} page requests, disk unchanged",requests.len());
    })
}

#[test]
fn s3_oss_regional_aliases() {
    let mut t = Target {
        endpoint: "https://oss-cn-beijing.aliyuncs.com".into(),
        region: "oss-cn-beijing".into(),
        bucket: "test-notes".into(),
        prefix: "notes".into(),
        virtual_host: true,
    };
    for endpoint in [
        "https://oss-cn-beijing.aliyuncs.com",
        "https://s3.oss-cn-beijing.aliyuncs.com/",
    ] {
        t.endpoint = endpoint.into();
        for region in ["cn-beijing", "oss-cn-beijing"] {
            t.region = region.into();
            assert!(t.url().is_ok());
            assert_eq!(t.oss_region(), Some("cn-beijing"));
            assert!(t.matches_region("cn-beijing") && t.matches_region("oss-cn-beijing"));
            assert!(!t.matches_region("cn-hangzhou") && !t.matches_region("oss-cn-hangzhou"));
        }
        t.region = "cn-hangzhou".into();
        assert!(t.url().is_err());
    }
    t.region = "cn-beijing".into();
    t.virtual_host = false;
    assert!(t.url().is_err());
    t.virtual_host = true;
    for host in [
        "s3.amazonaws.com",
        "oss-cn-beijing.aliyuncs.com.example.org",
        "oss-cn-beijing.example.aliyuncs.com",
    ] {
        t.endpoint = format!("https://{host}");
        assert_eq!(t.oss_region(), None);
        assert!(!t.matches_region("oss-cn-beijing"));
    }
}

struct Rival<'a> {
    lab: &'a mut Lab,
    stage: &'static str,
}
impl transfer::Guard for Rival<'_> {
    fn check(&mut self, stage: &str, path: &str) -> Result<()> {
        if self.stage == stage {
            self.lab
                .control(json!({"mode":"fixed-tag","put":{(path):"new"}}));
            self.stage = "";
        }
        Ok(())
    }
}

#[test]
#[ignore]
fn s3_compatible_recheck() {
    tauri::async_runtime::block_on(async {
        for action in ["create", "overwrite", "delete", "multipart"] {
            let mut lab = Lab::new(false);
            let name = if action == "multipart" {
                "_attachments/test.txt"
            } else {
                "test.md"
            };
            let local = lab.home.path().join("A").join(name);
            let mut a = lab.compatible("A");
            if action != "create" {
                lab.control(json!({"mode":"fixed-tag","put":{(name):"old"}}));
                apply(&mut a).await;
            }
            match action {
                "delete" => fs::remove_file(&local).unwrap(),
                "multipart" => fs::write(&local, vec![b'x'; 8 * 1024 * 1024 + 1]).unwrap(),
                _ => fs::write(&local, "mine").unwrap(),
            }
            let id = ticket(&mut a).await;
            let mut approval = Approval {
                updates: true,
                ..Default::default()
            };
            if action == "delete" {
                approval.confirm_deletes.insert(name.into());
            }
            let mut rival = Rival {
                lab: &mut lab,
                stage: if action == "multipart" {
                    "part"
                } else {
                    "submit"
                },
            };
            let result = a.confirm(id, approval, &mut rival).await;
            assert_eq!(rival.stage, "");
            assert_eq!(result.error, Some("changed"), "{action}");
            if action == "multipart" {
                assert!(a.status().unwrap().1);
                a = lab.compatible("A");
                a.recover().await.unwrap();
            }
            let state = lab.control(json!({"mode":"fixed-tag"}));
            assert_eq!(state["files"][format!("notes/{name}")], hash("new"));
            assert_eq!(state["writes"], 0);
            assert_eq!(state["uploads"], 0);
            assert!(!a.status().unwrap().1);
            if action != "create" {
                assert!(fs::read_dir(lab.home.path().join("private-A"))
                    .unwrap()
                    .flatten()
                    .any(|f| f.path().extension().is_some_and(|ext| ext == "bak")
                        && fs::read(f.path()).unwrap() == b"old"));
            }
        }
    })
}

#[test]
#[ignore]
fn s3_compatible_recovery() {
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let mut a = lab.compatible("A");
        let dir = lab.home.path().join("A");
        fs::create_dir(dir.join("_attachments")).unwrap();
        let bytes = vec![b'x'; 8 * 1024 * 1024 + 1];
        fs::write(dir.join("_attachments/item.txt"), &bytes).unwrap();
        lab.control(json!({"mode":"no-conditions"}));
        apply(&mut a).await;
        assert_eq!(
            lab.control(json!({}))["files"]["notes/_attachments/item.txt"],
            hash(&bytes)
        );
        fs::write(dir.join("note.md"), "mine").unwrap();
        let id = ticket(&mut a).await;
        lab.control(json!({"mode":"lost"}));
        let result = a.confirm(id, Approval::default(), &mut Stop(99)).await;
        assert!(result.error.is_some());
        let before = lab.control(json!({}))["writes"].clone();
        a = lab.compatible("A");
        assert_eq!(a.recover().await.unwrap()["status"], "verified");
        apply(&mut a).await;
        assert_eq!(lab.control(json!({}))["writes"], before);
        let mut bucket = lab.bucket();
        bucket.mode = Mode::ReadOnly;
        assert_eq!(
            bucket
                .change(&lab.client, "other.md", None, Some(vec![1]), |_| Ok(()))
                .await,
            Err("unsupported")
        );
        bucket.mode = Mode::Conditional;
        lab.control(json!({"mode":"reject-condition"}));
        assert_eq!(
            bucket
                .change(&lab.client, "other.md", None, Some(vec![1]), |_| Ok(()))
                .await,
            Err("unsupported")
        );
        assert_eq!(lab.control(json!({}))["writes"], before);
    })
}

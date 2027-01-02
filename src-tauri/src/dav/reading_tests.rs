use super::*;
use crate::{
    library::sync::{
        manifest::{Manifest, Paths},
        scope::{Names, Root},
    },
    storage,
};
use oh_my_vditor::compare::{Action, Baseline, Checkpoint};
use remote::Remote;
use std::fs;

fn scenario<F: AsyncFn(&dyn Fn(&str) -> Remote, &serde_json::Value)>(test: F) -> serde_json::Value {
    use rustls::{
        pki_types::{pem::PemObject, CertificateDer},
        ClientConfig, RootCertStore,
    };
    use std::{
        io::{BufRead, BufReader, Write},
        process::{Command as Process, Stdio},
    };
    let mut proc = Process::new("wsl.exe")
        .args([
            "-d",
            "Ubuntu-24.04",
            "--exec",
            "python3",
            "-B",
            "-u",
            "tests/webdav/reading.py",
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
        let peer = |case: &str| {
            let port = if case == "R" {
                &setup["port"]
            } else {
                &setup["edge"]
            };
            Remote {
                s3: None,
                client: client.clone(),
                root: format!("https://127.0.0.1:{port}/{case}").parse().unwrap(),
                account: "A".into(),
                password: Secret::new(users["A"].clone()),
            }
        };
        test(&peer, &setup).await;
    });
    drop(input);
    let report: serde_json::Value = serde_json::from_str(&stream.next().unwrap().unwrap()).unwrap();
    assert!(proc.wait().unwrap().success());
    assert_eq!(report["unchanged"], true);
    assert_eq!(report["errors"], serde_json::json!([]));
    println!("DAV03 {report}");
    report
}

const SELF:&str="<response><href>/R/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>";
fn xml(rows: &str) -> String {
    format!("<multistatus xmlns=\"DAV:\">{rows}</multistatus>")
}
fn child(path: &str) -> String {
    format!("<response><href>{path}</href><propstat><prop><resourcetype/><getcontentlength>1</getcontentlength></prop><status>HTTP/1.1 200 OK</status></propstat></response>")
}
fn parse(data: &str) -> Result<usize> {
    listing::list(
        data.as_bytes(),
        &"https://example.invalid/R".parse().unwrap(),
        "",
        true,
    )
    .map(|r| r.len())
}

#[test]
fn dav03_paths() {
    let good = child("https://example.invalid/R/%E4%B8%AD%20+%23%25.md");
    assert_eq!(parse(&xml(&(good + &SELF.replace("/R/", "/R")))), Ok(2));
    for href in [
        "https://elsewhere.invalid/R/x",
        "https://example.invalid:8443/R/x",
        "https://user@example.invalid/R/x",
        "//example.invalid/R/x",
        "/R2/x",
        "/outside/x",
        "/R/%2f",
        "/R/%5c",
        "/R/%2e.",
        "/R/.",
        "/R/%252E%252e",
        "/R/%ff",
        "/R/name.",
        "/R/AUX.txt",
        "/R/%",
        "/R/%00",
        "/R/x/y",
        "/R/a?b",
    ] {
        assert!(
            parse(&xml(&(SELF.to_owned() + &child(href)))).is_err(),
            "{href}"
        );
    }
    for (a, b) in [("café.md", "cafe\u{301}.md"), ("a/b", "A/c"), ("d", "d/x")] {
        let mut names = Names::default();
        names.register(a, false).unwrap();
        assert_eq!(names.register(b, false), Err("collision"));
    }
}

#[test]
fn dav03_incomplete() {
    let item = child("/R/a.md");
    let both = xml(&(SELF.to_string() + &item));
    let entity = format!(
        "<!DOCTYPE x [<!ENTITY f SYSTEM \"https://127.0.0.1:1/\">]>{}",
        both.replace("a.md", "&f;")
    );
    for data in [
        entity,
        both.replace("200 OK", "403 Forbidden"),
        both.replace("200 OK", "404 Not Found"),
        both.replace("<getcontentlength>1</getcontentlength>", ""),
        xml(&item),
        both.replace(
            &item,
            "<response><href>/R/a</href><status>HTTP/1.1 403</status></response>",
        ),
        both.replace(&item, &(item.clone() + &item.replace(">1<", ">2<"))),
        both.replace("DAV:", "xxx"),
        both.replace(&item, SELF),
        both.replace(&item, "<next-page/>"),
        both.replace("a.md", "&x;"),
        both[..both.len() - 1].to_string(),
        "<".to_owned(),
        " ".repeat(listing::MAX_XML + 1),
        xml(&"<prop>".repeat(32)),
        xml(&"<response/>".repeat(listing::MAX_ITEMS + 2)),
    ] {
        assert!(parse(&data).is_err(), "{}", data.len());
    }
    assert_eq!(parse(&both), Ok(2));
}

#[test]
#[ignore = "isolated Apache"]
fn dav03_apache() {
    let report = scenario(async |peer, _| {
        let remote = peer("R");
        let view = remote
            .preview(&Manifest::default(), &Baseline::new(), &mut String::new())
            .await
            .unwrap();
        assert_eq!(view.remote, 2);
        assert_eq!(view.skipped.len(), 2);
        let step = view
            .plan
            .steps
            .iter()
            .find(|s| s.path == "项目 甲/深层/子目录/周报 +#100%.markdown")
            .unwrap();
        assert_eq!(
            step.expected.remote.as_ref().unwrap().sha256,
            hash(b"\xef\xbb\xbf# test\r\n")
        );
        assert_eq!(step.action, Action::Download);
    });
    let access = report["apache"].as_array().unwrap();
    assert_eq!(access.iter().filter(|v| *v == "PROPFIND 207").count(), 5);
    assert!(access
        .iter()
        .all(|v| matches!(v.as_str(), Some("PROPFIND 207" | "GET 200" | "OPTIONS 200"))));
}

fn notes() -> (tempfile::TempDir, Root, Manifest) {
    let temp = tempfile::tempdir().unwrap();
    for i in 0..5 {
        fs::write(temp.path().join(format!("{i}.md")), b"abc").unwrap();
    }
    let root = Root {
        path: temp.path().into(),
        id: storage::directory(temp.path()).unwrap().id,
    };
    let manifest = scan(&root);
    (temp, root, manifest)
}
fn scan(root: &Root) -> Manifest {
    Manifest::scan(root, &Paths::new(), &Paths::new()).unwrap()
}

#[test]
#[ignore = "isolated TLS"]
fn dav03_missing() {
    let report = scenario(async |peer, _| {
        let (_temp, root, local) = notes();
        let base: Baseline = local
            .files
            .iter()
            .map(|(p, e)| (p.clone(), Checkpoint::Present(e.content.clone())))
            .collect();
        let before = base.clone();
        let mut path = String::new();
        for (case, error) in [
            ("rootgone", "missing"),
            ("empty", "loss"),
            ("omitted", "omitted"),
            ("denied", "denied"),
            ("collision", "collision"),
            ("page", "incomplete"),
            ("deep", "depth"),
        ] {
            assert_eq!(
                peer(case)
                    .preview(&local, &base, &mut path)
                    .await
                    .unwrap_err(),
                error,
                "{case}"
            );
            if case == "collision" {
                assert_eq!(path, "0.MD")
            }
        }
        let result = peer("gone")
            .preview(&local, &base, &mut path)
            .await
            .unwrap();
        assert_eq!(result.plan.steps.len(), 1);
        assert_eq!(result.plan.steps[0].action, Action::DeleteLocal);
        assert_eq!(result.plan.steps[0].path, "4.md");
        assert!(peer("fixed")
            .preview(&local, &base, &mut path)
            .await
            .unwrap()
            .plan
            .steps
            .is_empty());
        assert_eq!(base, before);
        assert_eq!(scan(&root), local);
    });
    assert_eq!(report["hits"]["empty PROPFIND 0"], 6);
    assert_eq!(report["hits"]["omitted PROPFIND 0"], 2);
}

#[test]
#[ignore = "isolated Apache"]
fn dav03_probe_real() {
    let report = scenario(async |peer, _| {
        let remote = peer("R");
        let check = remote.probe(true).await;
        assert_eq!(check.failure, None, "{check:?}");
        assert!(check.directory.is_some() && check.possible_file.is_none());
    });
    assert_eq!(report["dirs"], 1);
    assert_eq!(report["empty"], true);
}
#[test]
#[ignore = "isolated TLS"]
fn dav03_probe_faults() {
    let report = scenario(async |peer, _| {
        assert_eq!(
            peer("probe-cancel").probe(false).await.failure,
            Some("cancelled")
        );
        let view = peer("fixed")
            .preview(&Manifest::default(), &Baseline::new(), &mut String::new())
            .await
            .unwrap();
        let json = serde_json::to_string(&view).unwrap();
        assert!(!json.contains("ticket") && !json.contains("token"));
        for (case, error) in [
            ("busy", "occupied"),
            ("weak", "weak"),
            ("none", "weak"),
            ("ignore", "mismatch"),
            ("wrong", "mismatch"),
            ("old-GET", "unsafe"),
            ("old-PUT", "unsafe"),
            ("old-DELETE", "unsafe"),
        ] {
            let check = peer(&format!("probe-{case}")).probe(true).await;
            assert_eq!(check.failure, Some(error), "{case}");
            assert_eq!(check.possible_file.is_some(), case != "busy");
        }
    });
    assert!(report["hits"]
        .as_object()
        .unwrap()
        .keys()
        .all(|k| !k.starts_with("probe-cancel") && k != "probe-busy MKCOL "));
    assert_eq!(report["remains"].as_array().unwrap().len(), 7);
}
#[test]
#[ignore = "isolated TLS"]
fn dav03_content() {
    let report = scenario(async |peer, setup| {
        let (_temp, root, local) = notes();
        let mut path = String::new();
        let base = Baseline::new();
        for (case, error) in [
            ("change", "changed"),
            ("drift", "changed"),
            ("weak", "changed"),
            ("oversize", "oversize"),
            ("signature", "image"),
            ("badpng", "image"),
            ("invalid", "utf8"),
            ("unreadable", "denied"),
            ("nul", "attachment"),
        ] {
            assert_eq!(
                peer(case)
                    .preview(&local, &base, &mut path)
                    .await
                    .unwrap_err(),
                error,
                "{case}"
            );
        }
        let images = peer("types")
            .preview(&Manifest::default(), &base, &mut path)
            .await
            .unwrap();
        assert_eq!(images.remote, 3);
        for step in images.plan.steps {
            assert_eq!(
                setup["hashes"][&step.path],
                step.expected.remote.unwrap().sha256
            );
        }
        let fixed = peer("fixed")
            .preview(&local, &base, &mut path)
            .await
            .unwrap();
        assert!(fixed.plan.steps.iter().all(|s| s.action == Action::Align));
        let no_tag = peer("none")
            .preview(&local, &base, &mut path)
            .await
            .unwrap();
        assert_eq!(no_tag.weak.len(), 5);
        assert_eq!(no_tag.plan, fixed.plan);
        assert_eq!(scan(&root), local);
        let mut other = local.clone();
        other.files.get_mut("1.md").unwrap().content.sha256 = hash(b"xyz");
        let diff = peer("fixed")
            .preview(&other, &base, &mut path)
            .await
            .unwrap();
        let conflicts = diff
            .plan
            .steps
            .iter()
            .filter(|s| s.action == Action::Conflict)
            .collect::<Vec<_>>();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].path, "1.md");
    });
    assert_eq!(report["hits"]["none GET "], 10);
    assert!(report["hits"]["oversize GET "].is_null());
}
#[test]
#[ignore = "128 MiB isolated TLS"]
fn dav03_limit() {
    scenario(async |peer, _| {
        let large = peer("large")
            .preview(&Manifest::default(), &Baseline::new(), &mut String::new())
            .await
            .unwrap();
        let file = large.plan.steps[0].expected.remote.as_ref().unwrap();
        assert_eq!(file.bytes, 128 * 1024 * 1024);
        assert_eq!(
            file.sha256,
            "eadaaf6bbacea8cabc6b4c3def3d1e4c76577249c01c0065bd9dd78a1c5a47b5"
        );
    });
}

#[test]
#[ignore = "isolated TLS"]
fn dav03_rotating_strong_version() {
    let report = scenario(async |peer, _| {
        let (_temp, root, local) = notes();
        let remote = peer("rotate");
        let mut path = String::new();
        let base = Baseline::new();
        let first = remote.preview(&local, &base, &mut path).await.unwrap();
        let second = remote.preview(&local, &base, &mut path).await.unwrap();
        assert!(first.weak.is_empty() && second.weak.is_empty());
        assert_eq!(first.plan.steps.len(), 5);
        assert!(first.plan.steps.iter().all(|s| s.action == Action::Align));
        assert_eq!(first.plan, second.plan);
        assert_eq!(scan(&root), local);
    });
    assert_eq!(report["hits"]["rotate OPTIONS "], 2);
    assert_eq!(report["hits"]["rotate GET "], 10);
}

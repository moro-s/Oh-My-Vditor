use super::*;
use crate::{
    library::dav::transfer::{Approval, Guard, Session},
    storage,
};
use serde_json::json;
use std::{fs, path::Path};

struct OnlySamples;
impl Guard for OnlySamples {
    fn check(&mut self, stage: &str, path: &str) -> Result<()> {
        if matches!(stage, "submit" | "commit-local") && !matches!(path, BASIC | CAS) {
            return Err("scope");
        }
        Ok(())
    }
}

fn session(run: &Run, home: &Path, name: &str) -> Result<Session> {
    let dir = |label: &str| -> Result<scope::Root> {
        let path = home.join(label);
        fs::create_dir(&path).map_err(|_| "local")?;
        let id = storage::directory(&path).map_err(|_| "local")?.id.clone();
        Ok(scope::Root { path, id })
    };
    let target = run.bucket.target.clone();
    Session::qualified(
        dir(name)?,
        dir(&format!("private-{name}"))?,
        remote::Remote {
            client: run.client.clone(),
            root: target.root()?,
            account: "fixture".into(),
            password: Secret::default(),
            s3: Some(Bucket {
                mode: Mode::Compatible,
                target,
                login: run.bucket.login.clone(),
            }),
        },
        Uuid::new_v4(),
    )
}

async fn sync(s: &mut Session, operation: &str, count: usize, merge: Option<String>) -> Result<()> {
    let view = s.preview().await?;
    let steps = view["plan"]["steps"].as_array().ok_or("steps")?;
    if steps.len() != count
        || steps.iter().any(|step| {
            step["action"] != operation || !matches!(step["path"].as_str(), Some(BASIC | CAS))
        })
    {
        return Err("plan");
    }
    let mut token = serde_json::from_value(view["token"].clone()).map_err(|_| "token")?;
    if let Some(text) = merge {
        let choices = serde_json::from_value(json!({"decisions":{(BASIC):{"merge":text}}}))
            .map_err(|_| "choices")?;
        let review = s.review(token, choices).await?;
        if review["writable"] != true {
            return Err("review");
        }
        token = serde_json::from_value(review["token"].clone()).map_err(|_| "token")?;
    }
    let mut approval = Approval {
        updates: true,
        ..Default::default()
    };
    if operation == "delete_remote" {
        approval.confirm_deletes.insert(CAS.into());
    }
    let out = s.confirm(token, approval, &mut OnlySamples).await;
    if let Some(code) = out.error {
        return Err(code);
    }
    if s.status()?.1 {
        return Err("pending");
    }
    Ok(())
}

pub(super) async fn exercise(run: &Run<'_>) -> Result<()> {
    let tmp = tempfile::tempdir().map_err(|_| "local")?;
    let home = tmp.path();
    let mut a = session(run, home, "A")?;
    let mut b = session(run, home, "B")?;
    let file = |side: &str, name: &str| home.join(side).join(name);
    let check = |side: &str, name: &str, n| -> Result<()> {
        if fs::read(file(side, name)).map_err(|_| "local")? != run.bytes(n) {
            return Err("mismatch");
        }
        Ok(())
    };
    for name in [BASIC, CAS] {
        fs::write(file("A", name), run.bytes(1)).map_err(|_| "local")?;
    }
    sync(&mut a, "upload", 2, None).await?;
    run.expect(BASIC, 1).await?;
    run.expect(CAS, 1).await?;
    sync(&mut b, "download", 2, None).await?;
    check("B", BASIC, 1)?;
    check("B", CAS, 1)?;
    println!("OSS result pair-download");
    fs::write(file("A", BASIC), run.bytes(2)).map_err(|_| "local")?;
    fs::write(file("B", BASIC), run.bytes(3)).map_err(|_| "local")?;
    sync(&mut a, "upload", 1, None).await?;
    run.expect(BASIC, 2).await?;
    sync(
        &mut b,
        "conflict",
        1,
        Some(String::from_utf8(run.bytes(4)).map_err(|_| "local")?),
    )
    .await?;
    run.expect(BASIC, 4).await?;
    sync(&mut a, "download", 1, None).await?;
    check("A", BASIC, 4)?;
    check("B", BASIC, 4)?;
    println!("OSS result pair-merged");
    for s in [&mut a, &mut b] {
        sync(s, "", 0, None).await?;
        sync(s, "", 0, None).await?;
    }
    println!("OSS result pair-converged");
    run.expect(CAS, 1).await?;
    fs::remove_file(file("A", CAS)).map_err(|_| "local")?;
    sync(&mut a, "delete_remote", 1, None).await?;
    run.bucket.missing(run.client, CAS).await?;
    run.expect(BASIC, 4).await?;
    println!("OSS result pair-deleted");
    Ok(())
}

#[test]
#[ignore]
fn s3_compatible_pair() {
    tauri::async_runtime::block_on(async {
        let mut lab = super::super::tests::Lab::new(false);
        lab.control(json!({"mode":"no-conditions"}));
        assert_eq!(
            super::exercise(&lab.bucket(), &lab.client, true).await,
            Ok(true)
        );
        let after = lab.control(json!({}));
        assert_eq!(after["files"], json!({"outside/control":hash("unchanged")}));
        assert_eq!(after["writes"], 6);
    });
}

#[test]
#[ignore]
fn s3_independent_compatible_pair() {
    tauri::async_runtime::block_on(async {
        let mut lab = super::super::tests::Lab::new(true);
        assert_eq!(
            super::exercise(&lab.bucket(), &lab.client, true).await,
            Ok(true)
        );
        let after = lab.control(json!({"disk":"inspect"}));
        assert_eq!(after["files"], json!({}));
        assert_eq!(after["writes"], 6);
    });
}

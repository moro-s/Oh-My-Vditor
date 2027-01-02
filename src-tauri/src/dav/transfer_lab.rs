//! Test-only single-use grants. The desktop has no
//! way to supply a root, CA, fault, endpoint or guard to the transfer engine.
use super::{
    http,
    remote::Remote,
    transfer::{advice, Approval, Choices, Guard, Session},
    Result, Secret,
};
use crate::{library::sync::scope::Root, storage};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{Read, Write},
};
use uuid::Uuid;

#[derive(Deserialize)]
struct Grant {
    run: Uuid,
    ticket: Uuid,
    side: String,
    home: storage::Id,
    profile: storage::Id,
    parents: std::collections::HashMap<String, storage::Id>,
    local: storage::Id,
    ca: String,
    port: u16,
    password: Uuid,
    case: Uuid,
}
impl Grant {
    fn start(self) -> Result<(Session, storage::Parent)> {
        use rustls::{
            pki_types::{pem::PemObject, CertificateDer},
            ClientConfig, RootCertStore,
        };
        use rustls_platform_verifier::ConfigVerifierExt;
        if !matches!(self.side.as_str(), "A" | "B") {
            return Err("grant");
        }
        let home = Root {
            path: std::env::temp_dir().join(format!("omv-sync-{}", self.run)),
            id: self.home,
        };
        let pin = home.pin()?;
        let local = Root {
            path: home.path.join(&self.side),
            id: self.local,
        };
        let private = Root {
            path: home.path.join(format!("P{}", self.side)),
            id: self.profile,
        };
        let _p = private.pin()?;
        let _l = local.pin()?;
        let path = private.path.join(format!("{}.grant", self.ticket));
        let (file, _) = storage::binary(&path).map_err(|_| "grant")?;
        let mut text = String::new();
        file.take(256)
            .read_to_string(&mut text)
            .map_err(|_| "grant")?;
        if text != format!("{}:R:{}", self.run, self.ticket) {
            return Err("grant");
        }
        File::create_new(path.with_extension("used")).map_err(|_| "grant")?;
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(self.ca.as_bytes()).map_err(|_| "tls")?)
            .map_err(|_| "tls")?;
        let config = ClientConfig::builder_with_provider(
            ClientConfig::with_platform_verifier()
                .map_err(|_| "tls")?
                .crypto_provider()
                .clone(),
        )
        .with_safe_default_protocol_versions()
        .map_err(|_| "tls")?
        .with_root_certificates(roots)
        .with_no_client_auth();
        let remote = Remote {
            s3: None,
            client: http::client(config)?,
            root: format!("https://127.0.0.1:{}/R/{}", self.port, self.case)
                .parse()
                .map_err(|_| "url")?,
            account: self.side,
            password: Secret::new(self.password.to_string()),
        };
        let mut session = Session::qualified(local, private, remote, self.case)?;
        session.folders = self.parents;
        Ok((session, pin))
    }
}
fn send(value: Value) {
    println!("DAV04 {value}");
    std::io::stdout().flush().unwrap();
}
fn receive<T: serde::de::DeserializeOwned>() -> Option<T> {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}
#[derive(Deserialize)]
struct Pause {
    at: String,
    path: String,
}
impl Guard for Option<Pause> {
    fn check(&mut self, stage: &str, path: &str) -> Result<()> {
        if self
            .as_ref()
            .is_some_and(|p| p.at == stage && p.path == path)
        {
            *self = None;
            send(json!({"pause":stage}));
            match receive::<String>().as_deref() {
                Some("continue") => (),
                Some("cancel") => return Err("cancelled"),
                Some("stage-error") => return Err("no-space"),
                Some("truncate") if stage == "stage" => return Err("truncate-test-output"),
                Some("flush-error") if stage == "stage" => return Err("flush"),
                _ => return Err("dirty"),
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Request {
    Preview {
        #[serde(default)]
        images: bool,
    },
    Interruptible {
        token: Option<Uuid>,
    },
    Review {
        token: Uuid,
        choices: Choices,
    },
    Recover,
    Rebuild,
    ExportLocal {
        path: String,
    },
    Requalify,
    Cancel,
    Confirm {
        token: Uuid,
        approval: Approval,
        pause: Option<Pause>,
    },
}
#[test]
#[ignore = "only via the local DAV04 fixture"]
fn dav04_worker() {
    let grant: Grant = receive().expect("missing grant");
    tauri::async_runtime::block_on(async {
        let (mut session, _pin) = grant.start().expect("invalid isolated grant");
        send(json!({"ready":true}));
        while let Some(req) = receive::<Request>() {
            let result = match req {
                Request::Preview { images } => {
                    session.siblings = images;
                    session.preview().await
                }
                Request::Interruptible { token } => {
                    let (tx, rx) = tokio::sync::oneshot::channel();
                    std::thread::spawn(move || {
                        let _ = receive::<String>();
                        let _ = tx.send(());
                    });
                    super::transfer::cancellable(
                        async {
                            if let Some(id) = token {
                                Ok(json!(
                                    session
                                        .confirm(
                                            id,
                                            Approval {
                                                updates: true,
                                                ..Default::default()
                                            },
                                            &mut None
                                        )
                                        .await
                                ))
                            } else {
                                session.preview().await
                            }
                        },
                        rx,
                    )
                    .await
                }
                Request::Recover => session.recover().await,
                Request::Review { token, choices } => session.review(token, choices).await,
                Request::Rebuild => session.rebuild(),
                Request::ExportLocal { path } => session.export_local(&path),
                Request::Requalify => session.requalify().await.map(|r| json!(r)),
                Request::Cancel => {
                    session.cancel();
                    Ok(json!({}))
                }
                Request::Confirm {
                    token,
                    approval,
                    mut pause,
                } => Ok(json!(session.confirm(token, approval, &mut pause).await)),
            };
            let mut response = result.unwrap_or_else(|code| json!({"error":code}));
            if let Some(code) = response["error"].as_str() {
                response["next"] = json!(advice(code));
            }
            send(response);
        }
    });
}

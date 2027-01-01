//! Disposable self-test only. No arbitrary destination, no collection DELETE,
//! no retry of writes and no persisted authorization for later operations.
use super::{
    http,
    listing::strong,
    remote::{self, Remote},
    Result,
};
use serde::Serialize;
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, Serialize, Default)]
pub struct Report {
    pub failure: Option<&'static str>,
    pub directory: Option<String>,
    pub possible_file: Option<String>,
}

impl Remote {
    async fn read_probe(&self, path: &str, bytes: &str, expected: Option<&str>) -> Result<String> {
        for attempt in 0..2 {
            let mut req = self.request("GET", path, false)?;
            if let Some(value) = expected {
                req = req.header("If-Match", value)
            }
            let mut r = req.send().await.map_err(http::transport)?;
            remote::status(&r, &[200])?;
            remote::original(&r)?;
            let version = remote::tag(&r)?.unwrap_or_default().to_owned();
            let mut rest = bytes.as_bytes();
            while let Some(chunk) = r.chunk().await.map_err(http::transport)? {
                rest = rest.strip_prefix(chunk.as_ref()).ok_or("mismatch")?;
            }
            if !rest.is_empty() {
                return Err("mismatch");
            }
            if expected.is_some_and(|v| v != version) {
                return Err("changed");
            }
            if strong(&version) {
                return Ok(version);
            }
            // Some servers only emit strong versions after timestamp granularity has elapsed.
            if attempt == 0 && version.starts_with("W/") {
                tokio::time::sleep(Duration::from_secs(2)).await;
            } else {
                return Err("weak");
            }
        }
        Err("weak")
    }

    async fn exercise(&self, report: &mut Report) -> Result<()> {
        self.check_root().await?;
        let dir = format!(".omv-dav-{}", Uuid::new_v4());
        match self.props(&dir, true, false).await {
            Err("missing") => (),
            Ok(_) => return Err("occupied"),
            Err(e) => return Err(e),
        }
        report.directory = Some(dir.clone());
        let r = self
            .request("MKCOL", &dir, true)?
            .header("If-None-Match", "*")
            .send()
            .await
            .map_err(http::transport)?;
        remote::status(&r, &[201])?;
        if self.props(&dir, true, true).await?.len() != 1 {
            return Err("occupied");
        }
        let path = format!("{dir}/{}.txt", Uuid::new_v4());
        let first = Uuid::new_v4().to_string();
        let second = format!("new-{}", Uuid::new_v4());
        report.possible_file = Some(path.clone());
        let create = |data: String| {
            self.request("PUT", &path, false)
                .map(|req| req.header("If-None-Match", "*").body(data))
        };
        let r = create(first.clone())?
            .send()
            .await
            .map_err(http::transport)?;
        remote::status(&r, &[201])?;
        let old = self.read_probe(&path, &first, None).await?;
        let r = create("duplicate".to_owned())?
            .send()
            .await
            .map_err(http::transport)?;
        self.read_probe(&path, &first, Some(&old)).await?;
        if r.status() != 412 {
            return Err("unsafe");
        }
        let r = self
            .request("PUT", &path, false)?
            .header("If-Match", &old)
            .body(second.clone())
            .send()
            .await
            .map_err(http::transport)?;
        remote::status(&r, &[200, 204])?;
        let new = self.read_probe(&path, &second, None).await?;
        if new == old {
            return Err("unsafe");
        }
        for method in ["GET", "PUT", "DELETE"] {
            let mut req = self.request(method, &path, false)?.header("If-Match", &old);
            if method == "PUT" {
                req = req.body("stale")
            }
            let r = req.send().await.map_err(http::transport)?;
            self.read_probe(&path, &second, Some(&new)).await?;
            if r.status() != 412 {
                return Err("unsafe");
            }
        }
        let r = self
            .request("DELETE", &path, false)?
            .header("If-Match", &new)
            .send()
            .await
            .map_err(http::transport)?;
        remote::status(&r, &[200, 204])?;
        let r = self
            .request("GET", &path, false)?
            .send()
            .await
            .map_err(http::transport)?;
        remote::status(&r, &[404])?;
        if self.props(&dir, true, true).await?.len() != 1 {
            return Err("occupied");
        }
        report.possible_file = None;
        Ok(())
    }

    pub(super) async fn probe(&self, confirmed: bool) -> Report {
        let mut report = Report::default();
        report.failure = if confirmed {
            self.exercise(&mut report).await.err()
        } else {
            Some("cancelled")
        };
        report
    }
}

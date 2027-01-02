//! S3 uses the existing workspace, comparison and transfer journals.
//! Only this adapter knows about buckets, object keys and SigV4.
mod inventory;
mod multipart;
#[cfg(test)]
mod oss_fixture;
pub mod settings;
#[cfg(test)]
mod tests;
use super::{
    hash, http,
    listing::{self, Item},
    remote, Result, Secret,
};
use crate::library::sync::scope;
use aws_sigv4::{http_request::*, sign::v4};
pub(super) use multipart::Upload;
use reqwest::{Client, Response, Url};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, time::SystemTime};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Target {
    endpoint: String,
    bucket: String,
    region: String,
    prefix: String,
    virtual_host: bool,
}

fn encode(text: &str) -> String {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    const SET: &percent_encoding::AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~');
    utf8_percent_encode(text, SET).to_string()
}
fn key(text: &str) -> String {
    text.split('/').map(encode).collect::<Vec<_>>().join("/")
}
impl Target {
    // OSS can report the location as oss-cn-... while AWS SDK region IDs
    // use cn-... . Only allow aliases for the exact regional OSS host.
    fn oss_region(&self) -> Option<&str> {
        let host = self
            .endpoint
            .trim_end_matches('/')
            .strip_prefix("https://")?
            .strip_suffix(".aliyuncs.com")?;
        let region = host
            .strip_prefix("s3.")
            .unwrap_or(host)
            .strip_prefix("oss-")?;
        if region.ends_with("-internal")
            || !region.contains('-')
            || !region
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        {
            return None;
        }
        Some(region)
    }
    fn matches_region(&self, reported: &str) -> bool {
        self.region == reported
            || self.oss_region().is_some_and(|region| {
                self.virtual_host
                    && self.region.strip_prefix("oss-").unwrap_or(&self.region) == region
                    && reported.strip_prefix("oss-").unwrap_or(reported) == region
            })
    }
    fn url(&self) -> Result<Url> {
        let mut u = Url::parse(&self.endpoint).map_err(|_| "invalid")?;
        let host = u.host_str().ok_or("invalid")?.to_owned();
        let valid = |s: &str| {
            s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && !s.starts_with('-')
                && !s.ends_with('-')
        };
        if u.scheme() != "https"
            || !u.username().is_empty()
            || u.password().is_some()
            || u.origin().ascii_serialization() != self.endpoint.trim_end_matches('/')
            || self.endpoint.ends_with("//")
            || u.path() != "/"
            || u.query().is_some()
            || u.fragment().is_some()
            || !(3..=63).contains(&self.bucket.len())
            || !self
                .bucket
                .split('.')
                .all(|part| !part.is_empty() && valid(part))
            || self.bucket.parse::<std::net::Ipv4Addr>().is_ok()
            || !(1..=63).contains(&self.region.len())
            || !valid(&self.region)
            || self.prefix.is_empty()
            || self.prefix.len() > 512
            || self.prefix.split('/').any(scope::excluded)
            || self
                .prefix
                .split('/')
                .any(|p| p.eq_ignore_ascii_case("joplin"))
        {
            return Err("invalid");
        }
        scope::validate(&self.prefix)?;
        if let Some(region) = self.oss_region() {
            if !self.virtual_host
                || self.region.strip_prefix("oss-").unwrap_or(&self.region) != region
            {
                return Err("oss");
            }
        }
        if self.virtual_host {
            if u.domain().is_none() || self.bucket.contains('.') {
                return Err("invalid");
            }
            u.set_host(Some(&format!("{}.{}", self.bucket, host)))
                .map_err(|_| "invalid")?;
        } else {
            u.set_path(&format!("/{}/", self.bucket));
        }
        Ok(u)
    }
    fn root(&self) -> Result<Url> {
        self.url()?
            .join(&(key(&self.prefix) + "/"))
            .map_err(|_| "invalid")
    }
    fn fingerprint(&self) -> String {
        hash(serde_json::to_vec(self).expect("target strings"))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    ReadOnly,
    Conditional,
    Compatible,
}

pub(super) struct Bucket {
    pub(super) mode: Mode,
    target: Target,
    // Transient test credentials or a saved Windows credential, never part of Target.
    login: Secret,
}
impl Bucket {
    fn object(&self, path: &str) -> Result<Url> {
        scope::validate(path)?;
        if self.target.prefix.len() + 1 + path.len() > 1024 {
            return Err("path");
        }
        let mut url = self.target.root()?;
        url.set_path(&format!("{}{}", url.path(), key(path)));
        Ok(url)
    }

    async fn send(
        &self,
        client: &Client,
        method: &str,
        path: &str,
        query: &[(&str, &str)],
        condition: Option<(&str, &str)>,
        body: Vec<u8>,
    ) -> Result<Response> {
        let mut url = if path.is_empty() {
            self.target.url()?
        } else {
            self.object(path)?
        };
        if !query.is_empty() {
            let q = query
                .iter()
                .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
                .collect::<Vec<_>>()
                .join("&");
            url.set_query(Some(&q));
        }
        let (id, password) = self.login.split_once('\n').ok_or("credentials")?;
        let identity =
            aws_credential_types::Credentials::new(id, password, None, None, "windows").into();
        let mut settings = SigningSettings::default();
        settings.percent_encoding_mode = PercentEncodingMode::Single;
        settings.uri_path_normalization_mode = UriPathNormalizationMode::Disabled;
        settings.payload_checksum_kind = PayloadChecksumKind::XAmzSha256;
        let params = v4::SigningParams::builder()
            .identity(&identity)
            .name("s3")
            .region(self.target.oss_region().unwrap_or(&self.target.region))
            .time(SystemTime::now())
            .settings(settings)
            .build()
            .map_err(|_| "credentials")?
            .into();
        let input = SignableRequest::new(
            method,
            url.as_str(),
            condition.into_iter(),
            SignableBody::Bytes(&body),
        )
        .map_err(|_| "invalid")?;
        let (headers, _) = sign(input, &params)
            .map_err(|_| "credentials")?
            .into_parts();
        let mut req = client
            .request(method.parse().map_err(|_| "invalid")?, url)
            .header("Cache-Control", "no-cache");
        if let Some((name, value)) = condition {
            req = req.header(name, value)
        }
        for (name, value) in headers.headers() {
            let mut h = reqwest::header::HeaderValue::from_str(value).map_err(|_| "credentials")?;
            h.set_sensitive(true);
            req = req.header(name, h);
        }
        if matches!(method, "PUT" | "POST") {
            req = req.body(body)
        }
        let response = req.send().await.map_err(http::transport)?;
        if response.status().is_redirection() {
            return Err("redirect");
        }
        if response
            .headers()
            .get_all("x-amz-bucket-region")
            .iter()
            .any(|r| {
                !r.to_str()
                    .is_ok_and(|value| self.target.matches_region(value))
            })
        {
            return Err("region");
        }
        Ok(response)
    }
    pub(super) async fn get(&self, client: &Client, path: &str, version: &str) -> Result<Response> {
        self.send(
            client,
            "GET",
            path,
            &[],
            (self.mode == Mode::Conditional).then_some(("if-match", version)),
            vec![],
        )
        .await
    }
    pub(super) async fn head(&self, client: &Client, path: &str) -> Result<Item> {
        let r = self.send(client, "HEAD", path, &[], None, vec![]).await?;
        remote::status(&r, &[200])?;
        remote::original(&r)?;
        let size = r
            .headers()
            .get("content-length")
            .and_then(|h| h.to_str().ok()?.parse().ok())
            .ok_or("size")?;
        Ok(Item {
            dir: false,
            bytes: Some(size),
            tag: Some(etag(&r)?),
        })
    }
    pub(super) async fn missing(&self, client: &Client, path: &str) -> Result<()> {
        match self.head(client, path).await {
            Err("missing") => Ok(()),
            Err(e) => Err(e),
            Ok(_) => Err("omitted"),
        }
    }
    // Verify each precondition against a unique disposable key. This function is
    // reachable in a release build only after admission and native confirmation.
    async fn probe(&self, client: &Client) -> Result<()> {
        self.inventory(client).await?;
        let path = format!(".omv-probe-{}", uuid::Uuid::new_v4());
        let create = Some(("if-none-match", "*"));
        let one = self
            .send(client, "PUT", &path, &[], create, vec![1])
            .await?;
        remote::status(&one, &[200])?;
        let old = etag(&one)?;
        let duplicate = self
            .send(client, "PUT", &path, &[], create, vec![2])
            .await?;
        remote::status(&duplicate, &[412])?;
        let stale = Some(("if-match", old.as_str()));
        let two = self.send(client, "PUT", &path, &[], stale, vec![2]).await?;
        remote::status(&two, &[200])?;
        let current = etag(&two)?;
        if old == current {
            return Err("unsafe");
        }
        for method in ["PUT", "DELETE"] {
            let r = self
                .send(
                    client,
                    method,
                    &path,
                    &[],
                    stale,
                    if method == "PUT" { vec![3] } else { vec![] },
                )
                .await?;
            remote::status(&r, &[412])?;
        }
        let read = self.get(client, &path, &current).await?;
        remote::status(&read, &[200])?;
        if etag(&read)? != current || limited(read).await? != [2] {
            return Err("unsafe");
        }
        let remove = self
            .send(
                client,
                "DELETE",
                &path,
                &[],
                Some(("if-match", &current)),
                vec![],
            )
            .await?;
        remote::status(&remove, &[204])?;
        self.missing(client, &path).await
    }
}
fn etag(r: &Response) -> Result<String> {
    remote::tag(r)?
        .filter(|v| listing::strong(v) && v.len() > 2)
        .map(str::to_owned)
        .ok_or("weak")
}
async fn limited(mut response: Response) -> Result<Vec<u8>> {
    remote::original(&response)?;
    let mut data = vec![];
    while let Some(chunk) = response.chunk().await.map_err(http::transport)? {
        if data.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err("limit");
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}
async fn xml<T: serde::de::DeserializeOwned>(r: Response, root: &str) -> Result<T> {
    remote::status(&r, &[200])?;
    let data = limited(r).await?;
    let mut reader = quick_xml::Reader::from_reader(data.as_slice());
    use quick_xml::events::Event;
    let mut depth = 0usize;
    let mut found = false;
    loop {
        match reader.read_event().map_err(|_| "incomplete")? {
            Event::Start(e) => {
                if depth == 0 {
                    if found || e.name().as_ref() != root {
                        return Err("incomplete");
                    }
                    found = true;
                }
                depth += 1;
                if depth > 16 {
                    return Err("limit");
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or("incomplete")?,
            Event::Eof if found && depth == 0 => break,
            Event::DocType(_) | Event::Eof => return Err("incomplete"),
            Event::Text(t) if depth == 0 && !t.as_ref().trim().is_empty() => {
                return Err("incomplete")
            }
            Event::Empty(_) if depth == 0 => return Err("incomplete"),
            _ => (),
        }
    }
    quick_xml::de::from_reader(data.as_slice()).map_err(|_| "incomplete")
}

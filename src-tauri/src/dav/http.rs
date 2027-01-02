//! One credentialed Depth:0 request. Neither a listing nor a write probe.
use super::{Draft, Result, Secret};
use percent_encoding::percent_decode_str;
use quick_xml::{events::Event, name::ResolveResult, NsReader};
use reqwest::{Client, Url};
use rustls_platform_verifier::ConfigVerifierExt;
use std::{error::Error, time::Duration};

fn decoded(s: &str) -> Result<String> {
    let s = percent_decode_str(s).decode_utf8().map_err(|_| "invalid")?;
    if s.trim() != s
        || s.is_empty()
        || matches!(s.as_ref(), "." | "..")
        || s.contains(['\\', '/', '#', '?', '%'])
        || s.chars().any(char::is_control)
    {
        return Err("invalid");
    }
    Ok(s.into_owned())
}
impl Draft {
    pub(super) fn normalize(&self) -> Result<(Self, Url)> {
        let Self {
            service,
            directory,
            account,
        } = self;
        if service.len() + directory.len() > 2048
            || service.contains(['\\', '#', '?', '@'])
            || service.chars().any(char::is_whitespace)
            || service.chars().any(char::is_control)
            || directory.starts_with('/')
            || directory.contains(':')
            || directory.ends_with('/')
            || account.trim() != account
            || account.is_empty()
            || account.len() > 256
            || account.contains(':')
            || account.chars().any(char::is_control)
        {
            return Err("invalid");
        }
        // Validate raw components before the URL parser can erase dot segments.
        let raw = service.strip_prefix("https://").ok_or("invalid")?;
        let (authority, path) = raw.split_once('/').unwrap_or((raw, ""));
        if authority.is_empty() || authority.contains('%') || authority.ends_with(':') {
            return Err("invalid");
        }
        let mut url = Url::parse(&format!("https://{authority}/")).map_err(|_| "invalid")?;
        if !url.has_host() || url.password().is_some() || !url.username().is_empty() {
            return Err("invalid");
        }
        if !path.is_empty() {
            for part in path.strip_suffix('/').unwrap_or(path).split('/') {
                url.path_segments_mut()
                    .map_err(|_| "invalid")?
                    .push(&decoded(part)?);
            }
        }
        let service = url.as_str().trim_end_matches('/').to_owned();
        let parts = directory
            .split('/')
            .map(decoded)
            .collect::<Result<Vec<_>>>()?;
        url.path_segments_mut()
            .map_err(|_| "invalid")?
            .extend(&parts);
        if url.as_str().len() > 900 {
            return Err("invalid");
        }
        Ok((
            Self {
                service,
                directory: parts.join("/"),
                account: account.clone(),
            },
            url,
        ))
    }
}

pub(super) fn system() -> Result<Client> {
    #[cfg(test)]
    if let Some(client) = super::tests::DESKTOP.get() {
        return Ok(client.clone());
    }
    let tls = rustls::ClientConfig::with_platform_verifier().map_err(|_| "tls")?;
    client(tls)
}
pub(super) fn client(tls: rustls::ClientConfig) -> Result<Client> {
    configured(tls, 5)
}
// The Git server may spend several seconds checking or creating the pack
// before sending its first byte. Keep the same TLS and total time budget.
pub(super) fn git_pack() -> Result<Client> {
    #[cfg(test)]
    if let Some(client) = super::tests::GIT_PACK.get() {
        return Ok(client.clone());
    }
    configured(
        rustls::ClientConfig::with_platform_verifier().map_err(|_| "tls")?,
        25,
    )
}
pub(super) fn configured(tls: rustls::ClientConfig, read_seconds: u64) -> Result<Client> {
    Client::builder()
        .use_preconfigured_tls(tls)
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(read_seconds))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "tls")
}
pub(super) fn transport(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        return "timeout";
    }
    let mut source: Option<&(dyn Error + 'static)> = Some(&error);
    while let Some(e) = source {
        if e.is::<rustls::Error>()
            || e.downcast_ref::<std::io::Error>()
                .is_some_and(|io| io.kind() == std::io::ErrorKind::InvalidData)
        {
            return "tls";
        }
        source = e
            .downcast_ref::<std::io::Error>()
            .and_then(|io| io.get_ref().map(|nested| nested as &(dyn Error + 'static)))
            .or_else(|| e.source())
    }
    "offline"
}
const BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:current-user-privilege-set/></D:prop></D:propfind>"#;
#[derive(PartialEq, Debug)]
pub(super) enum Access {
    ReadOnly,
    Unverified,
}

pub(super) async fn check(
    client: &Client,
    url: Url,
    account: &str,
    password: &Secret,
) -> Result<Access> {
    let mut response = client
        .request(
            reqwest::Method::from_bytes(b"PROPFIND").unwrap(),
            url.clone(),
        )
        .header("Depth", "0")
        .header("Content-Type", "application/xml; charset=utf-8")
        .basic_auth(account, Some(password.as_str()))
        .body(BODY)
        .send()
        .await
        .map_err(transport)?;
    match response.status().as_u16() {
        207 => (),
        300..=399 => return Err("redirect"),
        401 => return Err("auth"),
        403 => return Err("denied"),
        404 => return Err("missing"),
        405 | 501 => return Err("unsupported"),
        _ => return Err("response"),
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport)? {
        if data.len() + chunk.len() > 1024 * 1024 {
            return Err("response");
        }
        data.extend_from_slice(&chunk);
    }
    collection(&data, &url)
}

pub(super) fn collection(data: &[u8], url: &Url) -> Result<Access> {
    let mut reader = NsReader::from_reader(data);
    reader.config_mut().expand_empty_elements = true;
    let mut path = Vec::<Vec<u8>>::new();
    let mut href = String::new();
    let mut status = String::new();
    let (mut responses, mut hrefs, mut roots) = (0, 0, 0);
    let (mut kind, mut found) = (None, None);
    let mut prop_status = None;
    let mut access = Access::Unverified;
    let mut read = false;
    let mut write = false;
    loop {
        let (ns, ev) = reader.read_resolved_event().map_err(|_| "response")?;
        match ev {
            Event::Start(e) => {
                if path.len() >= 32 {
                    return Err("response");
                }
                let dav = matches!(ns,ResolveResult::Bound(ref n) if n.as_ref()=="DAV:");
                let name = if dav {
                    e.local_name().as_ref().as_bytes().to_vec()
                } else {
                    vec![]
                };
                if path.is_empty() {
                    roots += 1;
                    if name != b"multistatus" {
                        return Err("response");
                    }
                }
                path.push(name);
                match path.as_slice() {
                    [_, r] if r == b"response" => responses += 1,
                    [_, r, h] if r == b"response" && h == b"href" => hrefs += 1,
                    [_, r, p] if r == b"response" && p == b"propstat" => {
                        kind = None;
                        read = false;
                        write = false;
                        prop_status = None;
                        status.clear();
                    }
                    [_, r, p, s, k, v, permission]
                        if r == b"response"
                            && p == b"propstat"
                            && s == b"prop"
                            && k == b"current-user-privilege-set"
                            && v == b"privilege" =>
                    {
                        read |= permission == b"read";
                        write |= matches!(
                            permission.as_slice(),
                            b"all" | b"write" | b"write-content" | b"bind" | b"unbind"
                        );
                    }
                    [_, _, p, s, k] if p == b"propstat" && s == b"prop" && k == b"resourcetype" => {
                        if kind.replace(false).is_some() {
                            return Err("response");
                        }
                    }
                    [_, _, p, s, k, c]
                        if p == b"propstat"
                            && s == b"prop"
                            && k == b"resourcetype"
                            && c == b"collection" =>
                    {
                        kind = Some(true)
                    }
                    _ => (),
                }
            }
            Event::Text(t) => {
                let text = t.as_ref();
                match path.as_slice() {
                    [_, r, h] if r == b"response" && h == b"href" => href.push_str(text),
                    [_, _, p, s] if p == b"propstat" && s == b"status" => status.push_str(text),
                    [] if !text.trim().is_empty() => return Err("response"),
                    _ => (),
                }
            }
            Event::End(_) => {
                match path.as_slice() {
                    [_, _, p, s] if p == b"propstat" && s == b"status" => {
                        let mut parts = status.split_whitespace();
                        if !matches!(parts.next(), Some("HTTP/1.1" | "HTTP/1.0" | "HTTP/2"))
                            || prop_status.is_some()
                        {
                            return Err("response");
                        }
                        prop_status = Some(
                            parts
                                .next()
                                .ok_or("response")?
                                .parse::<u16>()
                                .map_err(|_| "response")?,
                        );
                    }
                    [_, r, p] if r == b"response" && p == b"propstat" => {
                        if prop_status == Some(200) && read && !write {
                            access = Access::ReadOnly
                        }
                        match (prop_status, kind) {
                            (Some(200), Some(v)) if found.is_none() => found = Some(v),
                            (Some(200 | 404), None) => (),
                            (Some(403), _) => return Err("denied"),
                            _ => return Err("response"),
                        }
                    }
                    _ => (),
                }
                path.pop().ok_or("response")?;
            }
            Event::Eof => break,
            Event::Decl(_) | Event::Comment(_) => (),
            _ => return Err("response"),
        }
    }
    if !path.is_empty() || roots != 1 || responses != 1 || hrefs != 1 {
        return Err("response");
    }
    let target = url.join(&href).map_err(|_| "response")?;
    let parts = |u: &Url| {
        u.path()
            .trim_end_matches('/')
            .split('/')
            .skip(1)
            .map(decoded)
            .collect::<Result<Vec<_>>>()
    };
    if href.is_empty()
        || target.origin() != url.origin()
        || target.query().is_some()
        || target.fragment().is_some()
        || !target.username().is_empty()
        || target.password().is_some()
        || parts(&target)? != parts(url)?
    {
        return Err("response");
    }
    match found {
        Some(true) => Ok(access),
        Some(false) => Err("file"),
        None => Err("response"),
    }
}

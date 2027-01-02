//! Remote data stays in memory. No write handle, execution token or mutable checkpoint.
use super::{
    http,
    listing::{self, strong, Item},
    Result, Secret,
};
use crate::library::sync::{
    manifest::{self, Content, Kind, Manifest, Paths},
    scope::{self, Names},
};
use oh_my_vditor::compare::{self, Baseline, Inventory, Plan};
use reqwest::{Client, Method, RequestBuilder, Response, Url};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, VecDeque},
    path::Path,
};

const PROPS: &str = r#"<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getetag/></D:prop></D:propfind>"#;
const MAX_ENTRIES: usize = 50_000;
const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;

pub(super) struct Remote {
    pub s3: Option<super::s3::Bucket>,
    pub client: Client,
    pub root: Url,
    pub account: String,
    pub password: Secret,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Preview {
    #[serde(skip)]
    pub(super) versions: BTreeMap<String, Item>,
    #[serde(skip)]
    pub(super) contents: BTreeMap<String, Content>,
    pub plan: Plan,
    pub local: usize,
    pub remote: usize,
    pub weak: Paths,
    pub skipped: BTreeMap<String, &'static str>,
    pub local_skipped: BTreeMap<String, &'static str>,
}

pub(super) fn status(response: &Response, allowed: &[u16]) -> Result<u16> {
    let code = response.status().as_u16();
    if allowed.contains(&code) {
        return Ok(code);
    }
    Err(match code {
        300..=399 => "redirect",
        401 => "auth",
        403 => "denied",
        404 => "missing",
        405 | 501 => "unsupported",
        409 => "parent",
        412 => "changed",
        423 => "locked",
        429 | 503 => "later",
        507 => "space",
        _ => "response",
    })
}

pub(super) fn tag(response: &Response) -> Result<Option<&str>> {
    let mut values = response.headers().get_all("etag").iter();
    let tag = values
        .next()
        .map(|v| v.to_str().map_err(|_| "version"))
        .transpose()?;
    if values.next().is_some() {
        return Err("version");
    }
    Ok(tag)
}
pub(super) fn original(response: &Response) -> Result<()> {
    if response
        .headers()
        .get_all("content-encoding")
        .iter()
        .any(|v| v != "identity")
        || response.headers().contains_key("content-range")
    {
        return Err("incomplete");
    }
    Ok(())
}
impl Remote {
    pub(super) fn request(&self, method: &str, path: &str, dir: bool) -> Result<RequestBuilder> {
        if self.s3.is_some() {
            return Err("unsupported");
        }
        let mut url = self.root.clone();
        if !path.is_empty() {
            scope::validate(path)?;
            url.path_segments_mut()
                .map_err(|_| "invalid")?
                .extend(path.split('/'));
        }
        if dir {
            url.path_segments_mut().map_err(|_| "invalid")?.push("");
        }
        Ok(self
            .client
            .request(
                Method::from_bytes(method.as_bytes()).map_err(|_| "unsupported")?,
                url,
            )
            .basic_auth(&self.account, Some(self.password.as_str()))
            .header("Accept-Encoding", "identity")
            .header("Cache-Control", "no-cache"))
    }
    pub(super) async fn props(
        &self,
        path: &str,
        dir: bool,
        children: bool,
    ) -> Result<BTreeMap<String, Item>> {
        let mut response = self
            .request("PROPFIND", path, dir)?
            .header("Depth", if children { "1" } else { "0" })
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(PROPS)
            .send()
            .await
            .map_err(http::transport)?;
        status(&response, &[207])?;
        original(&response)?;
        if response.headers().keys().any(|k| {
            matches!(
                k.as_str(),
                "link"
                    | "x-next-page"
                    | "next-page"
                    | "x-next-marker"
                    | "x-continuation-token"
                    | "content-location"
            )
        }) {
            return Err("incomplete");
        }
        let mut xml = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(http::transport)? {
            if xml.len() + chunk.len() > listing::MAX_XML {
                return Err("limit");
            }
            xml.extend_from_slice(&chunk);
        }
        let rows = listing::list(&xml, &self.root, path, children)?;
        if rows[path].dir != dir {
            return Err("file");
        }
        Ok(rows)
    }

    pub(super) async fn check_root(&self) -> Result<()> {
        let r = self
            .request("OPTIONS", "", true)?
            .send()
            .await
            .map_err(http::transport)?;
        status(&r, &[200, 204])?;
        self.props("", true, false).await?;
        Ok(())
    }
    pub(super) async fn read_file(&self, path: &str, version: Option<&str>) -> Result<Response> {
        if let Some(bucket) = &self.s3 {
            return bucket.get(&self.client, path, version.ok_or("weak")?).await;
        }
        let mut req = self.request("GET", path, false)?;
        if let Some(v) = version {
            req = req.header("If-Match", v)
        }
        req.send().await.map_err(http::transport)
    }
    async fn fetch(
        &self,
        path: &str,
        item: &Item,
        mut linked: Option<&mut Paths>,
    ) -> Result<Content> {
        let size = item.bytes.ok_or("size")?;
        let version = item.tag.as_deref().filter(|v| strong(v));
        let mut r = self.read_file(path, version).await?;
        status(&r, &[200])?;
        original(&r)?;
        if version.is_some() && tag(&r)? != version || r.content_length().is_some_and(|n| n != size)
        {
            return Err("changed");
        }
        let kind = if manifest::attachment(path) {
            Kind::Attachment
        } else {
            Kind::Note
        };
        let text = path.to_ascii_lowercase().ends_with(".txt");
        let mut hash = Sha256::new();
        let mut n = 0;
        let mut header = Vec::new();
        let mut utf8 = Vec::new();
        let mut note = Vec::new();
        while let Some(chunk) = r.chunk().await.map_err(http::transport)? {
            n += chunk.len() as u64;
            if n > size {
                return Err("changed");
            }
            if kind == Kind::Attachment {
                header.extend_from_slice(&chunk[..chunk.len().min(512 - header.len())]);
                if text && chunk.contains(&0) {
                    return Err("attachment");
                }
            } else {
                if chunk.contains(&0) {
                    return Err("utf8");
                }
                if linked.is_some() {
                    note.extend_from_slice(&chunk);
                }
                utf8.extend_from_slice(&chunk);
                match std::str::from_utf8(&utf8) {
                    Ok(_) => utf8.clear(),
                    Err(e) if e.error_len().is_none() => {
                        utf8.drain(..e.valid_up_to());
                    }
                    _ => return Err("utf8"),
                }
            }
            hash.update(&chunk);
        }
        if n != size {
            return Err("changed");
        }
        if !utf8.is_empty() {
            return Err("utf8");
        }
        if kind == Kind::Attachment {
            manifest::validate_header(path, size, &header)?;
        }
        if let Some(set) = linked.take() {
            let text = std::str::from_utf8(&note).map_err(|_| "utf8")?;
            for (_, href) in crate::library::attachments::links(text) {
                if let Ok(p) = crate::names::target(path, &href) {
                    if manifest::sibling_image(path, &p) {
                        set.insert(p);
                    }
                }
            }
        }
        Ok(Content {
            kind,
            bytes: n,
            sha256: manifest::digest(hash),
        })
    }

    // A reported absence alone is insufficient, even for a known path.
    pub(super) async fn missing(&self, path: &str) -> Result<()> {
        if let Some(bucket) = &self.s3 {
            return bucket.missing(&self.client, path).await;
        }
        match self.props(path, false, false).await {
            Err("missing") => (),
            Err(e) => return Err(e),
            Ok(_) => return Err("omitted"),
        }
        let parent = path.rsplit_once('/').map_or("", |p| p.0);
        if self.props(parent, true, true).await?.contains_key(path) {
            return Err("omitted");
        }
        Ok(())
    }

    pub(super) async fn preview(
        &self,
        local: &Manifest,
        base: &Baseline,
        at: &mut String,
    ) -> Result<Preview> {
        self.compare(local, base, at, None, false).await
    }
    pub(super) async fn compare(
        &self,
        local: &Manifest,
        base: &Baseline,
        at: &mut String,
        verified: Option<&BTreeMap<String, String>>,
        siblings: bool,
    ) -> Result<Preview> {
        let objects = if let Some(bucket) = &self.s3 {
            Some(bucket.inventory(&self.client).await?)
        } else {
            self.check_root().await?;
            None
        };
        let mut names = Names::default();
        for p in local.dirs.keys().filter(|p| !p.is_empty()) {
            names.register(p, true)?;
        }
        for p in local.files.keys().chain(base.keys()) {
            names.register(p, false)?;
        }
        for (p, why) in &local.skipped {
            if *why != "excluded" {
                names.register(p, false)?;
            }
        }
        let mut queue = VecDeque::from([String::new()]);
        let mut skipped = BTreeMap::new();
        let mut files = BTreeMap::new();
        let mut candidates = BTreeMap::new();
        let mut count = 0;
        let mut total = 0;
        while let Some(parent) = queue.pop_front() {
            at.clone_from(&parent);
            let mut rows = if let Some(objects) = &objects {
                objects.clone()
            } else {
                self.props(&parent, true, true).await?
            };
            rows.remove(&parent);
            count += rows.len();
            if count > MAX_ENTRIES {
                return Err("limit");
            }
            for (path, item) in rows {
                at.clone_from(&path);
                if crate::library::exchange::marker(&path) {
                    return Err("joplin");
                }
                if path.split('/').any(scope::excluded) {
                    skipped.insert(path, "excluded");
                    continue;
                }
                names.register(&path, item.dir)?;
                if item.dir {
                    if path.split('/').count() > 32 {
                        return Err("depth");
                    }
                    if objects.is_none() {
                        queue.push_back(path);
                    }
                    continue;
                }
                let bytes = item.bytes.ok_or("size")?;
                if manifest::attachment(&path) {
                    if !manifest::managed(&path) && !base.contains_key(&path) {
                        if siblings && crate::library::attachments::raster(&path).is_some() {
                            candidates.insert(path, item);
                            continue;
                        }
                        skipped.insert(path, "confirmation");
                        continue;
                    }
                    if bytes > manifest::LIMIT {
                        return Err("oversize");
                    }
                } else if manifest::managed(&path) || crate::check_path(Path::new(&path)).is_err() {
                    skipped.insert(path, "type");
                    continue;
                }
                let cost = if item.tag.as_deref().is_some_and(strong) {
                    1
                } else {
                    2
                };
                total = bytes
                    .checked_mul(cost)
                    .and_then(|n| n.checked_add(total))
                    .filter(|n| *n <= MAX_TOTAL)
                    .ok_or("limit")?;
                if files.insert(path, item).is_some() {
                    return Err("duplicate");
                }
            }
        }
        let mut absent = 0;
        let mut known = 0;
        for (path, checkpoint) in base {
            if checkpoint.content().is_none() {
                continue;
            }
            known += 1;
            if files.contains_key(path) {
                continue;
            }
            at.clone_from(path);
            if path.split('/').any(scope::excluded) || skipped.contains_key(path) {
                return Err("excluded-tracked");
            }
            self.missing(path).await?;
            absent += 1;
        }
        if absent > 0 && (files.is_empty() || absent * 2 >= known) {
            return Err("loss");
        }
        let mut remote = BTreeMap::new();
        let mut weak = Paths::new();
        let mut versions = files.clone();
        let mut linked = Paths::new();
        let collect = !candidates.is_empty();
        for (path, item) in files {
            at.clone_from(&path);
            // A verified checkpoint may be reused only after a complete
            // fresh enumeration with the very same strong validator and size.
            if let Some(old) = base.get(&path).and_then(|c| c.content()) {
                if self.s3.is_none()
                    && !collect
                    && item.bytes == Some(old.bytes)
                    && item.tag.as_deref().is_some_and(strong)
                    && verified.and_then(|m| m.get(&path)) == item.tag.as_ref()
                {
                    remote.insert(path, old.clone());
                    continue;
                }
            }
            let content = self
                .fetch(&path, &item, collect.then_some(&mut linked))
                .await?;
            if !item.tag.as_deref().is_some_and(strong) {
                if content != self.fetch(&path, &item, None).await? {
                    return Err("changed");
                }
                weak.insert(path.clone());
            }
            remote.insert(path, content);
        }
        for (path, item) in candidates {
            if !linked.contains(&path) {
                if local.files.contains_key(&path) {
                    return Err("occupied");
                }
                skipped.insert(path, "unlinked");
                continue;
            }
            if local.skipped.contains_key(&path) {
                return Err("occupied");
            }
            if !item.tag.as_deref().is_some_and(strong) {
                return Err("weak");
            }
            let size = item.bytes.ok_or("size")?;
            if size > manifest::LIMIT {
                return Err("oversize");
            }
            total = total
                .checked_add(size)
                .filter(|n| *n <= MAX_TOTAL)
                .ok_or("limit")?;
            at.clone_from(&path);
            remote.insert(path.clone(), self.fetch(&path, &item, None).await?);
            versions.insert(path, item);
        }
        if let (Some(bucket), Some(before)) = (&self.s3, objects) {
            if before != bucket.inventory(&self.client).await? {
                return Err("changed");
            }
        }
        let inventory = Inventory::complete(remote.iter().map(|(p, c)| Ok((p.as_str(), c))));
        let plan = compare::plan(base, local.inventory(), inventory)?;
        Ok(Preview {
            versions,
            plan,
            local: local.files.len(),
            remote: remote.len(),
            contents: remote,
            weak,
            skipped,
            local_skipped: local.skipped.clone(),
        })
    }
}

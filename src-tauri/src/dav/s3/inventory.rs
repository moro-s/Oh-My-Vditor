use super::*;
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Page {
    name: String,
    prefix: String,
    encoding_type: String,
    key_count: usize,
    is_truncated: bool,
    next_continuation_token: Option<String>,
    continuation_token: Option<String>,
    #[serde(default)]
    contents: Vec<Object>,
    common_prefixes: Option<serde::de::IgnoredAny>,
}
#[derive(Deserialize)]
struct Object {
    #[serde(rename = "Key")]
    key: String,
    #[serde(rename = "Size")]
    size: u64,
    #[serde(rename = "ETag")]
    tag: Option<String>,
}
fn decode(s: &str, oss: bool) -> Result<String> {
    for (i, b) in s.bytes().enumerate() {
        if b == b'%'
            && !s
                .as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|v| v.iter().all(u8::is_ascii_hexdigit))
        {
            return Err("encoding");
        }
    }
    // OSS form-encodes spaces in URL-encoded listings. A literal plus is %2B.
    // Decode the space marker before unescaping percent-encoded characters.
    let normalized;
    let s = if oss && s.contains('+') {
        normalized = s.replace('+', " ");
        &normalized
    } else {
        s
    };
    percent_encoding::percent_decode_str(s)
        .decode_utf8()
        .map(|v| v.into_owned())
        .map_err(|_| "encoding")
}
impl Bucket {
    pub(in crate::library::dav) async fn inventory(
        &self,
        client: &Client,
    ) -> Result<BTreeMap<String, Item>> {
        let oss = self.target.oss_region().is_some();
        let prefix = format!("{}/", self.target.prefix);
        let mut seen = BTreeSet::new();
        let mut names = scope::Names::default();
        let mut rows = BTreeMap::new();
        let mut cursor = None::<String>;
        let mut last = None::<String>;
        loop {
            let mut query = vec![
                ("list-type", "2"),
                ("encoding-type", "url"),
                ("prefix", &prefix),
                ("max-keys", "1000"),
            ];
            if let Some(token) = cursor.as_deref() {
                query.push(("continuation-token", token))
            }
            let page: Page = xml(
                self.send(client, "GET", "", &query, None, vec![]).await?,
                "ListBucketResult",
            )
            .await?;
            if page.name != self.target.bucket
                || page.encoding_type != "url"
                || decode(&page.prefix, oss)? != prefix
                || page.key_count != page.contents.len()
                || page.key_count > 1000
                || page.common_prefixes.is_some()
                || page.continuation_token != cursor
                || page.is_truncated != page.next_continuation_token.is_some()
                || page.key_count == 0 && (cursor.is_some() || page.is_truncated)
            {
                return Err("incomplete");
            }
            for object in page.contents {
                let decoded = decode(&object.key, oss)?;
                #[cfg(test)]
                if crate::oss_write_fixture()
                    && object.key.contains('+')
                    && decoded.strip_prefix(&prefix) == Some(super::oss_fixture::BASIC)
                {
                    println!("OSS result plus-space");
                }
                if decoded.len() > 1024 || last.as_ref().is_some_and(|s| s >= &decoded) {
                    return Err("incomplete");
                }
                let path = decoded.strip_prefix(&prefix).ok_or("scope")?;
                if !path.is_empty() || object.size != 0 {
                    let dir = path.ends_with('/');
                    let p = path.strip_suffix('/').unwrap_or(path);
                    if dir && object.size != 0 {
                        return Err("collision");
                    }
                    if crate::library::exchange::marker(p) {
                        return Err("joplin");
                    }
                    names.register(p, dir)?;
                    let first = p.split('/').next().ok_or("path")?.to_ascii_lowercase();
                    if matches!(
                        first.as_str(),
                        "info.json" | ".resource" | ".sync" | ".lock" | "locks" | "temp" | "joplin"
                    ) || (first.len() == 35
                        && first.ends_with(".md")
                        && first.as_bytes()[..32].iter().all(u8::is_ascii_hexdigit))
                    {
                        return Err("joplin");
                    }
                    if dir {
                        // Keep zero-byte markers for cross-checking local file names.
                        rows.insert(
                            p.to_owned(),
                            Item {
                                dir: true,
                                bytes: None,
                                tag: None,
                            },
                        );
                    } else {
                        // Some compatible servers only supply a validator on HEAD.
                        let item = match object.tag {
                            Some(tag) if listing::strong(&tag) && tag.len() > 2 => Item {
                                dir: false,
                                bytes: Some(object.size),
                                tag: Some(tag),
                            },
                            None => {
                                let item = self.head(client, p).await?;
                                if item.bytes != Some(object.size) {
                                    return Err("changed");
                                }
                                item
                            }
                            _ => return Err("weak"),
                        };
                        rows.insert(p.to_owned(), item);
                    }
                }
                last = Some(decoded);
            }
            if rows.len() > 50000 {
                return Err("limit");
            }
            let Some(token) = page.next_continuation_token else {
                break;
            };
            if token.is_empty()
                || token.len() > 4096
                || !seen.insert(token.clone())
                || seen.len() > 500
            {
                return Err("incomplete");
            }
            cursor = Some(token);
        }
        Ok(rows)
    }
}

#[test]
fn s3_oss_urlencoded_keys() {
    let fixture = "%E5%9F%BA%E7%A1%80+%2B%23.md";
    assert_eq!(decode(fixture, true).unwrap(), "基础 +#.md");
    assert_eq!(decode(fixture, false).unwrap(), "基础++#.md");
    assert_eq!(decode("%20%2B%252B", true).unwrap(), " +%2B");
    assert_eq!(decode("a+b%2Fc", true).unwrap(), "a b/c");
    assert!(decode("a+%xx", true).is_err());
}

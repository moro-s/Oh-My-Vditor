//! Smart HTTP v0 discovery only. No receive-pack, negotiation or object transfer.
use super::{http, Result, Secret, Target};

pub(super) async fn read(target: &Target, secret: &Secret) -> Result<Option<String>> {
    let url = format!("{}/info/refs?service=git-upload-pack", target.url);
    let mut response = http::system()?
        .get(url)
        .header("Accept", "application/x-git-upload-pack-advertisement")
        .basic_auth(&target.account, Some(secret.as_str()))
        .send()
        .await
        .map_err(http::transport)?;
    match response.status().as_u16() {
        200 => (),
        300..=399 => return Err("redirect"),
        401 => return Err("auth"),
        403 => return Err("denied"),
        404 => return Err("missing"),
        _ => return Err("response"),
    }
    if response
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        != Some("application/x-git-upload-pack-advertisement")
    {
        return Err("response");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(http::transport)? {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err("limit");
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(&bytes, &target.reference, &target.format)
}

fn packet<'a>(bytes: &mut &'a [u8]) -> Result<&'a [u8]> {
    let hex = bytes.get(..4).ok_or("response")?;
    if !hex.iter().all(u8::is_ascii_hexdigit) {
        return Err("response");
    }
    let n = usize::from_str_radix(std::str::from_utf8(hex).map_err(|_| "response")?, 16)
        .map_err(|_| "response")?;
    if n == 0 {
        *bytes = &bytes[4..];
        return Ok(&[]);
    }
    if !(5..=65520).contains(&n) || n > bytes.len() {
        return Err("response");
    }
    let result = &bytes[4..n];
    *bytes = &bytes[n..];
    Ok(result)
}

pub(super) fn oid(value: &str, format: &str) -> bool {
    value.len() == if format == "sha256" { 64 } else { 40 }
        && value.bytes().all(|b| b.is_ascii_hexdigit())
        && !value.bytes().all(|b| b == b'0')
}
fn parse(mut bytes: &[u8], reference: &str, format: &str) -> Result<Option<String>> {
    if packet(&mut bytes)? != b"# service=git-upload-pack\n" || !packet(&mut bytes)?.is_empty() {
        return Err("response");
    }
    let mut found = None;
    let mut first = true;
    loop {
        let raw = packet(&mut bytes)?;
        if raw.is_empty() {
            break;
        }
        let line = std::str::from_utf8(raw)
            .map_err(|_| "response")?
            .strip_suffix('\n')
            .ok_or("response")?;
        let is_first = first;
        let entry = if first {
            first = false;
            let (entry, caps) = line.split_once('\0').ok_or("response")?;
            for cap in caps.split_ascii_whitespace() {
                if cap
                    .strip_prefix("object-format=")
                    .is_some_and(|v| v != format)
                {
                    return Err("format");
                }
            }
            entry
        } else {
            line
        };
        let (id, name) = entry.split_once(' ').ok_or("response")?;
        // Git advertises an empty repository using a single capabilities
        // pseudo-ref. A zero ID is never valid on a real branch.
        if is_first
            && name == "capabilities^{}"
            && id.len() == if format == "sha256" { 64 } else { 40 }
            && id.bytes().all(|b| b == b'0')
            && bytes == b"0000"
        {
            return Ok(None);
        }
        if !oid(id, format) {
            return Err("format");
        }
        if !(name == "HEAD" || name.starts_with("refs/"))
            || name.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err("response");
        }
        if name == reference && found.replace(id.to_owned()).is_some() {
            return Err("ambiguous");
        }
    }
    if !bytes.is_empty() {
        return Err("response");
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn git02_empty_remote() {
        for (format, width) in [("sha1", 40), ("sha256", 64)] {
            let marker = format!(
                "{} capabilities^{{}}\0object-format={format}\n",
                "0".repeat(width)
            );
            let original = format!(
                "001e# service=git-upload-pack\n0000{:04x}{marker}0000",
                marker.len() + 4
            );
            let parse_empty = |s: &str| parse(s.as_bytes(), "refs/heads/notes", format);
            assert_eq!(parse_empty(&original), Ok(None));
            assert!(parse_empty(&original.replace("capabilities^{}", "refs/heads/main")).is_err());
            assert!(parse_empty(&format!("{original}0000")).is_err());
            assert!(parse_empty(original.trim_end_matches('0')).is_err());
        }
    }
    #[test]
    fn git02_advertisement() {
        let service = "001e# service=git-upload-pack\n0000";
        let pkt = |s: String| format!("{:04x}{s}", s.len() + 4);
        let check = |s: &str| parse(s.as_bytes(), "refs/heads/main", "sha1");
        let id = "f".repeat(40);
        let tag = pkt(format!("{id} refs/tags/main\0object-format=sha1\n"));
        let head = pkt(format!("{id} refs/heads/main\n"));
        assert_eq!(check(&format!("{service}{tag}0000")), Ok(None));
        assert_eq!(check(&format!("{service}{tag}{head}0000")), Ok(Some(id)));
        for body in [
            "",
            "0000",
            "00010000",
            &format!("{service}{tag}{head}"),
            &format!("{service}{tag}{head}{head}0000"),
            &format!("{service}0000junk"),
        ] {
            assert!(check(body).is_err());
        }
    }
}

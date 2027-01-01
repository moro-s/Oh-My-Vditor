//! Shared production primitives. The simulated peer and driver remain test-only.
pub(super) mod local;
use oh_my_vditor::compare;
#[cfg(test)]
mod dav_boundary;
#[cfg(test)]
pub(super) mod execute;
#[cfg(test)]
mod lab;
pub(super) mod manifest;
#[cfg(test)]
mod mock;
#[cfg(test)]
mod receipt;
#[cfg(test)]
mod recovery;
pub(super) mod scope;
type Result<T> = std::result::Result<T, &'static str>;

pub(super) fn merge_text(original: &str, body: &str) -> Result<String> {
    let body = body
        .strip_prefix('\u{feff}')
        .unwrap_or(body)
        .replace("\r\n", "\n");
    let flat = original.replace("\r\n", "\n");
    let crlf = original.contains("\r\n");
    if body.contains(['\0', '\r'])
        || flat.contains('\r')
        || (crlf && original.replace("\r\n", "").contains('\n'))
    {
        return Err("format");
    }
    let mut text = body;
    if original.starts_with('\u{feff}') {
        text.insert(0, '\u{feff}');
    }
    if original.ends_with('\n') && !text.ends_with('\n') {
        text.push('\n');
    }
    if !original.ends_with('\n') && text.ends_with('\n') {
        text.pop();
    }
    Ok(if crlf {
        text.replace('\n', "\r\n")
    } else {
        text
    })
}

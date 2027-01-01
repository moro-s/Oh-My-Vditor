//! Only scope and inventory are shared with the read-only WebDAV preview.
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

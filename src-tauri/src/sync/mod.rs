//! Compiled only by the Rust test harness. No Tauri command, CLI directory
//! argument or application profile can be used as an endpoint.
use oh_my_vditor::compare;
mod dav_boundary;
mod execute;
mod lab;
mod manifest;
mod mock;
mod receipt;
mod recovery;
mod scope;
type Result<T> = std::result::Result<T, &'static str>;

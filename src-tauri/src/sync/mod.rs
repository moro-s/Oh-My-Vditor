//! Compiled only by the Rust test harness. No Tauri command, CLI directory
//! argument or application profile can be used as an endpoint.
mod compare;
mod execute;
mod lab;
mod manifest;
mod mock;
mod receipt;
mod recovery;
mod scope;
type Result<T> = std::result::Result<T, &'static str>;

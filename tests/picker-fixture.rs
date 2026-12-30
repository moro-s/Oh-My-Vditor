// Compiled only into an isolated copy of the desktop test program.
// No dialog, IPC extension or free-form path is available to the WebView.
mod rfd {
    use std::{
        path::{Path, PathBuf},
        sync::atomic::{AtomicUsize, Ordering},
    };

    pub struct AsyncFileDialog;
    pub struct Choice(PathBuf);
    impl Choice {
        pub fn path(&self) -> &Path {
            &self.0
        }
        pub fn file_name(&self) -> String {
            self.0.file_name().unwrap().to_string_lossy().into_owned()
        }
    }

    impl AsyncFileDialog {
        pub fn new() -> Self {
            assert!(std::env::var("OMV_TEST_PROFILE").is_ok());
            Self
        }
        pub fn add_filter(self, _: &str, _: &[&str]) -> Self {
            self
        }
        pub fn set_title(self, _: &str) -> Self {
            self
        }
        pub fn set_file_name(self, _: &str) -> Self {
            self
        }
        fn choose(self, name: &str) -> Option<Choice> {
            // Leave time for native.mjs to observe the modal state.
            std::thread::sleep(std::time::Duration::from_millis(450));
            let dir = PathBuf::from(env!("OMV_FIXTURE_DIR"));
            (!name.is_empty()).then(|| Choice(dir.join(name)))
        }
        pub async fn pick_file(self) -> Option<Choice> {
            self.choose("原稿.md")
        }
        pub async fn save_file(self) -> Option<Choice> {
            static INDEX: AtomicUsize = AtomicUsize::new(0);
            let choices = [
                "导出.md",
                "",
                "重名.md",
                "另存.md",
                "",
                "样例.md",
                "",
                "新建.md",
            ];
            self.choose(choices[INDEX.fetch_add(1, Ordering::SeqCst)])
        }
    }
}

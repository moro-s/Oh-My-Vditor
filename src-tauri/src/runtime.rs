//! Check before Tauri constructs a window or opens any recovery data.
const MINIMUM: &str = include_str!("../webview-min.txt");

fn supported(version: Option<&str>) -> bool {
    let Some(version) = version else { return false };
    let mut components = version.split('.');
    let Some(major) = components.next().and_then(|n| n.parse::<u32>().ok()) else {
        return false;
    };
    major >= MINIMUM.trim().parse::<u32>().expect("WebView2 minimum")
        && (0..3).all(|_| components.next().is_some_and(|n| n.parse::<u32>().is_ok()))
        && components.next().is_none()
}

pub(super) fn check() {
    let version = tauri::webview_version().ok();
    if !supported(version.as_deref()) {
        rfd::MessageDialog::new()
            .set_title("Oh-My-Vditor · 需要 WebView2")
            .set_level(rfd::MessageLevel::Error)
            .set_description(format!(
                "需要 Microsoft Edge WebView2 Runtime {} 或更高版本。当前版本：{}。\n请在联网电脑上从 Microsoft 下载 Evergreen 独立安装程序 (x64)，复制到本机安装后重新打开应用。\nhttps://developer.microsoft.com/microsoft-edge/webview2/",
                MINIMUM.trim(),version.as_deref().unwrap_or("未检测到")
            ))
            .show();
        std::process::exit(21);
    }
}

#[test]
fn rc02_runtime_boundary() {
    let minimum = MINIMUM.trim().parse::<u32>().unwrap();
    for invalid in [
        None,
        Some(""),
        Some("0.0.0.0"),
        Some("999.bad.0.0"),
        Some("999.0.0"),
        Some("999.0.0.0.1"),
    ] {
        assert!(!supported(invalid));
    }
    assert!(!supported(Some(&format!("{}.999.9.9", minimum - 1))));
    assert!(supported(Some(&format!("{minimum}.0.0.0"))));
    assert!(supported(Some(&format!("{}.0.0.0", minimum + 1))));
}

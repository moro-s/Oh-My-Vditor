pub fn segment(name: &str) -> Result<(), String> {
    let stem = name
        .split('.')
        .next()
        .unwrap()
        .trim_end()
        .to_ascii_uppercase();
    if name.is_empty()
        || name.ends_with([' ', '.'])
        || name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        || matches!(
            stem.as_str(),
            "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$"
        )
        || ["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p)
                .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
        })
        || matches!(name.to_ascii_lowercase().as_str(), ".git" | ".omv")
    {
        return Err("不允许的名称".into());
    }
    Ok(())
}

// Only link syntax may traverse parents. Reject encoded structural delimiters.
pub fn resolve(parent: &str, link: &str) -> Result<std::path::PathBuf, String> {
    let mut path = std::path::PathBuf::new();
    if !parent.is_empty() {
        for part in parent.split('/') {
            segment(part)?;
            path.push(part);
        }
    }
    let raw = link.split('#').next().unwrap();
    for part in raw.split('/') {
        match part {
            "." => continue,
            ".." => {
                if !path.pop() {
                    return Err("越根".into());
                }
                continue;
            }
            _ => {}
        }
        if part.match_indices('%').any(|(i, _)| {
            !part
                .as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|s| s.iter().all(u8::is_ascii_hexdigit))
        }) {
            return Err("转义不完整".into());
        }
        let bytes = percent_encoding::percent_decode_str(part).collect::<Vec<_>>();
        let name = std::str::from_utf8(&bytes).map_err(|_| "编码错误")?;
        if name
            .as_bytes()
            .windows(3)
            .any(|s| s[0] == b'%' && s[1..].iter().all(u8::is_ascii_hexdigit))
        {
            return Err("重复编码".into());
        }
        segment(name)?;
        path.push(name);
    }
    Ok(path)
}

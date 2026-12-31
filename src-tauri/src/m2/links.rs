//! Test-only source mapping. Never serialize a syntax tree to save a note.
use pulldown_cmark::{CowStr, Event, LinkType, Parser, Tag};
use std::ops::Range;

#[test]
fn byte_ranges_and_reverse_patch() {
    let cases: Vec<[String; 4]> =
        serde_json::from_str(include_str!("../../../tests/m2/links.json")).unwrap();
    for [left, old, right, new] in cases {
        let mut text = format!("{left}{old}{right}");
        let expected = left.len()..left.len() + old.len();
        let ranges = paths(&text).unwrap();
        assert!(ranges.contains(&expected), "{text:?} {ranges:?}");
        for span in ranges.into_iter().rev() {
            if text[span.clone()] == old {
                text.replace_range(span, &new);
            }
        }
        assert_eq!(text, format!("{left}{new}{right}"));
    }
    let repeated = r#"[x](a.md " ](a.md ")"#;
    let targets = paths(repeated).unwrap();
    assert_eq!(targets.len(), 1);
    assert_eq!(targets[0], 4..8);
    let mut input = "[a](甲.md#一)\r\n![b](乙.png)\n".to_string();
    for span in paths(&input).unwrap().into_iter().rev() {
        input.replace_range(span, "../副本");
    }
    assert_eq!(input, "[a](../副本#一)\r\n![b](../副本)\n");
}

#[test]
fn no_guessing_on_non_targets_or_uncertain_spans() {
    let code =
        "𠮷 [锚](#结论) [外](https://example.org) \x60![图](图.png)\x60\r\n\r\n~~~\n[x](x)\n~~~\n";
    assert!(paths(code).unwrap().is_empty());
    for input in [
        r"[x](图\(一\).png)",
        "[x](a&amp;b)",
        r#"[x](a&amp;b "](a&b)")"#,
        "[x](:/id)",
        "<img src='图.png'>",
        "[x](../../越界.md)",
    ] {
        assert!(paths(input).is_err(), "{input}");
    }
}

fn paths(text: &str) -> Result<Vec<Range<usize>>, &'static str> {
    let parser = Parser::new(text);
    let mut spans = Vec::new();
    let mut record = |span: Range<usize>, dest: &CowStr| -> Result<(), &'static str> {
        let path = dest.split('#').next().unwrap();
        if path.is_empty() || path.starts_with("https://") || path.starts_with("http://") {
            return Ok(());
        }
        // Use a known one-level note as the base for this experiment.
        super::m2_paths::resolve("项目甲", path).map_err(|_| "未映射或越界")?;
        // Refuse normalized or owned destinations. Only accept an exact slice
        // of this source inside the reported syntax node, never a title match.
        let CowStr::Borrowed(original) = dest else {
            return Err("非原文切片");
        };
        let offset = (original.as_ptr() as usize)
            .checked_sub(text.as_ptr() as usize)
            .ok_or("来源未知")?;
        let end = offset.checked_add(original.len()).ok_or("无效区间")?;
        if offset < span.start || end > span.end || text.get(offset..end) != Some(*original) {
            return Err("目标不在语法节点内");
        }
        spans.push(offset..offset + path.len());
        Ok(())
    };
    for (_, def) in parser.reference_definitions().iter() {
        record(def.span.clone(), &def.dest)?;
    }
    for (event, span) in parser.into_offset_iter() {
        match event {
            Event::Start(
                Tag::Link {
                    link_type: LinkType::Inline,
                    dest_url,
                    ..
                }
                | Tag::Image {
                    link_type: LinkType::Inline,
                    dest_url,
                    ..
                },
            ) => record(span, &dest_url)?,
            Event::Html(_) | Event::InlineHtml(_) => return Err("HTML 需人工核对"),
            _ => {}
        }
    }
    spans.sort_by_key(|r| r.start);
    if spans.windows(2).any(|s| s[0].end > s[1].start) {
        return Err("区间重叠");
    }
    Ok(spans)
}

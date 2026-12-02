use super::*;
use unicode_width::UnicodeWidthStr;

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            if i + 1 < bytes.len() && bytes[i + 1] == b'[' {
                i += 2;
                while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
                continue;
            }
            if i + 1 < bytes.len() && bytes[i + 1] == b']' {
                i += 2;
                while i < bytes.len() {
                    if bytes[i] == 0x07 {
                        i += 1;
                        break;
                    }
                    if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                        i += 2;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[test]
fn word_wrap_avoids_mid_word_breaks() {
    let input = "One scheduling detail matters: BIT-1000's diagram places A3 before B1 while B1 lists only A2 as a blocker.";
    let rendered = render_document(input, 40, false);
    assert!(!rendered.contains('\x1b'));
    for line in rendered.lines() {
        assert!(UnicodeWidthStr::width(line) <= 40, "line exceeded 40 cols: {line:?}");
    }
    assert!(rendered.lines().count() >= 3);
    assert!(!rendered.contains("schedul\ning"));
    assert!(rendered.contains("scheduling"));
}

#[test]
fn headings_bold_italic_code_styled_and_plain() {
    let input = "# Title\n\nUse **bold**, *italic*, `code`, and ~~old~~.\n";
    let styled = render_document(input, 80, true);
    assert!(styled.contains("\x1b[1m\x1b[96mTitle\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[1mbold\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[3mitalic\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[36mcode\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[9mold\x1b[0m"), "styled={styled:?}");
    assert!(!styled.contains("**"));

    let plain = render_document(input, 80, false);
    assert!(!plain.contains('\x1b'));
    assert!(!plain.contains("**"));
    assert!(plain.contains("Title"));
    assert!(plain.contains("Use bold, italic, code, and old."));
}

#[test]
fn links_use_osc8_on_color_and_readable_fallback_on_plain() {
    let input = "See [BIT-1000](https://linear.app/bitspaceai/issue/BIT-1000) and [bad](javascript:alert(1)).\n";
    let styled = render_document(input, 80, true);
    assert!(
        styled.contains("\x1b]8;;https://linear.app/bitspaceai/issue/BIT-1000\x07"),
        "missing osc8 link: {styled:?}"
    );
    assert!(!styled.contains("javascript:alert(1)\x07"));
    let visible = strip_ansi(&styled);
    assert!(visible.contains("See BIT-1000 and bad"));

    let plain = render_document(input, 80, false);
    assert!(!plain.contains('\x1b'));
    assert!(plain.contains("BIT-1000 (https://linear.app/bitspaceai/issue/BIT-1000)"));
    assert!(!plain.contains("javascript:alert(1)"));
}

#[test]
fn gfm_table_aligns_and_wraps_within_terminal_width() {
    let input = "\
| Group | What happens | What it waits for |
| --- | --- | --- |
| **A · Decision contract** | **A1** adopts the contract -> **A2** defines the types and mappings -> **A3** adds the `policy_decision` event. | A4 waits for **B1**, so finishing group A requires a slice from group B. [A4 · BIT-1004](https://linear.app/bitspaceai/issue/BIT-1004) |
| **B · Runtime permissions** | **B1** puts tool-call decisions in one function. **B2** uses it to record native and Codex-bridged tool calls. | B2 needs **B1 + A3**. B4 needs **A2 + A3**. |
";
    let styled = render_document(input, 80, true);
    assert!(styled.contains('┼'), "missing table header divider: {styled:?}");
    assert!(!styled.contains("**"), "raw bold markers leaked: {styled:?}");
    for line in styled.lines() {
        let vis = strip_ansi(line);
        assert!(
            UnicodeWidthStr::width(vis.as_str()) <= 80,
            "table line exceeded 80 cols ({}): {vis:?}",
            UnicodeWidthStr::width(vis.as_str())
        );
    }

    let plain = render_document(input, 80, false);
    assert!(!plain.contains('\x1b'));
    assert!(plain.contains('┼'));
    for line in plain.lines() {
        assert!(UnicodeWidthStr::width(line) <= 80, "plain table line exceeded 80 cols: {line:?}");
    }
}

#[test]
fn lists_and_blockquotes_keep_hanging_indents() {
    let input = "- first bullet item with enough prose to wrap cleanly onto a second line\n- second item\n\n> quoted note that also wraps cleanly onto another line\n";
    let plain = render_document(input, 40, false);
    assert!(plain.contains("• first bullet"), "plain={plain:?}");
    assert!(plain.contains("\n  "), "missing hanging indent for bullet: {plain:?}");
    assert!(plain.contains("│ quoted note"), "missing blockquote bar: {plain:?}");
    for line in plain.lines() {
        assert!(UnicodeWidthStr::width(line) <= 40, "line too wide: {line:?}");
    }
}

#[test]
fn fenced_code_blocks_stay_verbatim_and_sanitized() {
    let input = "```rust\n    let x = \"long line that must stay verbatim without prose wrapping even past forty columns\";\n```\n";
    let styled = render_document(input, 40, true);
    assert!(styled.contains("\x1b[36m    let x ="), "styled={styled:?}");
    assert!(styled.contains("forty columns\";"));
}

#[test]
fn streaming_flushes_at_block_boundaries_and_resets_cleanly() {
    let mut stream = MarkdownStream::new(80, false);
    assert_eq!(stream.push("Hello **wor"), "");
    let first = stream.push("ld**.\n\nNext ");
    assert!(first.contains("Hello world."), "first={first:?}");
    assert!(!first.contains("Next"), "second paragraph flushed early: {first:?}");
    let rest = stream.flush();
    assert!(rest.starts_with("\n\nNext"), "rest={rest:?}");

    let mut fence = MarkdownStream::new(80, true);
    assert_eq!(fence.push("```sh\necho one\n\n"), "");
    let done = fence.push("echo two\n```\n");
    assert!(done.contains("echo one") && done.contains("echo two"), "done={done:?}");

    let mut retry = MarkdownStream::new(80, false);
    let _ = retry.push("stale partial");
    retry.reset();
    assert_eq!(retry.flush(), "");
}

#[test]
fn hostile_terminal_escapes_in_model_output_never_survive() {
    let hostile = "hello \x1b[31mred\x1b[0m and [x](https://example.com/\x07evil)\n";
    let styled = render_document(hostile, 80, true);
    assert!(!styled.contains("\x1b[31m"), "hostile SGR survived: {styled:?}");
    assert!(!styled.contains("evil\x07"), "hostile OSC survived: {styled:?}");
    assert!(styled.contains("hello"));
}

#[test]
fn punctuation_after_bold_or_link_stays_glued_to_word() {
    let input = "See **alpha**, and [BIT-1000](https://linear.app/bitspaceai/issue/BIT-1000).";
    let styled = render_document(input, 15, true);
    for line in styled.lines() {
        let vis = strip_ansi(line);
        assert!(!vis.starts_with(','), "comma orphaned onto new line: {vis:?}");
        assert!(!vis.starts_with('.'), "period orphaned onto new line: {vis:?}");
    }
}

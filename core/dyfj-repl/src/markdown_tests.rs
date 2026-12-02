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
fn word_wrap_avoids_mid_word_breaks_when_words_fit() {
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
fn headings_bold_italic_code_and_setext_headings() {
    let input = "# Title\n\nRelease\nnotes\n=====\n\nUse **bold**, *italic*, `code`, and ~~old~~.\n";
    let styled = render_document(input, 80, true);
    assert!(styled.contains("\x1b[1m\x1b[96mTitle\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("Release notes"), "setext lost space: {styled:?}");
    assert!(styled.contains("\x1b[1mbold\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[3mitalic\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[36mcode\x1b[0m"), "styled={styled:?}");
    assert!(styled.contains("\x1b[9mold\x1b[0m"), "styled={styled:?}");
    assert!(!styled.contains("**"));

    let plain = render_document(input, 80, false);
    assert!(!plain.contains('\x1b'));
    assert!(!plain.contains("**"));
    assert!(plain.contains("Title"));
    assert!(plain.contains("Release notes"));
    assert!(plain.contains("Use bold, italic, code, and old."));
}

#[test]
fn links_use_osc8_on_color_and_filter_schemes_and_paths() {
    let input = concat!(
        "See [BIT-1000](https://linear.app/bitspaceai/issue/BIT-1000), ",
        "[src](/src/a.rs:10:5), ",
        "[unc](//host/share), and ",
        "[bad](javascript:alert(1)).\n"
    );
    let styled = render_document(input, 100, true);
    assert!(
        styled.contains("\x1b]8;;https://linear.app/bitspaceai/issue/BIT-1000\x07"),
        "missing https osc8: {styled:?}"
    );
    assert!(
        styled.contains("\x1b]8;;file:///src/a.rs\x07"),
        "expected :line:col stripped in file osc8: {styled:?}"
    );
    assert!(!styled.contains("file:////host/share"), "UNC path got OSC-8: {styled:?}");
    assert!(!styled.contains("javascript:"), "javascript scheme leaked in styled: {styled:?}");

    let plain = render_document(input, 100, false);
    assert!(!plain.contains('\x1b'));
    assert!(plain.contains("BIT-1000 (https://linear.app/bitspaceai/issue/BIT-1000)"));
    assert!(!plain.contains("javascript:"));
}

#[test]
fn gfm_table_aligns_and_wraps_within_terminal_width_and_handles_narrow_terminals() {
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

    // Extreme narrow terminal (18 cols) and very wide table (25 cols in 80-col
    // terminal) must never overflow terminal width.
    let narrow_prose = render_document("short words that must wrap inside eighteen columns", 18, false);
    for line in narrow_prose.lines() {
        assert!(UnicodeWidthStr::width(line) <= 18, "narrow prose overflowed: {line:?}");
    }
    let headers = (1..=25).map(|i| format!("C{i}")).collect::<Vec<_>>().join(" | ");
    let dashes = vec!["---"; 25].join(" | ");
    let vals = (1..=25).map(|i| format!("val{i}")).collect::<Vec<_>>().join(" | ");
    let wide_table = format!("| {headers} |\n| {dashes} |\n| {vals} |\n");
    let wide_rendered = render_document(&wide_table, 80, false);
    for line in wide_rendered.lines() {
        assert!(
            UnicodeWidthStr::width(line) <= 80,
            "25-column table overflowed 80 cols: {line:?}"
        );
    }
}

#[test]
fn lists_blockquotes_and_list_code_blocks_keep_markers_and_indents() {
    let input = "\
10. tenth item first paragraph

    second paragraph aligns under tenth item

- ```sh
  echo hi
  ```

> quoted note that also wraps cleanly onto another line
";
    let plain = render_document(input, 48, false);
    assert!(plain.contains("10. tenth item"), "plain={plain:?}");
    assert!(
        plain.contains("\n    second paragraph"),
        "expected 4-space continuation indent matching '10. ': {plain:?}"
    );
    assert!(plain.contains("• ── sh"), "bullet before code block lost: {plain:?}");
    assert!(plain.contains("│ quoted note"), "missing blockquote bar: {plain:?}");
}

#[test]
fn fenced_code_blocks_stay_verbatim_and_sanitised() {
    let input = "```rust\n    let x = \"long line past forty columns with \x1b[2J escape\";\n```\n";
    let styled = render_document(input, 40, true);
    assert!(styled.contains("\x1b[36m    let x ="), "styled={styled:?}");
    assert!(!styled.contains("\x1b[2J"), "raw escape in code block survived: {styled:?}");
    assert!(styled.contains("escape\";"));
}

#[test]
fn streaming_flushes_at_block_boundaries_bounds_buffer_and_resets() {
    let mut stream = MarkdownStream::new(80, false);
    assert_eq!(stream.push("Hello **wor"), "");
    let first = stream.push("ld**.\n\nNext ");
    assert!(first.contains("Hello world."), "first={first:?}");
    assert!(!first.contains("Next"), "second paragraph flushed early: {first:?}");
    let rest = stream.flush();
    assert!(rest.starts_with("\n\nNext"), "rest={rest:?}");

    // Top-level and list-indented code fences stay intact across internal blank lines.
    let mut fence = MarkdownStream::new(80, true);
    assert_eq!(fence.push("- ```sh\n  echo one\n\n"), "");
    let done = fence.push("  echo two\n  ```\n");
    assert!(done.contains("echo one") && done.contains("echo two"), "done={done:?}");

    // Oversized open fence still flushes once past MAX_STREAM_BUF_BYTES so memory stays bounded.
    let mut huge = MarkdownStream::new(80, true);
    let _ = huge.push("```txt\n");
    let line = format!("{}\n", "a".repeat(1_000));
    let mut emitted = String::new();
    for _ in 0..70 {
        emitted.push_str(&huge.push(&line));
    }
    assert!(!emitted.is_empty(), "huge open fence never bounded-flushed");
    assert!(emitted.contains("\x1b[36m"), "bounded mid-fence flush kept code styling");

    let mut retry = MarkdownStream::new(80, false);
    let _ = retry.push("stale partial");
    retry.reset();
    assert_eq!(retry.flush(), "");
}

#[test]
fn raw_and_entity_decoded_terminal_escapes_never_survive() {
    let hostile = concat!(
        "raw \x1b[31mred\x1b[0m ",
        "entity &#27;[2J ",
        "osc52 &#x1b;]52;c;cHduZWQ=&#x7; ",
        "code `&#27;[31m` ",
        "link [x](https://example.com/\x07evil) ",
        "entlink [y](https://example.com/&#x7;evil)\n"
    );
    let styled = render_document(hostile, 100, true);
    assert!(!styled.contains("\x1b[31m"), "raw SGR survived: {styled:?}");
    assert!(!styled.contains("\x1b[2J"), "entity CSI survived: {styled:?}");
    assert!(!styled.contains("\x1b]52;"), "entity OSC-52 survived: {styled:?}");
    assert!(!styled.contains('\x07'), "unexpected BEL in output (no valid OSC-8 links): {styled:?}");
    assert!(!styled.contains("\x1b]8;;https://example.com/"), "hostile URL got OSC-8: {styled:?}");

    let plain = render_document(hostile, 100, false);
    assert!(!plain.contains('\x1b'), "plain mode emitted ESC: {plain:?}");
    assert!(!plain.contains('\x07'), "plain mode emitted BEL: {plain:?}");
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

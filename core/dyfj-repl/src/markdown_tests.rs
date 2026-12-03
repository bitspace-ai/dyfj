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
    let input = "One scheduling detail matters: the architecture diagram places stage three before stage four while stage four lists only stage two.";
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
        "See [SPEC-100](https://example.com/specs/100), ",
        "[src](/src/a.rs:10:5), ",
        "[unc](//host/share), and ",
        "[bad](javascript:alert(1)).\n"
    );
    let styled = render_document(input, 100, true);
    assert!(
        styled.contains("\x1b]8;;https://example.com/specs/100\x07"),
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
    assert!(plain.contains("SPEC-100 (https://example.com/specs/100)"));
    assert!(!plain.contains("javascript:"));
}

#[test]
fn gfm_table_aligns_and_wraps_within_terminal_width_and_handles_narrow_terminals() {
    let input = "\
| Group | What happens | What it waits for |
| --- | --- | --- |
| **Alpha · Core parser** | **A1** parses input tokens -> **A2** defines layout types and mappings -> **A3** adds the `table_block` renderer. | A4 waits for **B1**, so finishing group Alpha requires a slice from group Beta. [A4 · SPEC-104](https://example.com/specs/104) |
| **Beta · Stream driver** | **B1** combines chunk buffering in one module. **B2** wires stdout flushing and prompt separation. | B2 needs **B1 + A3**. B4 needs **A2 + A3**. |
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
    let input = "See **alpha**, and [SPEC-100](https://example.com/specs/100).";
    let styled = render_document(input, 15, true);
    for line in styled.lines() {
        let vis = strip_ansi(line);
        assert!(!vis.starts_with(','), "comma orphaned onto new line: {vis:?}");
        assert!(!vis.starts_with('.'), "period orphaned onto new line: {vis:?}");
    }
}

#[test]
fn streaming_strictly_bounds_unbroken_lines_and_large_deltas() {
    // Single oversized unbroken ASCII delta must split into multiple flushes
    // and leave the buffer within MAX_STREAM_BUF_BYTES on return.
    let mut single = MarkdownStream::new(80, false);
    let huge = "x".repeat(MAX_STREAM_BUF_BYTES * 2 + 123);
    let during = single.push(&huge);
    assert!(
        during.matches("\n\n").count() >= 1,
        "oversized unbroken single delta should split into multiple bounded flushes"
    );
    assert!(
        single.buf.len() <= MAX_STREAM_BUF_BYTES,
        "buffer exceeded cap: {}",
        single.buf.len()
    );
    let mut combined = during;
    combined.push_str(&single.flush());
    let x_count = combined.bytes().filter(|&b| b == b'x').count();
    assert_eq!(x_count, huge.len(), "content lost across bounded unbroken flushes");

    // Unaligned 3-byte UTF-8 unbroken line (with a 1-byte prefix so byte cuts
    // at MAX_STREAM_BUF_BYTES / 3 and MAX_STREAM_BUF_BYTES land mid-scalar and
    // exercise floor_char_boundary's step-back loop).
    let mut utf8 = MarkdownStream::new(80, false);
    let _ = utf8.push("a");
    let piece = "€".repeat(700); // 2,100 bytes per push, 3-byte scalars
    let mut utf8_out = String::new();
    for _ in 0..35 {
        utf8_out.push_str(&utf8.push(&piece));
        assert!(
            utf8.buf.len() <= MAX_STREAM_BUF_BYTES,
            "utf8 buffer exceeded cap: {}",
            utf8.buf.len()
        );
    }
    assert!(!utf8_out.is_empty(), "unbroken UTF-8 stream never flushed");
    utf8_out.push_str(&utf8.flush());
    assert_eq!(utf8_out.chars().filter(|&c| c == '€').count(), 700 * 35);

    // Unbroken line inside an open code fence must flush cleanly, keep every
    // continuation line styled as code, and never leak synthetic backticks.
    let mut fence = MarkdownStream::new(80, true);
    let _ = fence.push("```txt\n");
    let fence_body = "z".repeat(MAX_STREAM_BUF_BYTES * 2 + 17);
    let fence_during = fence.push(&fence_body);
    assert!(!fence_during.is_empty(), "huge unbroken fence line never flushed");
    assert!(
        fence.buf.len() <= MAX_STREAM_BUF_BYTES,
        "fence buffer exceeded cap: {}",
        fence.buf.len()
    );
    let mut fence_all = fence_during;
    fence_all.push_str(&fence.flush());
    assert!(!fence_all.contains("```"), "synthetic fence leaked into output");
    for line in fence_all.lines().filter(|l| l.contains('z')) {
        assert!(line.contains("\x1b[36m"), "continuation code line lost cyan styling: {line:?}");
    }
    assert_eq!(
        strip_ansi(&fence_all).bytes().filter(|&b| b == b'z').count(),
        fence_body.len()
    );

    // Pathological >256-backtick fence does not emit stray shorter backtick lines.
    let mut wide_fence = MarkdownStream::new(80, true);
    let _ = wide_fence.push(&format!("{}\n", "`".repeat(300)));
    let mut wide_out = wide_fence.push(&"q".repeat(MAX_STREAM_BUF_BYTES + 100));
    wide_out.push_str(&wide_fence.flush());
    assert!(
        !strip_ansi(&wide_out).contains("```"),
        "stray synthetic closer leaked for >256-char fence"
    );
    assert_eq!(
        strip_ansi(&wide_out).bytes().filter(|&b| b == b'q').count(),
        MAX_STREAM_BUF_BYTES + 100
    );
}

//! Block-buffered terminal Markdown renderer for `dyfj-repl`.
//!
//! Uses `pulldown-cmark` to parse CommonMark + GFM tables and delegates
//! span word-wrapping and table column layout to `markdown_layout`. Untrusted
//! model text is sanitised with `approval::visible_text` both before parsing
//! and on every parser-decoded payload (so entity-decoded control characters
//! cannot bypass sanitisation). For reply text, only this module and
//! `markdown_layout` emit allowlisted ANSI SGR/OSC-8 sequences, gated on `color`.

use crate::markdown_layout::{InlineStyle, Span, TableBuilder, render_table, wrap_spans};
use crate::style::{CODE, DIM, RESET};
use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use unicode_width::UnicodeWidthStr;

/// Comfortable upper bound for prose reading width even on wide monitors.
const MAX_PROSE_WIDTH: usize = 104;
/// Wider ceiling for GFM tables so multi-column comparisons stay readable.
const MAX_TABLE_WIDTH: usize = 140;
/// Soft flush threshold for long newline-delimited prose outside fences/tables.
const STREAM_SOFT_FLUSH_BYTES: usize = 8_192;
/// Hard ceiling on buffered unrendered stream text (bounds memory even inside
/// huge open fences, all-pipe tables, or unbroken lines).
const MAX_STREAM_BUF_BYTES: usize = 65_536;
/// Maximum synthetic reopen fence length injected when force-flushing mid-fence.
const MAX_FENCE_REOPEN_LEN: usize = 256;
/// Maximum accepted link destination length before omitting the URI.
const MAX_LINK_URI_BYTES: usize = 2_048;
/// Maximum visible fallback URL length in plain/NO_COLOR mode.
const MAX_VISIBLE_LINK_CHARS: usize = 256;

struct ListState {
    next_number: Option<u64>,
    item_pending_marker: bool,
    last_marker_width: usize,
}

struct DocRenderer {
    prose_width: usize,
    table_width: usize,
    color: bool,
    blocks: Vec<String>,
    style: InlineStyle,
    spans: Vec<Span>,
    quote_depth: usize,
    lists: Vec<ListState>,
    in_code_block: bool,
    code_lang: String,
    code_buf: String,
    table: Option<TableBuilder>,
    link_stack: Vec<(String, String)>,
}

impl DocRenderer {
    fn new(width: usize, color: bool) -> Self {
        Self {
            prose_width: width.clamp(1, MAX_PROSE_WIDTH),
            table_width: width.clamp(1, MAX_TABLE_WIDTH),
            color,
            blocks: Vec::new(),
            style: InlineStyle::default(),
            spans: Vec::new(),
            quote_depth: 0,
            lists: Vec::new(),
            in_code_block: false,
            code_lang: String::new(),
            code_buf: String::new(),
            table: None,
            link_stack: Vec::new(),
        }
    }

    fn flush_inline(&mut self) {
        if self.spans.is_empty() {
            return;
        }
        let taken = std::mem::take(&mut self.spans);
        let (first_prefix, first_w, cont_prefix, cont_w) =
            block_prefixes(self.quote_depth, &mut self.lists, self.color);
        let lines = wrap_spans(
            &taken,
            self.prose_width,
            &first_prefix,
            first_w,
            &cont_prefix,
            cont_w,
            self.color,
        );
        if !lines.is_empty() {
            self.blocks.push(lines.join("\n"));
        }
    }

    fn push_span(&mut self, span: Span) {
        if let Some(t) = self.table.as_mut() {
            t.current_cell.push(span);
        } else {
            self.spans.push(span);
        }
    }

    fn handle_start(&mut self, tag: Tag<'_>) {
        match tag {
            Tag::Paragraph => {}
            Tag::Heading { level, .. } => {
                self.flush_inline();
                self.style.heading = Some(heading_level_num(level));
            }
            Tag::BlockQuote(_) => {
                self.flush_inline();
                self.quote_depth += 1;
            }
            Tag::CodeBlock(kind) => {
                self.flush_inline();
                self.in_code_block = true;
                self.code_buf.clear();
                self.code_lang = match kind {
                    CodeBlockKind::Fenced(lang) => crate::approval::visible_text(
                        lang.split_whitespace().next().unwrap_or(""),
                    ),
                    CodeBlockKind::Indented => String::new(),
                };
            }
            Tag::List(start) => {
                self.flush_inline();
                self.lists.push(ListState {
                    next_number: start,
                    item_pending_marker: false,
                    last_marker_width: 2,
                });
            }
            Tag::Item => {
                self.flush_inline();
                if let Some(top) = self.lists.last_mut() {
                    top.item_pending_marker = true;
                }
            }
            Tag::Table(alignments) => {
                self.flush_inline();
                self.table = Some(TableBuilder::new(alignments));
            }
            Tag::TableHead => {
                if let Some(t) = self.table.as_mut() {
                    t.in_head = true;
                    t.current_row.clear();
                }
            }
            Tag::TableRow => {
                if let Some(t) = self.table.as_mut() {
                    t.current_row.clear();
                }
            }
            Tag::TableCell => {
                if let Some(t) = self.table.as_mut() {
                    t.current_cell.clear();
                }
            }
            Tag::Emphasis => self.style.italic = true,
            Tag::Strong => self.style.bold = true,
            Tag::Strikethrough => self.style.strike = true,
            Tag::Link { dest_url, .. } => {
                let target = crate::approval::visible_text(&dest_url);
                self.style.is_link = true;
                self.style.link = if self.color { osc8_uri(&target) } else { None };
                self.link_stack.push((target, String::new()));
            }
            Tag::Image { dest_url, .. } => {
                self.link_stack
                    .push((crate::approval::visible_text(&dest_url), String::new()));
            }
            _ => {}
        }
    }

    fn handle_end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Paragraph => self.flush_inline(),
            TagEnd::Heading(_) => {
                self.flush_inline();
                self.style.heading = None;
            }
            TagEnd::BlockQuote(_) => {
                self.flush_inline();
                self.quote_depth = self.quote_depth.saturating_sub(1);
            }
            TagEnd::CodeBlock => {
                self.in_code_block = false;
                let rendered = render_code_block(
                    &self.code_buf,
                    &self.code_lang,
                    self.quote_depth,
                    &mut self.lists,
                    self.color,
                );
                if !rendered.is_empty() {
                    self.blocks.push(rendered);
                }
                self.code_buf.clear();
                self.code_lang.clear();
            }
            TagEnd::List(_) => {
                self.flush_inline();
                self.lists.pop();
            }
            TagEnd::Item => {
                self.flush_inline();
                if let Some(top) = self.lists.last_mut() {
                    top.item_pending_marker = false;
                }
            }
            TagEnd::TableCell => {
                if let Some(t) = self.table.as_mut() {
                    let cell = std::mem::take(&mut t.current_cell);
                    t.current_row.push(cell);
                }
            }
            TagEnd::TableHead => {
                if let Some(t) = self.table.as_mut() {
                    t.header = std::mem::take(&mut t.current_row);
                    t.in_head = false;
                }
            }
            TagEnd::TableRow => {
                if let Some(t) = self.table.as_mut() {
                    let row = std::mem::take(&mut t.current_row);
                    t.rows.push(row);
                }
            }
            TagEnd::Table => {
                if let Some(t) = self.table.take() {
                    let rendered = render_table(&t, self.table_width, self.color);
                    if !rendered.is_empty() {
                        self.blocks.push(rendered);
                    }
                }
            }
            TagEnd::Emphasis => self.style.italic = false,
            TagEnd::Strong => self.style.bold = false,
            TagEnd::Strikethrough => self.style.strike = false,
            TagEnd::Link => {
                self.style.is_link = false;
                self.style.link = None;
                if let Some((target, label)) = self.link_stack.pop()
                    && (!self.color || osc8_uri(&target).is_none())
                    && let Some(visible_target) = safe_visible_link_fallback(&target)
                    && label.trim() != visible_target
                {
                    let suffix = Span {
                        text: format!(" ({visible_target})"),
                        style: self.style.clone(),
                    };
                    self.push_span(suffix);
                }
            }
            TagEnd::Image => {
                self.link_stack.pop();
            }
            _ => {}
        }
    }

    fn handle_event(&mut self, event: Event<'_>) {
        match event {
            Event::Start(tag) => self.handle_start(tag),
            Event::End(tag) => self.handle_end(tag),
            Event::Text(text) => {
                // Re-sanitise parser-decoded text so HTML numeric character
                // references (e.g. `&#27;` or `&#x1b;`) can never emit raw
                // control bytes or terminal escape sequences.
                let safe = crate::approval::visible_text(&text);
                if self.in_code_block {
                    self.code_buf.push_str(&safe);
                } else {
                    if let Some((_, label)) = self.link_stack.last_mut() {
                        label.push_str(&safe);
                    }
                    let mut span_style = self.style.clone();
                    if self.table.as_ref().is_some_and(|t| t.in_head) {
                        span_style.bold = true;
                    }
                    self.push_span(Span { text: safe, style: span_style });
                }
            }
            Event::Code(code) => {
                let safe = crate::approval::visible_text(&code);
                if let Some((_, label)) = self.link_stack.last_mut() {
                    label.push_str(&safe);
                }
                let mut span_style = self.style.clone();
                span_style.code = true;
                if self.table.as_ref().is_some_and(|t| t.in_head) {
                    span_style.bold = true;
                }
                self.push_span(Span { text: safe, style: span_style });
            }
            Event::SoftBreak => {
                if self.in_code_block {
                    self.code_buf.push('\n');
                } else {
                    self.push_span(Span { text: " ".to_string(), style: self.style.clone() });
                }
            }
            Event::HardBreak => {
                if self.in_code_block {
                    self.code_buf.push('\n');
                } else {
                    self.push_span(Span { text: "\n".to_string(), style: self.style.clone() });
                }
            }
            Event::Rule => {
                self.flush_inline();
                let rule = "─".repeat(self.prose_width.min(40));
                self.blocks.push(if self.color {
                    format!("{DIM}{rule}{RESET}")
                } else {
                    rule
                });
            }
            Event::TaskListMarker(checked) => {
                let marker = if checked { "[x] " } else { "[ ] " };
                self.push_span(Span { text: marker.to_string(), style: self.style.clone() });
            }
            Event::Html(html) | Event::InlineHtml(html) => {
                let safe = crate::approval::visible_text(&html);
                if self.in_code_block {
                    self.code_buf.push_str(&safe);
                } else {
                    self.push_span(Span { text: safe, style: self.style.clone() });
                }
            }
            _ => {}
        }
    }

    fn finish(mut self) -> String {
        self.flush_inline();
        if let Some(t) = self.table.take() {
            let rendered = render_table(&t, self.table_width, self.color);
            if !rendered.is_empty() {
                self.blocks.push(rendered);
            }
        }
        join_blocks(&self.blocks)
    }
}

/// Render a complete Markdown chunk to terminal-ready text wrapped to `width`.
pub fn render_document(input: &str, width: usize, color: bool) -> String {
    let clean = crate::approval::visible_text(input);
    if clean.trim().is_empty() {
        return String::new();
    }
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);

    let mut renderer = DocRenderer::new(width, color);
    for event in Parser::new_ext(&clean, options) {
        renderer.handle_event(event);
    }
    renderer.finish()
}

fn join_blocks(blocks: &[String]) -> String {
    if blocks.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for (i, block) in blocks.iter().enumerate() {
        if i > 0 {
            if is_list_block(&blocks[i - 1]) && is_list_block(block) {
                out.push('\n');
            } else {
                out.push_str("\n\n");
            }
        }
        out.push_str(block);
    }
    out
}

fn is_list_block(block: &str) -> bool {
    let trimmed = strip_leading_ansi_and_space(block);
    trimmed.starts_with("• ")
        || trimmed.starts_with("◦ ")
        || trimmed
            .split_once(". ")
            .is_some_and(|(num, _)| !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()))
}

fn strip_leading_ansi_and_space(s: &str) -> &str {
    let mut rest = s;
    loop {
        rest = rest.trim_start_matches(' ');
        if let Some(after) = rest.strip_prefix("\x1b[")
            && let Some(end) = after.find(|c: char| ('@'..='~').contains(&c))
        {
            rest = &after[end + 1..];
            continue;
        }
        return rest;
    }
}

fn heading_level_num(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn block_prefixes(
    quote_depth: usize,
    lists: &mut [ListState],
    color: bool,
) -> (String, usize, String, usize) {
    let mut first = String::new();
    let mut first_w = 0usize;
    let mut cont = String::new();
    let mut cont_w = 0usize;

    for _ in 0..quote_depth {
        if color {
            first.push_str(&format!("{DIM}│{RESET} "));
            cont.push_str(&format!("{DIM}│{RESET} "));
        } else {
            first.push_str("│ ");
            cont.push_str("│ ");
        }
        first_w += 2;
        cont_w += 2;
    }

    if !lists.is_empty() {
        let depth = lists.len();
        let outer_indent = "  ".repeat(depth.saturating_sub(1));
        first.push_str(&outer_indent);
        cont.push_str(&outer_indent);
        first_w += outer_indent.len();
        cont_w += outer_indent.len();

        let top = lists.last_mut().unwrap();
        if top.item_pending_marker {
            top.item_pending_marker = false;
            let raw_marker = match top.next_number.as_mut() {
                Some(n) => {
                    let s = format!("{n}. ");
                    *n = n.saturating_add(1);
                    s
                }
                None => {
                    if depth <= 1 { "• ".to_string() } else { "◦ ".to_string() }
                }
            };
            let mw = UnicodeWidthStr::width(raw_marker.as_str());
            top.last_marker_width = mw;
            if color {
                let marker_body = raw_marker.trim_end();
                first.push_str(&format!("{DIM}{marker_body}{RESET} "));
            } else {
                first.push_str(&raw_marker);
            }
            cont.push_str(&" ".repeat(mw));
            first_w += mw;
            cont_w += mw;
        } else {
            let pad = " ".repeat(top.last_marker_width);
            first.push_str(&pad);
            cont.push_str(&pad);
            first_w += top.last_marker_width;
            cont_w += top.last_marker_width;
        }
    }

    (first, first_w, cont, cont_w)
}

fn render_code_block(
    body: &str,
    lang: &str,
    quote_depth: usize,
    lists: &mut [ListState],
    color: bool,
) -> String {
    let (first_prefix, _, cont_prefix, _) = block_prefixes(quote_depth, lists, color);
    let bar = if color { format!("{DIM}│{RESET} ") } else { "│ ".to_string() };
    let mut lines: Vec<String> = Vec::new();
    let mut used_first = false;
    let mut next_prefix = || -> &str {
        if !used_first {
            used_first = true;
            &first_prefix
        } else {
            &cont_prefix
        }
    };

    if !lang.is_empty() {
        let p = next_prefix();
        let header = format!("── {lang}");
        if color {
            lines.push(format!("{p}{DIM}{header}{RESET}"));
        } else {
            lines.push(format!("{p}{header}"));
        }
    }
    let trimmed = body.strip_suffix('\n').unwrap_or(body);
    for line in trimmed.split('\n') {
        let p = next_prefix();
        if color {
            lines.push(format!("{p}{bar}{CODE}{line}{RESET}"));
        } else {
            lines.push(format!("{p}{bar}{line}"));
        }
    }
    lines.join("\n")
}

/// Allowlist link destinations safe for terminal OSC-8 hyperlinks.
fn osc8_uri(target: &str) -> Option<String> {
    if !is_safe_target_bytes(target) {
        return None;
    }
    let lower = target.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:")
    {
        if target.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
            return Some(target.to_string());
        }
        return None;
    }
    // Single leading slash only: reject `//host/share` network/UNC paths.
    if target.starts_with('/') && !target.starts_with("//") {
        let path = strip_trailing_line_col_suffix(target);
        let encoded: String = path
            .split('/')
            .map(percent_encode_segment)
            .collect::<Vec<_>>()
            .join("/");
        return Some(format!("file://{encoded}"));
    }
    None
}

/// Bounded visible fallback for non-OSC-8 targets; omits three active schemes.
fn safe_visible_link_fallback(target: &str) -> Option<String> {
    if !is_safe_target_bytes(target) {
        return None;
    }
    let lower = target.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
    {
        return None;
    }
    let count = target.chars().count();
    if count <= MAX_VISIBLE_LINK_CHARS {
        Some(target.to_string())
    } else {
        let prefix: String = target.chars().take(MAX_VISIBLE_LINK_CHARS - 1).collect();
        Some(format!("{prefix}…"))
    }
}

fn is_safe_target_bytes(target: &str) -> bool {
    !target.is_empty()
        && target.len() <= MAX_LINK_URI_BYTES
        && !target.chars().any(|c| c.is_control() || c == '\u{fffd}')
}

/// Strip trailing `:line` or `:line:col` suffixes from a filesystem path.
fn strip_trailing_line_col_suffix(mut path: &str) -> &str {
    for _ in 0..2 {
        match path.rsplit_once(':') {
            Some((head, tail))
                if !head.is_empty()
                    && !tail.is_empty()
                    && tail.chars().all(|c| c.is_ascii_digit()) =>
            {
                path = head;
            }
            _ => break,
        }
    }
    path
}

fn percent_encode_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for byte in seg.bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if keep {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Block-buffered streaming Markdown renderer.
///
/// Incrementally scans incoming sanitised lines and flushes at blank lines,
/// ATX headings, and closing code fences (tracking both top-level and indented
/// fences), with a 64 KiB hard buffer ceiling so memory stays bounded even on
/// uninterrupted streams. Call `flush` at turn end or before an interrupting
/// prompt, and `reset` on a superseding retry.
pub struct MarkdownStream {
    buf: String,
    scanned: usize,
    fence: Option<(char, usize)>,
    prev_table_row: bool,
    width: usize,
    color: bool,
    emitted_any: bool,
    line_ended: bool,
}

impl MarkdownStream {
    pub fn new(width: usize, color: bool) -> Self {
        Self {
            buf: String::new(),
            scanned: 0,
            fence: None,
            prev_table_row: false,
            width,
            color,
            emitted_any: false,
            line_ended: false,
        }
    }

    /// The caller ended the line the last block stopped on, so the next block
    /// needs one newline fewer to leave a single blank line between them.
    pub fn line_ended(&mut self) {
        self.line_ended = true;
    }

    pub fn push(&mut self, raw_delta: &str) -> String {
        if raw_delta.is_empty() {
            return String::new();
        }
        // Slice incoming deltas before sanitising so `approval::visible_text`
        // (at most 3x expansion for 1-byte C0 controls -> 3-byte U+FFFD) and
        // `self.buf` each stay within `MAX_STREAM_BUF_BYTES` even on a single
        // huge or unbroken delta.
        let mut out = String::new();
        let mut raw_rest = raw_delta;
        while !raw_rest.is_empty() {
            let raw_take = floor_char_boundary(raw_rest, MAX_STREAM_BUF_BYTES / 3);
            debug_assert!(raw_take > 0);
            let safe = crate::approval::visible_text(&raw_rest[..raw_take]);
            raw_rest = &raw_rest[raw_take..];

            let mut safe_rest = safe.as_str();
            while !safe_rest.is_empty() {
                let space = MAX_STREAM_BUF_BYTES.saturating_sub(self.buf.len());
                if space < 4 {
                    out.push_str(&self.force_flush_bounded());
                    continue;
                }
                let take = floor_char_boundary(safe_rest, space);
                debug_assert!(take > 0);
                self.buf.push_str(&safe_rest[..take]);
                safe_rest = &safe_rest[take..];
                out.push_str(&self.try_flush_ready());
            }
        }
        out
    }

    fn try_flush_ready(&mut self) -> String {
        let split_at = self.advance_scan();
        if split_at > 0 {
            let chunk: String = self.buf.drain(..split_at).collect();
            self.scanned = self.scanned.saturating_sub(split_at);
            return self.render_chunk(&chunk);
        }

        // Soft flush for long newline-delimited prose outside fences/tables.
        if self.buf.len() > STREAM_SOFT_FLUSH_BYTES && self.fence.is_none() {
            let mut last_safe = 0usize;
            let mut pos = 0usize;
            for raw_line in self.buf.split_inclusive('\n') {
                let Some(line) = raw_line.strip_suffix('\n') else {
                    break;
                };
                pos += raw_line.len();
                let trimmed = line.trim();
                if !trimmed.starts_with('|') && !trimmed.contains(" | ") {
                    last_safe = pos;
                }
            }
            if last_safe > 0 {
                let chunk: String = self.buf.drain(..last_safe).collect();
                self.scanned = self.scanned.saturating_sub(last_safe);
                return self.render_chunk(&chunk);
            }
        }

        // Hard memory cap: flush at or above MAX_STREAM_BUF_BYTES even inside
        // an open fence, wide pipe block, or unbroken line.
        if self.buf.len() >= MAX_STREAM_BUF_BYTES {
            return self.force_flush_bounded();
        }
        String::new()
    }

    pub fn flush(&mut self) -> String {
        if self.buf.is_empty() {
            return String::new();
        }
        let rest = std::mem::take(&mut self.buf);
        self.scanned = 0;
        self.fence = None;
        self.prev_table_row = false;
        self.render_chunk(&rest)
    }

    pub fn reset(&mut self) {
        self.buf.clear();
        self.scanned = 0;
        self.fence = None;
        self.prev_table_row = false;
        self.emitted_any = false;
        self.line_ended = false;
    }

    /// Incrementally scan only complete lines appended since `self.scanned`.
    fn advance_scan(&mut self) -> usize {
        let mut split_at = 0usize;
        let tail = &self.buf[self.scanned..];
        let mut advanced = 0usize;

        for raw_line in tail.split_inclusive('\n') {
            let Some(line) = raw_line.strip_suffix('\n') else {
                break;
            };
            advanced += raw_line.len();
            let line_end = self.scanned + advanced;

            if let Some((fch, flen)) = self.fence {
                if is_closing_fence(line, fch, flen) {
                    self.fence = None;
                    split_at = line_end;
                }
                self.prev_table_row = false;
                continue;
            }

            if let Some((fch, flen)) = opening_fence(line) {
                self.fence = Some((fch, flen));
                self.prev_table_row = false;
                continue;
            }

            let trimmed = line.trim();
            if trimmed.is_empty() || (is_atx_heading(trimmed) && !self.prev_table_row) {
                split_at = line_end;
                self.prev_table_row = false;
            } else {
                self.prev_table_row = trimmed.starts_with('|') || trimmed.contains(" | ");
            }
        }

        self.scanned += advanced;
        split_at
    }

    fn force_flush_bounded(&mut self) -> String {
        if self.buf.is_empty() {
            return String::new();
        }
        let reopen_len = self
            .fence
            .map_or(0, |(_, flen)| flen.min(MAX_FENCE_REOPEN_LEN) + 1);
        let limit = floor_char_boundary(&self.buf, self.buf.len().min(MAX_STREAM_BUF_BYTES));
        // Prefer a newline (or whitespace) boundary inside `limit` only when
        // draining up to it frees meaningful headroom even after any fence
        // re-open prefix; otherwise split the unbroken line at a UTF-8 boundary.
        let min_useful_cut = (reopen_len + 1).max(limit / 2);
        let cut = self.buf[..limit]
            .rfind('\n')
            .map(|idx| idx + 1)
            .filter(|&c| c >= min_useful_cut)
            .or_else(|| {
                self.buf[..limit]
                    .rfind([' ', '\t'])
                    .map(|idx| idx + 1)
                    .filter(|&c| c >= min_useful_cut)
            })
            .unwrap_or(limit);
        let chunk: String = self.buf.drain(..cut).collect();
        self.scanned = self.scanned.saturating_sub(cut);
        // CommonMark auto-closes an unclosed fence at EOF of `chunk`, so we
        // do not append a synthetic closing fence. Re-open in `self.buf` when
        // the fence length fits `MAX_FENCE_REOPEN_LEN` so continuation chunks
        // stay styled as code; drop tracking on pathological >256-char fences
        // rather than injecting a shorter mismatched fence.
        if let Some((fch, flen)) = self.fence {
            if flen <= MAX_FENCE_REOPEN_LEN {
                let fence_str: String = std::iter::repeat_n(fch, flen).collect();
                let reopen = format!("{fence_str}\n");
                self.buf.insert_str(0, &reopen);
                self.scanned += reopen.len();
            } else {
                self.fence = None;
            }
        }
        self.render_chunk(&chunk)
    }

    fn render_chunk(&mut self, chunk: &str) -> String {
        let rendered = render_document(chunk, self.width, self.color);
        if rendered.is_empty() {
            return String::new();
        }
        let mut out = String::new();
        if self.emitted_any {
            out.push_str(if self.line_ended { "\n" } else { "\n\n" });
        }
        out.push_str(&rendered);
        self.emitted_any = true;
        self.line_ended = false;
        out
    }
}

fn floor_char_boundary(s: &str, max: usize) -> usize {
    let mut idx = max.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn strip_container_prefix(mut line: &str) -> &str {
    loop {
        line = line.trim_start_matches(' ');
        if let Some(rest) = line.strip_prefix('>') {
            line = rest;
            continue;
        }
        if let Some(rest) = line
            .strip_prefix("- ")
            .or_else(|| line.strip_prefix("* "))
            .or_else(|| line.strip_prefix("+ "))
        {
            line = rest;
            continue;
        }
        if let Some((num, rest)) = line.split_once(". ")
            && !num.is_empty()
            && num.chars().all(|c| c.is_ascii_digit())
        {
            line = rest;
            continue;
        }
        return line;
    }
}

fn opening_fence(line: &str) -> Option<(char, usize)> {
    // Allow leading spaces and list/blockquote prefixes so fenced code inside
    // list items or blockquotes is tracked across internal blank lines.
    let rest = strip_container_prefix(line);
    let first = rest.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = rest.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let info = &rest[count..];
    if first == '`' && info.contains('`') {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(line: &str, ch: char, open_len: usize) -> bool {
    let rest = strip_container_prefix(line);
    let count = rest.chars().take_while(|&c| c == ch).count();
    count >= open_len && rest[count..].trim().is_empty()
}

fn is_atx_heading(trimmed: &str) -> bool {
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    (1..=6).contains(&hashes)
        && trimmed.as_bytes().get(hashes).is_none_or(|&b| b == b' ' || b == b'\t')
}

#[cfg(test)]
#[path = "markdown_tests.rs"]
mod tests;

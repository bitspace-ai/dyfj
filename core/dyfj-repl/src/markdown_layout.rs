//! Styled span word-wrapping and GFM table layout for `dyfj-repl`.

use crate::style::{BOLD, CODE, DIM, HEADING_1, HEADING_2, ITALIC, LINK, RESET, STRIKE};
use pulldown_cmark::Alignment;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct InlineStyle {
    pub(crate) bold: bool,
    pub(crate) italic: bool,
    pub(crate) strike: bool,
    pub(crate) code: bool,
    pub(crate) heading: Option<u8>,
    /// Validated OSC-8 target URI (only populated when `color` is true).
    pub(crate) link: Option<String>,
    /// Underline/color link styling even when OSC-8 is not emitted.
    pub(crate) is_link: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Span {
    pub(crate) text: String,
    pub(crate) style: InlineStyle,
}

#[derive(Clone, Debug)]
enum Token {
    Newline,
    Space(InlineStyle),
    Cluster(Vec<Span>),
}

pub(crate) struct TableBuilder {
    pub(crate) alignments: Vec<Alignment>,
    pub(crate) header: Vec<Vec<Span>>,
    pub(crate) rows: Vec<Vec<Vec<Span>>>,
    pub(crate) current_row: Vec<Vec<Span>>,
    pub(crate) current_cell: Vec<Span>,
    pub(crate) in_head: bool,
}

impl TableBuilder {
    pub(crate) fn new(alignments: Vec<Alignment>) -> Self {
        Self {
            alignments,
            header: Vec::new(),
            rows: Vec::new(),
            current_row: Vec::new(),
            current_cell: Vec::new(),
            in_head: false,
        }
    }
}

struct LinePacker<'a> {
    max_width: usize,
    first_prefix: &'a str,
    first_prefix_width: usize,
    cont_prefix: &'a str,
    cont_prefix_width: usize,
    color: bool,
    lines: Vec<String>,
    cur: Vec<Span>,
    cur_w: usize,
    pending_space: Option<InlineStyle>,
    is_first_line: bool,
}

impl<'a> LinePacker<'a> {
    fn avail(&self) -> usize {
        let pw = if self.is_first_line { self.first_prefix_width } else { self.cont_prefix_width };
        self.max_width.saturating_sub(pw).max(1)
    }

    fn emit_line(&mut self) {
        let taken = std::mem::take(&mut self.cur);
        let prefix = if self.is_first_line { self.first_prefix } else { self.cont_prefix };
        self.lines.push(render_styled_line(prefix, &taken, self.color));
        self.cur_w = 0;
        self.is_first_line = false;
    }

    fn hard_wrap_cluster(&mut self, cluster: Vec<Span>) {
        let mut slice_cur: Vec<Span> = Vec::new();
        let mut slice_w: usize = 0;
        for frag in cluster {
            let mut piece = String::new();
            for ch in frag.text.chars() {
                let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
                if slice_w > 0 && slice_w + cw > self.avail() {
                    if !piece.is_empty() {
                        slice_cur.push(Span {
                            text: std::mem::take(&mut piece),
                            style: frag.style.clone(),
                        });
                    }
                    self.cur.append(&mut slice_cur);
                    self.cur_w = slice_w;
                    self.emit_line();
                    slice_w = 0;
                }
                piece.push(ch);
                slice_w += cw;
            }
            if !piece.is_empty() {
                slice_cur.push(Span { text: piece, style: frag.style });
            }
        }
        self.cur.append(&mut slice_cur);
        self.cur_w = slice_w;
    }
}

/// Tokenize inline spans into whitespace-separated unbreakable word clusters
/// (so punctuation glued to `**bold**` or `[link](url).` never orphans on the
/// next line) and wrap them to `max_width` using Unicode display width.
pub(crate) fn wrap_spans(
    spans: &[Span],
    max_width: usize,
    first_prefix: &str,
    first_prefix_width: usize,
    cont_prefix: &str,
    cont_prefix_width: usize,
    color: bool,
) -> Vec<String> {
    let mut packer = LinePacker {
        max_width,
        first_prefix,
        first_prefix_width,
        cont_prefix,
        cont_prefix_width,
        color,
        lines: Vec::new(),
        cur: Vec::new(),
        cur_w: 0,
        pending_space: None,
        is_first_line: true,
    };

    for token in tokenize_spans(spans) {
        match token {
            Token::Newline => {
                packer.pending_space = None;
                packer.emit_line();
            }
            Token::Space(sp_style) => {
                if packer.cur_w > 0 {
                    packer.pending_space = Some(sp_style);
                }
            }
            Token::Cluster(cluster) => {
                let cluster_w = cluster_width(&cluster);
                let space_w = usize::from(packer.pending_space.is_some());
                if packer.cur_w > 0 && packer.cur_w + space_w + cluster_w > packer.avail() {
                    packer.pending_space = None;
                    packer.emit_line();
                }

                if packer.cur_w == 0 && cluster_w > packer.avail() {
                    packer.pending_space = None;
                    packer.hard_wrap_cluster(cluster);
                } else {
                    if let Some(sp_style) = packer.pending_space.take() {
                        packer.cur.push(Span { text: " ".to_string(), style: sp_style });
                        packer.cur_w += 1;
                    }
                    packer.cur_w += cluster_w;
                    packer.cur.extend(cluster);
                }
            }
        }
    }

    if !packer.cur.is_empty() {
        packer.emit_line();
    }

    packer.lines
}

fn tokenize_spans(spans: &[Span]) -> Vec<Token> {
    let mut tokens: Vec<Token> = Vec::new();
    let mut cluster: Vec<Span> = Vec::new();

    let flush_cluster = |cluster: &mut Vec<Span>, tokens: &mut Vec<Token>| {
        if !cluster.is_empty() {
            tokens.push(Token::Cluster(std::mem::take(cluster)));
        }
    };

    for span in spans {
        let mut word = String::new();
        for ch in span.text.chars() {
            if ch == '\n' {
                if !word.is_empty() {
                    cluster.push(Span {
                        text: std::mem::take(&mut word),
                        style: span.style.clone(),
                    });
                }
                flush_cluster(&mut cluster, &mut tokens);
                tokens.push(Token::Newline);
            } else if ch.is_whitespace() {
                if !word.is_empty() {
                    cluster.push(Span {
                        text: std::mem::take(&mut word),
                        style: span.style.clone(),
                    });
                }
                flush_cluster(&mut cluster, &mut tokens);
                let sp_style = if span.style.is_link {
                    span.style.clone()
                } else {
                    InlineStyle { heading: span.style.heading, ..InlineStyle::default() }
                };
                if !matches!(tokens.last(), Some(Token::Space(_))) {
                    tokens.push(Token::Space(sp_style));
                }
            } else {
                word.push(ch);
            }
        }
        if !word.is_empty() {
            cluster.push(Span { text: word, style: span.style.clone() });
        }
    }
    flush_cluster(&mut cluster, &mut tokens);
    tokens
}

fn cluster_width(cluster: &[Span]) -> usize {
    cluster.iter().map(|s| UnicodeWidthStr::width(s.text.as_str())).sum()
}

fn render_styled_line(prefix: &str, spans: &[Span], color: bool) -> String {
    let mut out = String::from(prefix);
    if !color {
        for span in spans {
            out.push_str(&span.text);
        }
        return out;
    }

    let mut coalesced: Vec<Span> = Vec::new();
    for span in spans {
        if span.text.is_empty() {
            continue;
        }
        if let Some(last) = coalesced.last_mut()
            && last.style == span.style
        {
            last.text.push_str(&span.text);
        } else {
            coalesced.push(span.clone());
        }
    }

    for span in coalesced {
        let codes = sgr_codes(&span.style);
        if let Some(uri) = &span.style.link {
            out.push_str("\x1b]8;;");
            out.push_str(uri);
            out.push('\x07');
        }
        if !codes.is_empty() {
            out.push_str(&codes);
            out.push_str(&span.text);
            out.push_str(RESET);
        } else {
            out.push_str(&span.text);
        }
        if span.style.link.is_some() {
            out.push_str("\x1b]8;;\x07");
        }
    }
    out
}

fn sgr_codes(style: &InlineStyle) -> String {
    let mut codes = String::new();
    if let Some(level) = style.heading {
        codes.push_str(match level {
            1 => HEADING_1,
            2 => HEADING_2,
            _ => BOLD,
        });
    }
    if style.is_link {
        codes.push_str(LINK);
    }
    if style.code {
        codes.push_str(CODE);
    }
    if style.bold && style.heading.is_none() {
        codes.push_str(BOLD);
    }
    if style.italic {
        codes.push_str(ITALIC);
    }
    if style.strike {
        codes.push_str(STRIKE);
    }
    codes
}

pub(crate) fn render_table(table: &TableBuilder, max_width: usize, color: bool) -> String {
    let ncols = table
        .header
        .len()
        .max(table.rows.iter().map(Vec::len).max().unwrap_or(0));
    if ncols == 0 {
        return String::new();
    }

    let sep_overhead = 3 * ncols.saturating_sub(1);
    // If the terminal cannot fit at least 3 columns per cell plus separators,
    // fall back to a wrapped per-row card layout so lines never overflow.
    if max_width < sep_overhead.saturating_add(ncols * 3) {
        return render_table_as_cards(table, ncols, max_width.max(1), color);
    }
    let avail = max_width - sep_overhead;

    let mut natural = vec![3usize; ncols];
    let measure_row = |row: &[Vec<Span>], natural: &mut [usize]| {
        for (c, cell) in row.iter().enumerate().take(ncols) {
            let w = plain_cell_width(cell);
            if w > natural[c] {
                natural[c] = w;
            }
        }
    };
    measure_row(&table.header, &mut natural);
    for row in &table.rows {
        measure_row(row, &mut natural);
    }

    let col_widths = allocate_column_widths(&natural, avail);
    let sep = if color { format!("{DIM} │ {RESET}") } else { " │ ".to_string() };
    let rule_raw = col_widths
        .iter()
        .map(|&w| "─".repeat(w))
        .collect::<Vec<_>>()
        .join("─┼─");
    let rule = if color { format!("{DIM}{rule_raw}{RESET}") } else { rule_raw };

    let mut out: Vec<String> = Vec::new();
    if !table.header.is_empty() {
        out.extend(render_table_row(&table.header, &col_widths, &table.alignments, &sep, color));
        out.push(rule.clone());
    }

    let rendered_rows: Vec<Vec<String>> = table
        .rows
        .iter()
        .map(|row| render_table_row(row, &col_widths, &table.alignments, &sep, color))
        .collect();
    let has_multiline = rendered_rows.iter().any(|r| r.len() > 1);
    for (i, row_lines) in rendered_rows.into_iter().enumerate() {
        if i > 0 && has_multiline {
            out.push(rule.clone());
        }
        out.extend(row_lines);
    }

    out.join("\n")
}

/// Narrow-terminal / many-column fallback: render each row as `Header: value`
/// lines wrapped to `max_width` so no line overflows the terminal.
fn render_table_as_cards(
    table: &TableBuilder,
    ncols: usize,
    max_width: usize,
    color: bool,
) -> String {
    let sep_line = {
        let raw = "─".repeat(max_width.min(40));
        if color { format!("{DIM}{raw}{RESET}") } else { raw }
    };
    let mut blocks: Vec<String> = Vec::new();
    for row in &table.rows {
        let mut lines: Vec<String> = Vec::new();
        for c in 0..ncols {
            let mut combined: Vec<Span> = Vec::new();
            if let Some(hcell) = table.header.get(c)
                && !hcell.is_empty()
            {
                for sp in hcell {
                    let mut hsp = sp.clone();
                    hsp.style.bold = true;
                    combined.push(hsp);
                }
                combined.push(Span {
                    text: ": ".to_string(),
                    style: InlineStyle { bold: true, ..InlineStyle::default() },
                });
            }
            if let Some(cell) = row.get(c) {
                combined.extend(cell.iter().cloned());
            }
            if !combined.is_empty() {
                lines.extend(wrap_spans(&combined, max_width, "", 0, "  ", 2, color));
            }
        }
        if !lines.is_empty() {
            blocks.push(lines.join("\n"));
        }
    }
    if blocks.is_empty() && !table.header.is_empty() {
        let mut header_spans: Vec<Span> = Vec::new();
        for (i, cell) in table.header.iter().enumerate() {
            if i > 0 {
                header_spans.push(Span { text: " · ".to_string(), style: InlineStyle::default() });
            }
            header_spans.extend(cell.iter().cloned());
        }
        return wrap_spans(&header_spans, max_width, "", 0, "", 0, color).join("\n");
    }
    blocks.join(&format!("\n{sep_line}\n"))
}

fn plain_cell_width(cell: &[Span]) -> usize {
    let mut w = 0usize;
    let mut prev_space = true;
    for span in cell {
        for ch in span.text.chars() {
            if ch.is_whitespace() {
                if !prev_space {
                    w += 1;
                    prev_space = true;
                }
            } else {
                w += UnicodeWidthChar::width(ch).unwrap_or(0);
                prev_space = false;
            }
        }
    }
    if prev_space && w > 0 { w - 1 } else { w }
}

fn allocate_column_widths(natural: &[usize], avail: usize) -> Vec<usize> {
    let ncols = natural.len();
    if natural.iter().sum::<usize>() <= avail {
        return natural.to_vec();
    }

    let base_floor = (avail / ncols).clamp(3, 14);
    let mut widths: Vec<usize> = natural.iter().map(|&n| n.min(base_floor)).collect();
    let used: usize = widths.iter().sum();
    if used >= avail {
        while widths.iter().sum::<usize>() > avail {
            if let Some((idx, _)) = widths.iter().enumerate().max_by_key(|&(_, &w)| w) {
                if widths[idx] <= 1 {
                    break;
                }
                widths[idx] -= 1;
            }
        }
        return widths;
    }

    let remaining = avail - used;
    let deficits: Vec<usize> = (0..ncols).map(|i| natural[i].saturating_sub(widths[i])).collect();
    let total_deficit: usize = deficits.iter().sum();
    if total_deficit == 0 {
        return widths;
    }

    let mut granted = 0usize;
    for i in 0..ncols {
        let share = ((deficits[i] * remaining) / total_deficit).min(deficits[i]);
        widths[i] += share;
        granted += share;
    }
    let mut leftover = remaining.saturating_sub(granted);
    while leftover > 0 {
        let mut progressed = false;
        let mut order: Vec<usize> = (0..ncols).collect();
        order.sort_by_key(|&i| std::cmp::Reverse(natural[i].saturating_sub(widths[i])));
        for i in order {
            if leftover == 0 {
                break;
            }
            if widths[i] < natural[i] {
                widths[i] += 1;
                leftover -= 1;
                progressed = true;
            }
        }
        if !progressed {
            break;
        }
    }
    widths
}

fn render_table_row(
    row: &[Vec<Span>],
    col_widths: &[usize],
    alignments: &[Alignment],
    sep: &str,
    color: bool,
) -> Vec<String> {
    let ncols = col_widths.len();
    let mut wrapped_cols: Vec<Vec<(String, usize)>> = Vec::with_capacity(ncols);
    let mut height = 1usize;

    for (c, &col_w) in col_widths.iter().enumerate() {
        let cell = row.get(c).map(Vec::as_slice).unwrap_or(&[]);
        let measured: Vec<(String, usize)> = wrap_spans(cell, col_w, "", 0, "", 0, color)
            .into_iter()
            .map(|l| {
                let vw = visible_width(&l);
                (l, vw)
            })
            .collect();
        height = height.max(measured.len());
        wrapped_cols.push(measured);
    }

    let mut out = Vec::with_capacity(height);
    for r in 0..height {
        let mut line = String::new();
        for (c, &col_w) in col_widths.iter().enumerate() {
            if c > 0 {
                line.push_str(sep);
            }
            let (text, vw) = wrapped_cols[c]
                .get(r)
                .map(|(s, w)| (s.as_str(), *w))
                .unwrap_or(("", 0));
            let pad = col_w.saturating_sub(vw);
            match alignments.get(c).copied().unwrap_or(Alignment::None) {
                Alignment::Right => {
                    line.push_str(&" ".repeat(pad));
                    line.push_str(text);
                }
                Alignment::Center => {
                    let left = pad / 2;
                    line.push_str(&" ".repeat(left));
                    line.push_str(text);
                    line.push_str(&" ".repeat(pad - left));
                }
                Alignment::Left | Alignment::None => {
                    line.push_str(text);
                    line.push_str(&" ".repeat(pad));
                }
            }
        }
        out.push(line);
    }
    out
}

/// Measure display width of a string that may contain ANSI CSI or OSC-8 sequences.
pub(crate) fn visible_width(s: &str) -> usize {
    let mut width = 0usize;
    let bytes = s.as_bytes();
    let mut i = 0usize;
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
        width += UnicodeWidthChar::width(ch).unwrap_or(0);
        i += ch.len_utf8();
    }
    width
}

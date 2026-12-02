//! Per-turn terminal view: live status line, block-buffered Markdown stream,
//! and the tool-call evidence ledger that closes a turn.

use crate::evidence;
use crate::markdown;
use crate::progress;
use crate::session::Session;
use crate::style;
use std::io::Write;
use std::time::Instant;

pub(crate) struct TurnView {
    pub(crate) status: progress::StatusLine,
    pub(crate) ledger: evidence::Ledger,
    pub(crate) color: bool,
    pub(crate) width: usize,
    pub(crate) markdown: markdown::MarkdownStream,
    pub(crate) rendered_any: bool,
}

impl TurnView {
    pub(crate) fn new(terminal: bool, now: Instant) -> Self {
        let color = terminal && style::color_enabled();
        let width = if terminal { style::terminal_width() } else { 80 };
        TurnView {
            status: progress::StatusLine::new(terminal, now),
            ledger: evidence::Ledger::default(),
            color,
            width,
            markdown: markdown::MarkdownStream::new(width, color),
            rendered_any: false,
        }
    }

    /// Flush any buffered Markdown block to stdout before an interrupting line
    /// or turn completion.
    pub(crate) fn flush_markdown(&mut self) {
        let rendered = self.markdown.flush();
        if !rendered.is_empty() {
            self.status.clear();
            print!("{rendered}");
            let _ = std::io::stdout().flush();
            self.status.observe_text(&rendered, Instant::now());
            self.rendered_any = true;
        }
    }

    /// Print the evidence summary and keep every call for `/evidence`.
    pub(crate) fn close(&mut self, session: &mut Session) {
        self.close_with(session, evidence::Ledger::summary);
    }

    /// `close` for a turn that failed, which has no reply to speak of.
    pub(crate) fn close_failed(&mut self, session: &mut Session) {
        self.close_with(session, evidence::Ledger::failed_summary);
    }

    fn close_with(
        &mut self,
        session: &mut Session,
        summary: fn(&evidence::Ledger, i64) -> Vec<String>,
    ) {
        self.flush_markdown();
        self.status.clear();
        let elapsed = self.status.elapsed(Instant::now()).as_millis() as i64;
        for line in summary(&self.ledger, elapsed) {
            eprintln!("{}", style::dim(&line, self.color));
        }
        session.last_evidence = Some(self.ledger.every_call());
    }

    /// Start a whole line of progress: flush buffered answer text, erase the
    /// status line, and end any streamed text the cursor is still on.
    pub(crate) fn line(&mut self, line: &str) {
        self.flush_markdown();
        self.status.clear();
        if self.status.needs_newline() {
            println!();
        }
        println!("{}", style::dim(line, self.color));
        self.status.printed_line();
    }
}

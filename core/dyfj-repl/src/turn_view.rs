//! Per-turn terminal view: live status line, block-buffered Markdown stream,
//! and the tool-call evidence ledger that closes a turn.

use crate::activity;
use crate::evidence;
use crate::markdown;
use crate::progress;
use crate::session::Session;
use crate::style;
use serde_json::Value;
use std::io::Write;
use std::time::Instant;

pub(crate) struct TurnView {
    pub(crate) status: progress::StatusLine,
    pub(crate) ledger: evidence::Ledger,
    pub(crate) color: bool,
    pub(crate) width: usize,
    pub(crate) markdown: markdown::MarkdownStream,
    pub(crate) rendered_any: bool,
    /// Print routine activity too (`/activity`, `DYFJ_ACTIVITY`).
    show_activity: bool,
}

impl TurnView {
    pub(crate) fn new(terminal: bool, show_activity: bool, now: Instant) -> Self {
        let color = terminal && style::color_enabled();
        let width = if terminal { style::terminal_width() } else { 80 };
        TurnView {
            status: progress::StatusLine::new(terminal, now),
            ledger: evidence::Ledger::default(),
            color,
            width,
            markdown: markdown::MarkdownStream::new(width, color),
            rendered_any: false,
            show_activity,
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
        session.last_evidence = Some(std::mem::take(&mut self.ledger));
    }

    /// Whether an event's line reaches scrollback. Without a terminal there is
    /// no status line, so every line does. On one, the status line names a
    /// running native call and its completed line follows, so a started line
    /// as well would double every call.
    pub(crate) fn prints(&self, event: &Value) -> bool {
        if !self.status.enabled() {
            return true;
        }
        let started = event.get("type").and_then(Value::as_str) == Some("toolCallStarted");
        !started && (self.show_activity || !activity::is_routine(event))
    }

    /// End the text the cursor is on, for activity that prints no line. The
    /// reply's text on either side of a call stays separate, and the status
    /// line, which is drawn only at the start of a line, keeps showing.
    pub(crate) fn end_text(&mut self) {
        self.flush_markdown();
        if self.status.needs_newline() {
            self.status.clear();
            println!();
            self.status.printed_line();
            self.markdown.line_ended();
        }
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

#[cfg(test)]
mod tests {
    use super::TurnView;
    use serde_json::{Value, json};
    use std::time::Instant;

    fn completed(extra: Value) -> Value {
        let mut event = json!({"type": "toolCallCompleted", "commandId": "bash", "resultStatus": "exit 0"});
        for (key, value) in extra.as_object().unwrap() {
            event[key] = value.clone();
        }
        event
    }

    fn agent(status: &str) -> Value {
        json!({"type": "agentProgress", "kind": "tool_call", "toolCallId": "a", "title": "Run", "status": status})
    }

    fn routine() -> Vec<Value> {
        vec![
            json!({"type": "toolStepStarted", "step": 1}),
            completed(json!({})),
            agent("in_progress"),
            agent("completed"),
            json!({"type": "agentProgress", "kind": "plan", "plan": {"steps": []}}),
        ]
    }

    #[test]
    fn a_terminal_hides_routine_activity_unless_asked() {
        let quiet = TurnView::new(true, false, Instant::now());
        let shown = TurnView::new(true, true, Instant::now());
        for event in routine() {
            assert!(!quiet.prints(&event), "{event}");
            assert!(shown.prints(&event), "{event}");
        }
    }

    #[test]
    fn problems_and_notices_print_whatever_the_setting() {
        let quiet = TurnView::new(true, false, Instant::now());
        for event in [
            completed(json!({"resultStatus": "exit 1"})),
            json!({"type": "toolCallCompleted", "commandId": "bash"}),
            completed(json!({"isError": true})),
            completed(json!({"verdict": "approval_denied"})),
            agent("failed"),
            json!({"type": "toolStepLimitReached", "maxSteps": 4}),
            json!({"type": "toolResultTrimmed"}),
            json!({"type": "childApprovalParked", "label": "worker",
                "childSessionId": "01J9ZQ4W8X6V5T3R2P1N0M9K8H"}),
            json!({"type": "continuityReconstructing", "reason": "released",
                "priorMessagesProjected": 2, "priorMessagesLeftOut": 0}),
            json!({"type": "unparsedToolCallMarkupDetected"}),
        ] {
            assert!(quiet.ledger.activity_line(&event).is_some(), "no line for {event}");
            assert!(quiet.prints(&event), "{event}");
        }
    }

    /// An external agent repeats a call's id on every update, and a finished
    /// call can be updated again; each is still one call.
    #[test]
    fn the_status_line_counts_each_external_agent_call_once() {
        let start = Instant::now();
        let mut view = TurnView::new(true, false, start);
        let mut wrote_any = false;
        for (id, status) in [
            ("a", "pending"), ("a", "in_progress"), ("a", "completed"), ("a", "completed"),
            ("b", "in_progress"), ("c", "in_progress"), ("c", "failed"),
        ] {
            let event = json!({"type": "agentProgress", "kind": "tool_call",
                "toolCallId": id, "title": format!("Call {id}"), "status": status});
            crate::render(crate::client::StreamFrame::Event { event }, &mut wrote_any, &mut view);
        }
        let line = view.status.text(Instant::now()).unwrap();
        assert!(line.starts_with("… running external agent: Call b"), "{line}");
        assert!(line.contains(" · 3 calls · "), "{line}");
    }

    /// Without a terminal there is no status line, so the lines are the only
    /// sign of progress.
    #[test]
    fn output_that_is_not_a_terminal_keeps_every_line() {
        let piped = TurnView::new(false, false, Instant::now());
        let started = json!({"type": "toolCallStarted", "commandId": "bash"});
        for event in routine().into_iter().chain([started]) {
            assert!(piped.prints(&event), "{event}");
        }
    }
}

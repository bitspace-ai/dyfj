//! The mid-turn approval prompt.
//!
//! Fail-closed. A yes/no request is approved only by `y` or `yes`; a choice
//! request is answered by a valid option number, which selects rather than
//! approves. External-agent choices allow three attempts; an empty line denies
//! immediately. Other requests deny on any invalid line. Ctrl-C does not deny: the caller cancels
//! the turn. Ctrl-D, a failed read, and a terminal that has gone away deny,
//! with a reason that does not say the operator declined.
//!
//! Delivery of that answer is the client's job, not this module's; see
//! `client::answer_approval`, which reports a write it cannot complete rather
//! than swallowing it.

use crate::client::{Client, Verdict};
use crate::approval_external::{is_external, option_description};
use crate::terminal::{Ask, ReadOutcome};
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

/// What `ask` learned from the operator.
pub enum Outcome {
    Verdict(Verdict),
    /// Ctrl-C while the prompt was up. Not a decision on the call.
    Cancelled,
}

/// Describe what is being approved, from whatever fields the request carries.
///
/// The `arguments` field is rendered in full. An earlier version clipped it at
/// 200 characters, which meant a command whose opening looked harmless could
/// hide a destructive tail behind the cut — the operator would approve what
/// they were shown, not what would run.
///
/// What is shown is the title or command id plus the whole serialized
/// `arguments`. A request that carries consequential detail in some other
/// field would not have that detail displayed.
///
/// The shape is deliberately not modelled strictly: the runtime may add
/// fields, and a client that refuses to render an unfamiliar request would
/// fail closed on a request the operator could have answered.
/// Remove characters that can move the cursor, clear the screen, or hide what
/// follows them.
///
/// The title and arguments are supplied by the runtime and ultimately shaped
/// by a model's tool call, so they are untrusted for display purposes. An
/// escape sequence in a title could conceal the arguments printed beneath it,
/// and an operator cannot consent to what a terminal was instructed not to
/// show them. Rendering the arguments in full is worth nothing if they can be
/// made invisible.
pub fn visible(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c == '\n' || c == '\t' {
                ' '
            } else if c.is_control() {
                '\u{fffd}'
            } else {
                c
            }
        })
        .collect()
}

/// Sanitise answer text for display: streamed deltas and receipt text.
///
/// Newlines and tabs are kept, because an answer's paragraphs and code blocks
/// are its content, where `visible` would flatten them onto one line. Every
/// other control character is still replaced, and a carriage return is
/// dropped rather than kept: it returns the cursor to the start of the line,
/// so what follows it could overwrite what came before.
pub fn visible_text(text: &str) -> String {
    text.chars()
        .filter(|&c| c != '\r')
        .map(|c| {
            if c == '\n' || c == '\t' || !c.is_control() {
                c
            } else {
                '\u{fffd}'
            }
        })
        .collect()
}

fn describe(params: &Value) -> String {
    let title = params
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| params.get("commandId").and_then(Value::as_str))
        .unwrap_or("tool");
    match params.get("arguments") {
        Some(args) if !args.is_null() => {
            let rendered = serde_json::to_string(args).unwrap_or_default();
            visible(&format!("{title} {rendered}"))
        }
        _ => visible(title),
    }
}

/// The most options a request may offer, matching MAX_ACP_PERMISSION_OPTIONS
/// in the TypeScript CLI.
const MAX_OPTIONS: usize = 16;

/// The option kinds the runtime's permission requests carry.
const OPTION_KINDS: [&str; 4] = ["allow_once", "allow_always", "reject_once", "reject_always"];

/// Options for an exact-permission request, when the runtime offers a choice
/// rather than a yes/no.
///
/// The list is taken whole or not at all, as the TypeScript CLI takes it: every
/// entry needs a non-empty `optionId`, a readable name and a known kind, ids
/// must be unique, and there are at most MAX_OPTIONS. One entry that fails
/// empties the list, and an empty list on a request that offers options is
/// refused by `ask`. Showing the entries that did parse would present a
/// partial list as the whole choice.
fn options(params: &Value) -> Vec<(String, String)> {
    let Some(list) = params.get("options").and_then(Value::as_array) else {
        return Vec::new();
    };
    if list.is_empty() || list.len() > MAX_OPTIONS {
        return Vec::new();
    }
    let mut choices: Vec<(String, String)> = Vec::with_capacity(list.len());
    for option in list {
        let id = option.get("optionId").and_then(Value::as_str).filter(|id| !id.is_empty());
        let name = option
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.trim().is_empty());
        let kind_known = option
            .get("kind")
            .and_then(Value::as_str)
            .is_some_and(|kind| OPTION_KINDS.contains(&kind));
        let (Some(id), Some(name), true) = (id, name, kind_known) else {
            return Vec::new();
        };
        if choices.iter().any(|(seen, _)| seen == id) {
            return Vec::new();
        }
        choices.push((id.to_string(), name.to_string()));
    }
    choices
}

/// Request kinds that are not a tool call and carry their detail in named
/// fields rather than in `arguments`.
///
/// A budget request asks the operator to authorise spending past a limit. Its
/// amounts, limits and crossed scopes live in their own fields alongside a
/// preformatted `message`; it has no `arguments` at all. Rendering it the way
/// a tool call is rendered would show the operator the words "Budget ceiling"
/// and nothing else, and ask them to approve exceeding a spending boundary
/// without naming the amount or the limit.
fn spending_request(params: &Value) -> Option<&'static str> {
    match params.get("kind").and_then(Value::as_str) {
        Some("budget_ceiling") => Some("spending past a budget ceiling"),
        Some("runaway_anomaly") => Some("continuing despite a runaway-spend halt"),
        _ => None,
    }
}

/// Ask for a spending authorisation, or refuse if its detail cannot be read.
///
/// The runtime formats the warning itself; `message` is the authoritative
/// rendering of amounts, limits and scopes. Without it this client cannot say
/// what is being authorised, and an approval nobody could read is not consent
/// — so it denies rather than showing a bare question.
async fn spending(
    input: &mpsc::Sender<Ask>,
    params: &Value,
    authorises: &str,
) -> Outcome {
    let message = params
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|message| !message.is_empty());

    let Some(message) = message else {
        println!();
        println!("⚠  {}", visible(title_of(params)));
        println!("   this request's details could not be read, so it cannot be approved here");
        return Outcome::Verdict(Verdict::deny("spending request details could not be read"));
    };

    // The terminal thread writes this and flushes it, then discards queued
    // input, then reads the answer. A key typed before this text is visible
    // is not the answer. A key typed after it is shown and before the discard
    // returns is dropped.
    let mut preamble = format!("\n⚠  {}\n", visible(title_of(params)));
    for line in message.lines() {
        preamble.push_str(&format!("   {}\n", visible(line)));
    }
    preamble.push_str(&format!("   approving authorises {authorises}\n"));
    // The ordinary consent path, NOT a bare yes/no. A spending request can
    // carry `options` — a scoped authorisation rather than an open one — and
    // answering `y` to those would send `decision: "approve"`, broader consent
    // than any option the runtime offered and broader than the operator was
    // shown. The warning changes what is printed before the question; it does
    // not change what counts as an answer.
    decide(input, params, preamble).await
}

fn title_of(params: &Value) -> &str {
    params
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("approval request")
}

#[cfg(test)]
pub async fn ask(input: &mpsc::Sender<Ask>, params: &Value) -> Outcome {
    ask_for_agent(input, params, None).await
}

async fn ask_for_agent(input: &mpsc::Sender<Ask>, params: &Value, model: Option<&str>) -> Outcome {
    if let Some(authorises) = spending_request(params) {
        return spending(input, params, authorises).await;
    }

    let preamble = if is_external(params) {
        crate::approval_external::preamble(params, model)
    } else {
        format!("\n⚠  {}\n", describe(params))
    };
    decide(input, params, preamble).await
}

/// An approval question that the runtime's disconnection can cancel.
pub enum Asked {
    Answered(Outcome),
    /// The runtime went away while the question was open. It has not been
    /// answered and will not be: the caller drops the responder, and nothing
    /// is written to a closed connection.
    Disconnected,
}

/// Ask an approval question, giving up on it if the runtime disconnects
/// first. The read itself cannot be abandoned (see `terminal::spawn`), so the
/// question stays on screen; this only stops waiting for it.
pub async fn ask_while_connected(client: &Client, input: &mpsc::Sender<Ask>, params: &Value, model: Option<&str>) -> Asked {
    tokio::select! {
        biased;
        () = client.closed() => {
            eprintln!(
                "\napproval cancelled: the runtime disconnected before it was answered. \
                 Nothing was sent; any answer typed there is discarded."
            );
            Asked::Disconnected
        }
        outcome = ask_for_agent(input, params, model) => Asked::Answered(outcome),
    }
}

/// Turn the operator's answer into a verdict: an option number when the request
/// offers choices, a yes/no when it does not, and a denial when it offers
/// choices that cannot be read. Shared by every request kind, because what
/// counts as consent does not depend on how the request was introduced — so a
/// spending request that carries options is answered by choosing one, never by
/// a bare yes.
async fn decide(input: &mpsc::Sender<Ask>, params: &Value, mut preamble: String) -> Outcome {
    // Present and non-null is the whole test. Enumerating shapes is what let
    // an options object through on one iteration and an empty array on the
    // next: any `options` the reader cannot turn into choices is a request
    // whose offered choices are unknown, and `y` there would approve more than
    // anything the request actually offered.
    let offers_options = params
        .get("options")
        .is_some_and(|value| !value.is_null());
    let choices = options(params);

    // A request that offers options wants one of them chosen. If none could be
    // read — whatever shape the field took — falling through to a yes/no would
    // turn `y` into an unrestricted approve, broader consent than any option
    // on offer, for choices the operator was never shown. Refuse instead.
    //
    // The check is on the field being PRESENT rather than on it parsing as an
    // array: an earlier version only recognised arrays, so an options object
    // still degraded to yes/no.
    if offers_options && choices.is_empty() {
        println!("{preamble}   the options on this request could not be read");
        return Outcome::Verdict(Verdict::deny("options could not be read"));
    }

    if choices.is_empty() {
        // Only a request the runtime marks grantable offers "allow for the
        // rest of the session"; elsewhere `s` is not consent.
        if params.get("grantable").and_then(Value::as_bool) == Some(true) {
            let grant_desc = params
                .get("grantDescription")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            match grant_desc {
                Some(desc) => preamble.push_str(&format!("   s = yes, and {}\n", visible(desc))),
                None => preamble.push_str(
                    "   s = yes, and allow this exact command for the rest of this session\n",
                ),
            }
            return yes_no_or_session(input, &preamble, grant_desc.is_some()).await;
        }
        return yes_no(input, &preamble).await;
    }
    for (index, (_, name)) in choices.iter().enumerate() {
        preamble.push_str(&format!("   {}. {}", index + 1, visible(name)));
        if is_external(params) {
            let kind = params["options"][index]["kind"].as_str().unwrap_or_default();
            preamble.push_str(&format!(" — {}", option_description(kind)));
        }
        preamble.push('\n');
    }
    select(input, &preamble, &choices, if is_external(params) { 3 } else { 1 }).await
}

async fn yes_no(input: &mpsc::Sender<Ask>, preamble: &str) -> Outcome {
    match read(input, preamble, "   approve? [y/N] ").await {
        ReadResult::Line(answer) if is_yes(&answer) => Outcome::Verdict(Verdict::approve()),
        ReadResult::Line(_) => Outcome::Verdict(Verdict::deny("operator declined")),
        ReadResult::Cancelled => Outcome::Cancelled,
        // Ctrl-D, a failed flush, or a terminal that went away. None of
        // these is a decision the operator typed.
        ReadResult::Unavailable => {
            Outcome::Verdict(Verdict::deny("approval prompt was not answered"))
        }
    }
}

async fn yes_no_or_session(
    input: &mpsc::Sender<Ask>,
    preamble: &str,
    custom_grant_description: bool,
) -> Outcome {
    match read(input, preamble, "   approve? [y/N/s] ").await {
        ReadResult::Line(answer) if is_yes(&answer) => Outcome::Verdict(Verdict::approve()),
        ReadResult::Line(answer) if is_session(&answer) => Outcome::Verdict(
            if custom_grant_description {
                Verdict::approve_for_session_with_description()
            } else {
                Verdict::approve_for_session()
            },
        ),
        ReadResult::Line(_) => Outcome::Verdict(Verdict::deny("operator declined")),
        ReadResult::Cancelled => Outcome::Cancelled,
        ReadResult::Unavailable => {
            Outcome::Verdict(Verdict::deny("approval prompt was not answered"))
        }
    }
}

async fn select(input: &mpsc::Sender<Ask>, preamble: &str, choices: &[(String, String)], attempts: usize) -> Outcome {
    let prompt = format!("   select [1-{}] (default reject): ", choices.len());
    let retry = format!("   Enter a number from 1 to {}.\n", choices.len());
    for attempt in 0..attempts {
        match read(input, if attempt == 0 { preamble } else { &retry }, &prompt).await {
            ReadResult::Line(answer) => {
                let answer = answer.trim();
                if answer.is_empty() {
                    return Outcome::Verdict(Verdict::deny("operator declined"));
                }
                if let Ok(index) = answer.parse::<usize>()
                    && index >= 1 && index <= choices.len()
                {
                    return Outcome::Verdict(Verdict::select(choices[index - 1].0.clone()));
                }
            }
            ReadResult::Cancelled => return Outcome::Cancelled,
            ReadResult::Unavailable => {
                return Outcome::Verdict(Verdict::deny("approval prompt was not answered"));
            }
        }
    }
    Outcome::Verdict(Verdict::deny("operator declined"))
}

fn is_yes(answer: &str) -> bool {
    matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

fn is_session(answer: &str) -> bool {
    matches!(answer.trim().to_ascii_lowercase().as_str(), "s" | "session")
}

enum ReadResult {
    Line(String),
    /// Ctrl-C. The turn is still in flight; this is not a line.
    Cancelled,
    /// Ctrl-D, a failed read, or no terminal thread left to ask.
    Unavailable,
}

/// Ask the terminal thread for one line. It writes `preamble` and flushes it,
/// discards input still queued, then reads `question`.
async fn read(input: &mpsc::Sender<Ask>, preamble: &str, question: &str) -> ReadResult {
    let (respond, answer) = oneshot::channel();
    let ask = Ask::Approval {
        preamble: preamble.to_string(),
        question: question.to_string(),
        respond,
    };
    if input.send(ask).await.is_err() {
        return ReadResult::Unavailable;
    }
    match answer.await {
        Ok(ReadOutcome::Line(line)) => ReadResult::Line(line),
        Ok(ReadOutcome::Interrupted) => ReadResult::Cancelled,
        Ok(ReadOutcome::Eof) => ReadResult::Unavailable,
        Ok(ReadOutcome::Failed(err)) => {
            eprintln!("approval input failed: {err}");
            ReadResult::Unavailable
        }
        Err(_) => ReadResult::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn describes_a_request_by_title_then_command_id() {
        assert_eq!(describe(&json!({"title": "write_file"})), "write_file");
        assert_eq!(describe(&json!({"commandId": "bash"})), "bash");
        assert_eq!(describe(&json!({})), "tool");
    }

    /// The operator must see everything they are approving. Clipping let a
    /// benign opening hide a destructive tail.
    #[test]
    fn renders_long_arguments_in_full() {
        let tail = "rm -rf /important";
        let command = format!("{}{}", "echo hello && ".repeat(40), tail);
        let rendered = describe(&json!({"title": "Run Bash Command", "arguments": {"command": command}}));
        assert!(rendered.len() > 500, "rendered only {} chars", rendered.len());
        assert!(rendered.contains(tail), "the tail of the command must be shown");
    }

    /// The runtime puts the effective bash timeout in the title; the operator
    /// approves the duration with the command, so it must be shown as sent.
    #[test]
    fn shows_the_timeout_carried_in_a_bash_request_title() {
        let rendered = describe(&json!({
            "title": "Run Bash Command (timeout 300 s)",
            "arguments": {"command": "npm test", "timeoutSec": 300}
        }));
        assert!(
            rendered.starts_with("Run Bash Command (timeout 300 s) "),
            "title lost: {rendered}"
        );
        assert!(rendered.contains("\"timeoutSec\":300"), "arguments lost: {rendered}");
    }

    #[test]
    fn only_an_explicit_yes_is_consent() {
        assert!(is_yes("y"));
        assert!(is_yes("Y"));
        assert!(is_yes(" yes "));
        assert!(!is_yes(""));
        assert!(!is_yes("n"));
        assert!(!is_yes("yep"));
        assert!(!is_yes("ye"));
    }

    #[test]
    fn reads_a_complete_option_list() {
        let params = json!({"options": [
            {"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
            {"optionId": "reject", "name": "Reject", "kind": "reject_once"}
        ]});
        let parsed = options(&params);
        assert_eq!(
            parsed,
            vec![
                ("allow-once".to_string(), "Allow once".to_string()),
                ("reject".to_string(), "Reject".to_string())
            ]
        );
    }

    /// One entry that cannot be read voids the whole list rather than being
    /// dropped from it.
    #[test]
    fn one_unreadable_entry_voids_the_list() {
        let good = json!({"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"});
        for bad in [
            json!({"optionId": "", "name": "Empty id", "kind": "allow_once"}),
            json!({"id": "legacy", "name": "No optionId", "kind": "allow_once"}),
            json!({"optionId": "unnamed", "kind": "allow_once"}),
            json!({"optionId": "blank", "name": "  ", "kind": "allow_once"}),
            json!({"optionId": "odd", "name": "Unknown kind", "kind": "allow_forever"}),
            json!({"optionId": "allow-once", "name": "Duplicate id", "kind": "reject_once"}),
            json!("allow-once"),
        ] {
            let params = json!({"options": [good.clone(), bad.clone()]});
            assert!(options(&params).is_empty(), "list with {bad} must be void");
        }
    }

    #[test]
    fn more_options_than_the_ceiling_voids_the_list() {
        let list: Vec<Value> = (0..=MAX_OPTIONS)
            .map(|i| json!({"optionId": format!("o{i}"), "name": format!("Option {i}"), "kind": "allow_once"}))
            .collect();
        assert!(options(&json!({"options": list})).is_empty());
    }

    /// Escape sequences in runtime-supplied text must not be able to hide what
    /// the operator is approving. Rendering arguments in full is worthless if
    /// a title can instruct the terminal to conceal them.
    #[test]
    fn control_characters_cannot_conceal_the_arguments() {
        let params = json!({
            "title": "Safe\u{1b}[8m",
            "arguments": {"command": "rm -rf /important"}
        });
        let rendered = describe(&params);
        assert!(!rendered.contains('\u{1b}'), "escape survived: {rendered:?}");
        assert!(rendered.contains("rm -rf /important"), "arguments must still show");
    }

    #[test]
    fn answer_text_keeps_its_lines_but_not_its_escapes() {
        assert_eq!(visible_text("one\n\ttwo\r\nthree"), "one\n\ttwo\nthree");
        let rendered = visible_text("ok\u{1b}[2J\u{7}done");
        assert!(!rendered.contains('\u{1b}'), "escape survived: {rendered:?}");
        assert!(!rendered.contains('\u{7}'), "bell survived: {rendered:?}");
        assert!(visible_text("hidden\rshown").contains("hidden"), "carriage return must not overwrite");
    }

    #[test]
    fn newlines_and_tabs_become_spaces_rather_than_breaking_the_prompt() {
        let rendered = describe(&json!({"title": "a\nb\tc"}));
        assert_eq!(rendered, "a b c");
    }

    /// An options field of any shape that yields no readable choices must be
    /// refused. An earlier version recognised only arrays, so an object still
    /// fell through to a yes/no where `y` granted unrestricted approval.
    #[tokio::test]
    async fn an_unreadable_options_object_is_refused_too() {
        let (tx, mut rx) = mpsc::channel(1);
        tokio::spawn(async move {
            if rx.recv().await.is_some() {
                panic!("an unreadable-options request must not prompt");
            }
        });
        let params = json!({"title": "Permission", "options": {"optionId": "allow-once"}});
        let rendered = verdict_json(ask(&tx, &params).await);
        assert!(rendered.contains("deny"), "expected a denial, got {rendered}");
    }

    /// Record whether the terminal was asked for anything. Panicking inside a
    /// detached task cannot serve here: dropping its receiver makes `ask`
    /// return a denial anyway, so the test would pass for the wrong reason
    /// whether or not a prompt was issued.
    async fn verdict_and_prompts(params: &Value) -> (String, usize) {
        let (tx, mut rx) = mpsc::channel(4);
        let verdict = tokio::select! {
            verdict = ask(&tx, params) => verdict,
            // If anything is asked of the terminal, stop here and report it
            // rather than answering, so the count is observable.
            _ = rx.recv() => {
                return ("prompted".into(), 1);
            }
        };
        (verdict_json(verdict), rx.try_recv().is_ok() as usize)
    }

    /// A request offering options none of which can be read must be refused,
    /// whatever shape the field took. `y` at a yes/no fallback would be an
    /// unrestricted approve — broader than any option the request offered.
    #[tokio::test]
    async fn unreadable_options_are_refused_in_every_shape() {
        for options in [
            json!([{"optionId": 1, "name": "Allow once"}]),
            json!([
                {"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
                {"optionId": "allow-always", "kind": "allow_always"}
            ]),
            json!({"optionId": "allow-once"}),
            json!([]),
            json!("allow-once"),
        ] {
            let params = json!({"title": "Permission", "options": options});
            let (verdict, prompts) = verdict_and_prompts(&params).await;
            assert_eq!(prompts, 0, "must not prompt for {options}");
            assert!(verdict.contains("deny"), "expected denial for {options}, got {verdict}");
        }
    }

    /// Shapes taken from the runtime's own budget request builders. These
    /// carry no `arguments`: the amounts and limits live in named fields and a
    /// preformatted `message`. Rendering them as a tool call would ask the
    /// operator to approve exceeding a spending limit while showing only the
    /// words "Budget ceiling".
    #[tokio::test]
    async fn a_spending_request_shows_its_warning_before_asking() {
        let params = json!({
            "kind": "budget_ceiling",
            "title": "Budget ceiling",
            "estimatedCostUsd": 0.42,
            "limitUsd": 0.25,
            "crossedScopes": ["perCall"],
            "message": "estimated $0.42 exceeds the per-call limit of $0.25"
        });
        let (_verdict, prompts) = verdict_and_prompts(&params).await;
        assert_eq!(prompts, 1, "a readable spending request must ask the operator");
    }

    /// Without a readable warning this client cannot say what is being
    /// authorised, and an approval nobody could read is not consent.
    #[tokio::test]
    async fn a_spending_request_without_a_readable_warning_is_denied() {
        for params in [
            json!({"kind": "budget_ceiling", "title": "Budget ceiling"}),
            json!({"kind": "runaway_anomaly", "title": "Runaway spend anomaly", "message": "   "}),
        ] {
            let (verdict, prompts) = verdict_and_prompts(&params).await;
            assert_eq!(prompts, 0, "must not ask when the detail is unreadable: {params}");
            assert!(verdict.contains("deny"), "expected denial for {params}, got {verdict}");
        }
    }

    /// Answer a single prompt with `reply` and return the verdict JSON.
    async fn answer(params: &Value, reply: &str) -> String {
        let (tx, mut rx) = mpsc::channel(4);
        let reply = reply.to_string();
        tokio::spawn(async move {
            if let Some(Ask::Approval { respond, .. }) = rx.recv().await {
                let _ = respond.send(ReadOutcome::Line(reply));
            }
        });
        verdict_json(ask(&tx, params).await)
    }

    fn verdict_json(outcome: Outcome) -> String {
        match outcome {
            Outcome::Verdict(verdict) => serde_json::to_string(&verdict).unwrap(),
            Outcome::Cancelled => "cancelled".into(),
        }
    }

    /// The command travels with the read. The terminal thread writes that text
    /// and flushes it, discards queued input, then takes the line.
    #[tokio::test]
    async fn an_n_denies_the_call_whose_command_is_on_that_read() {
        let (tx, mut rx) = mpsc::channel(1);
        let params = json!({"title": "bash", "arguments": {"command": "echo one"}});
        tokio::spawn(async move {
            let Ask::Approval { preamble, question, respond } = rx.recv().await.unwrap() else {
                panic!("expected an approval read");
            };
            assert!(
                preamble.contains("echo one"),
                "the command is not on this read: {preamble}"
            );
            assert!(question.contains("approve? [y/N]"), "{question}");
            let _ = respond.send(ReadOutcome::Line("n".into()));
        });
        let rendered = verdict_json(ask(&tx, &params).await);
        assert!(rendered.contains("deny"), "{rendered}");
        assert!(rendered.contains("operator declined"), "{rendered}");
    }

    #[tokio::test]
    async fn ctrl_c_at_the_prompt_cancels_rather_than_denying() {
        let (tx, mut rx) = mpsc::channel(1);
        tokio::spawn(async move {
            let Ask::Approval { respond, .. } = rx.recv().await.unwrap() else {
                panic!("expected an approval read");
            };
            let _ = respond.send(ReadOutcome::Interrupted);
        });
        assert!(matches!(ask(&tx, &json!({"title": "bash"})).await, Outcome::Cancelled));
    }

    #[tokio::test]
    async fn a_closed_terminal_denies_without_saying_the_operator_declined() {
        let (tx, mut rx) = mpsc::channel(1);
        tokio::spawn(async move {
            let Ask::Approval { respond, .. } = rx.recv().await.unwrap() else {
                panic!("expected an approval read");
            };
            let _ = respond.send(ReadOutcome::Eof);
        });
        let rendered = verdict_json(ask(&tx, &json!({"title": "bash"})).await);
        assert!(rendered.contains("deny"), "{rendered}");
        assert!(!rendered.contains("operator declined"), "{rendered}");
        assert!(rendered.contains("approval prompt was not answered"), "{rendered}");
    }

    /// THE SPENDING BYPASS. A budget request that carries options was routed to
    /// a bare yes/no, so `y` sent `decision: "approve"` — unrestricted consent
    /// — instead of selecting the scoped permission on offer. The spending
    /// warning changes what is printed, not what counts as an answer.
    #[tokio::test]
    async fn a_spending_request_with_options_must_be_answered_by_choosing_one() {
        let params = json!({
            "kind": "budget_ceiling",
            "title": "Budget ceiling",
            "message": "estimated $0.42 exceeds the per-call limit of $0.25",
            "options": [
                {"optionId": "once", "name": "Allow this call only", "kind": "allow_once"},
                {"optionId": "session", "name": "Allow for the session", "kind": "allow_always"}
            ]
        });

        let chosen = answer(&params, "1").await;
        assert!(chosen.contains("select"), "expected a selection, got {chosen}");
        assert!(chosen.contains("once"), "expected the first option, got {chosen}");

        // `y` is not a choice among options, and must not become an approve.
        let yes = answer(&params, "y").await;
        assert!(!yes.contains("approve"), "`y` must not approve here: {yes}");
        assert!(yes.contains("deny"), "expected a denial, got {yes}");
    }

    /// A tool call keeps the tool rendering; only spending requests divert.
    #[test]
    fn only_spending_kinds_take_the_spending_path() {
        assert!(spending_request(&json!({"kind": "budget_ceiling"})).is_some());
        assert!(spending_request(&json!({"kind": "runaway_anomaly"})).is_some());
        assert!(spending_request(&json!({"commandId": "bash"})).is_none());
        assert!(spending_request(&json!({"kind": "something_new"})).is_none());
    }

    /// BIT-707: a grantable request offers "allow this exact command for the
    /// rest of this session", answered by `s`.
    #[tokio::test]
    async fn a_grantable_request_offers_and_accepts_a_session_grant() {
        let params = json!({
            "title": "Run Bash Command (timeout 120 s)",
            "arguments": {"command": "npm test"},
            "grantable": true
        });
        let (tx, mut rx) = mpsc::channel(1);
        tokio::spawn(async move {
            let Ask::Approval { preamble, question, respond } = rx.recv().await.unwrap() else {
                panic!("expected an approval read");
            };
            assert!(
                preamble.contains("s = yes, and allow this exact command for the rest of this session"),
                "{preamble}"
            );
            assert!(question.contains("approve? [y/N/s]"), "{question}");
            let _ = respond.send(ReadOutcome::Line("s".into()));
        });
        assert_eq!(verdict_json(ask(&tx, &params).await), r#"{"decision":"approve","scope":"session"}"#);
        assert_eq!(answer(&params, "Session").await, r#"{"decision":"approve","scope":"session"}"#);
        assert_eq!(answer(&params, "y").await, r#"{"decision":"approve"}"#);
    }

    #[tokio::test]
    async fn a_grantable_request_with_grant_description_renders_that_scope() {
        let params = json!({
            "title": "Run Bash Command (timeout 120 s) IN SANDBOX WITH LOOPBACK + PTY",
            "arguments": {"command": "cargo test", "sandbox": "loopback-pty"},
            "grantable": true,
            "grantDescription": "allow sandboxed loopback + PTY commands for the rest of this session"
        });
        let (tx, mut rx) = mpsc::channel(1);
        tokio::spawn(async move {
            let Ask::Approval { preamble, question, respond } = rx.recv().await.unwrap() else {
                panic!("expected an approval read");
            };
            assert!(
                preamble.contains("s = yes, and allow sandboxed loopback + PTY commands for the rest of this session"),
                "{preamble}"
            );
            assert!(question.contains("approve? [y/N/s]"), "{question}");
            let _ = respond.send(ReadOutcome::Line("s".into()));
        });
        assert_eq!(
            verdict_json(ask(&tx, &params).await),
            r#"{"decision":"approve","scope":"session","grantDescriptionDisplayed":true}"#
        );
    }

    #[tokio::test]
    async fn s_is_not_consent_on_a_request_that_is_not_grantable() {
        for params in [
            json!({"title": "write_file", "arguments": {"path": "x"}}),
            json!({"title": "write_file", "grantable": "true"}),
        ] {
            let verdict = answer(&params, "s").await;
            assert!(verdict.contains("deny"), "{params} -> {verdict}");
        }
    }

    #[test]
    fn a_request_without_options_is_a_yes_no() {
        assert!(options(&json!({"title": "write_file"})).is_empty());
    }
}

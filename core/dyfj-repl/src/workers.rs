//! Coordinator-side worker progress view and inline parked-approval resolution.
//!
//! `/workers` calls the runtime-socket `workers/list` method (not registered
//! as an agent tool) for the active coordinator session and renders each
//! dispatched child's current state and bounded recent activity.
//! `/workers <label>` selects a worker belonging to this session, fetches its
//! parked approvals via `approvals/pending`, prompts the operator in this same
//! REPL using the standard fail-closed approval prompt, and submits
//! `approvals/answer` strictly bound to that worker's `sessionId` and
//! `approvalId`.

use crate::activity::is_child_label;
use crate::approval::{self, Asked, Outcome, visible};
use crate::client::Client;
use crate::commands::{Command, Prompter};
use crate::session::Session;
use crate::terminal::Ask;
use serde_json::{Value, json};
use tokio::sync::mpsc;

const MAX_DISPLAY_ACTIVITY_LINES: usize = 3;
const MAX_DISPLAY_ACTIVITY_CHARS: usize = 160;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorkerSummary {
    pub label: String,
    pub session_id: String,
    pub state: String,
    pub pending_approvals: u64,
    pub route: String,
    pub model: String,
    pub workspace: String,
    pub recent_activity: Vec<String>,
}

pub(crate) fn is_settled_state(state: &str) -> bool {
    matches!(state, "idle" | "failed" | "cancelled")
}

pub(crate) fn is_active_state(state: &str) -> bool {
    matches!(state, "running" | "awaiting_approval")
}

/// Parsed `/workers` subcommand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkersAction {
    /// `/workers [<label>]`
    Inspect(Option<String>),
    /// `/workers collect [<label>]`
    Collect(Option<String>),
    /// `/workers watch`
    Watch,
}

/// Parse `/workers [<label> | collect [<label>] | watch]`.
pub fn parse(args: &[&str]) -> Command {
    match args {
        [] => Command::Workers(WorkersAction::Inspect(None)),
        ["collect"] => Command::Workers(WorkersAction::Collect(None)),
        ["collect", label] if is_child_label(label) => {
            Command::Workers(WorkersAction::Collect(Some((*label).to_string())))
        }
        ["watch"] => Command::Workers(WorkersAction::Watch),
        [label] if is_child_label(label) => {
            Command::Workers(WorkersAction::Inspect(Some((*label).to_string())))
        }
        _ => Command::Usage("usage: /workers [<label> | collect [<label>] | watch]".into()),
    }
}

/// Build a bounded, structured coordinator handoff prompt for settled worker(s).
/// Uses validated labels and fixed terminal state words only — never raw child
/// output, error strings, or workspace paths.
pub(crate) fn format_collect_prompt(settled: &[(String, String)]) -> Option<String> {
    let mut entries = Vec::new();
    for (label, state) in settled {
        if is_child_label(label) && is_settled_state(state) {
            entries.push(format!("{label} ({state})"));
        }
    }
    if entries.is_empty() {
        return None;
    }
    Some(format!(
        "Dispatched worker(s) settled: {}. Call dispatch/read for these worker(s) to inspect their results and continue.",
        entries.join(", ")
    ))
}

fn bound_activity_line(line: &str) -> String {
    let clean = visible(line);
    let mut chars = clean.chars();
    let bounded: String = chars.by_ref().take(MAX_DISPLAY_ACTIVITY_CHARS).collect();
    if chars.next().is_some() {
        format!("{bounded}…")
    } else {
        bounded
    }
}

pub(crate) fn parse_workers_reply(reply: &Value) -> Vec<WorkerSummary> {
    let Some(items) = reply.get("workers").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut workers = Vec::with_capacity(items.len());
    for item in items {
        let Some(label) = item.get("label").and_then(Value::as_str) else {
            continue;
        };
        let Some(session_id) = item.get("sessionId").and_then(Value::as_str) else {
            continue;
        };
        let state = item
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        let pending_approvals = item
            .get("pendingApprovals")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let route = item
            .get("route")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let model = item
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let workspace = item
            .get("workspace")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let recent_activity = item
            .get("recentActivity")
            .and_then(Value::as_array)
            .map(|lines| {
                let raw: Vec<&str> = lines.iter().filter_map(Value::as_str).collect();
                let start = raw.len().saturating_sub(MAX_DISPLAY_ACTIVITY_LINES);
                raw[start..].iter().map(|line| bound_activity_line(line)).collect()
            })
            .unwrap_or_default();
        workers.push(WorkerSummary {
            label: label.to_string(),
            session_id: session_id.to_string(),
            state,
            pending_approvals,
            route,
            model,
            workspace,
            recent_activity,
        });
    }
    workers
}

fn state_badge(worker: &WorkerSummary) -> String {
    if worker.state == "awaiting_approval" {
        if worker.pending_approvals > 0 {
            format!("awaiting_approval ({} pending)", worker.pending_approvals)
        } else {
            "awaiting_approval".to_string()
        }
    } else if worker.state == "running" {
        "running".to_string()
    } else if matches!(worker.state.as_str(), "idle" | "failed" | "cancelled") {
        format!("settled: {}", worker.state)
    } else {
        visible(&worker.state)
    }
}

fn format_worker_line(worker: &WorkerSummary) -> String {
    let label = visible(&worker.label);
    let badge = state_badge(worker);
    let session_id = visible(&worker.session_id);
    let model_route = match (worker.model.is_empty(), worker.route.is_empty()) {
        (false, false) => format!("{} ({})", visible(&worker.model), visible(&worker.route)),
        (false, true) => visible(&worker.model),
        (true, false) => visible(&worker.route),
        (true, true) => "unknown".to_string(),
    };
    format!("  {label}  [{badge}]  {model_route}  session={session_id}")
}

pub(crate) fn format_worker_list(workers: &[WorkerSummary]) -> Vec<String> {
    if workers.is_empty() {
        return vec!["no workers dispatched in this session".to_string()];
    }
    let count = workers.len();
    let plural = if count == 1 { "" } else { "s" };
    let mut lines = vec![format!("workers in this session ({count} worker{plural}):")];
    let mut any_waiting = false;
    let mut any_active = false;
    let mut any_settled = false;
    for worker in workers {
        if worker.state == "awaiting_approval" {
            any_waiting = true;
        }
        if is_active_state(&worker.state) {
            any_active = true;
        }
        if is_settled_state(&worker.state) {
            any_settled = true;
        }
        lines.push(format_worker_line(worker));
        if worker.recent_activity.is_empty() {
            lines.push("    · (no recent activity yet)".to_string());
        } else {
            for activity in &worker.recent_activity {
                lines.push(format!("    · {}", bound_activity_line(activity)));
            }
        }
    }
    if any_waiting {
        lines.push("run /workers <label> to review and answer a waiting approval".to_string());
    }
    if any_settled {
        lines.push("run /workers collect [<label>] to hand settled worker(s) to the coordinator".to_string());
    }
    if any_active {
        lines.push("run /workers watch to wait for approvals and worker completions".to_string());
    }
    lines
}

pub(crate) fn format_worker_header(worker: &WorkerSummary) -> Vec<String> {
    let mut lines = vec![format_worker_line(worker)];
    if !worker.workspace.is_empty() {
        lines.push(format!("    workspace: {}", visible(&worker.workspace)));
    }
    for activity in &worker.recent_activity {
        lines.push(format!("    · {}", bound_activity_line(activity)));
    }
    lines
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FetchWorkersError {
    NoSession,
    Interrupted,
    Failed(String),
}

pub(crate) async fn fetch_workers(
    client: &Client,
    interrupts: &mut mpsc::Receiver<()>,
    session: &Session,
) -> Result<Vec<WorkerSummary>, FetchWorkersError> {
    let Some(session_id) = session.id.as_deref() else {
        return Err(FetchWorkersError::NoSession);
    };
    let listed = tokio::select! {
        res = client.request("workers/list", json!({"sessionId": session_id})) => res,
        _ = interrupts.recv() => return Err(FetchWorkersError::Interrupted),
    };
    match listed {
        Ok(reply) => Ok(parse_workers_reply(&reply)),
        Err(err) => Err(FetchWorkersError::Failed(visible(&err.to_string()))),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApprovalResolveOutcome {
    Done,
    Cancelled,
    Interrupted,
    Disconnected,
}

/// Fetch and interactively answer any parked approvals for `worker` in this REPL.
/// Returns whether all prompts finished, the operator cancelled/interrupted, or
/// the runtime disconnected.
pub(crate) async fn resolve_worker_approvals(
    client: &Client,
    input: &mpsc::Sender<Ask>,
    interrupts: &mut mpsc::Receiver<()>,
    worker: &WorkerSummary,
    quiet_when_empty: bool,
) -> ApprovalResolveOutcome {
    let pending_reply = tokio::select! {
        res = client.request("approvals/pending", json!({"sessionId": &worker.session_id})) => res,
        _ = interrupts.recv() => {
            eprintln!("\ncommand interrupted");
            return ApprovalResolveOutcome::Interrupted;
        }
    };
    let pending_value = match pending_reply {
        Ok(value) => value,
        Err(err) => {
            if client.is_closed() {
                return ApprovalResolveOutcome::Disconnected;
            }
            eprintln!(
                "could not check approvals for worker \"{}\": {}",
                visible(&worker.label),
                visible(&err.to_string())
            );
            return ApprovalResolveOutcome::Done;
        }
    };
    let approvals = pending_value
        .get("approvals")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if approvals.is_empty() {
        if !quiet_when_empty {
            eprintln!(
                "worker \"{}\" has no pending approvals (state: {})",
                visible(&worker.label),
                visible(&worker.state)
            );
        }
        return ApprovalResolveOutcome::Done;
    }
    let count = approvals.len();
    let plural = if count == 1 { "" } else { "s" };
    eprintln!(
        "\nworker \"{}\" (session {}) is waiting for {count} approval{plural}:",
        visible(&worker.label),
        visible(&worker.session_id)
    );
    let model = (!worker.model.is_empty()).then_some(worker.model.as_str());
    for parked in approvals {
        let Some(approval_id) = parked.get("approvalId").and_then(Value::as_str) else {
            eprintln!(
                "an approval waiting for worker \"{}\" has no id; it was not asked",
                visible(&worker.label)
            );
            continue;
        };
        let request = parked.get("request").cloned().unwrap_or(Value::Null);
        let verdict = match approval::ask_while_connected(client, input, &request, model).await {
            Asked::Disconnected => {
                eprintln!("runtime disconnected; approval remains parked");
                return ApprovalResolveOutcome::Disconnected;
            }
            Asked::Answered(Outcome::Cancelled) => {
                eprintln!(
                    "left waiting for worker \"{}\"; run /workers {} to answer later",
                    visible(&worker.label),
                    visible(&worker.label)
                );
                return ApprovalResolveOutcome::Cancelled;
            }
            Asked::Answered(Outcome::Verdict(verdict)) => verdict,
        };
        let response = serde_json::to_value(&verdict).unwrap_or(Value::Null);
        match client
            .request(
                "approvals/answer",
                json!({
                    "sessionId": &worker.session_id,
                    "approvalId": approval_id,
                    "response": response,
                }),
            )
            .await
        {
            Ok(_) => eprintln!(
                "   answered for worker \"{}\"; its turn continues in the runtime",
                visible(&worker.label)
            ),
            Err(err) => {
                if client.is_closed() {
                    return ApprovalResolveOutcome::Disconnected;
                }
                eprintln!(
                    "   not answered for worker \"{}\": {}",
                    visible(&worker.label),
                    visible(&err.to_string())
                );
            }
        }
    }
    ApprovalResolveOutcome::Done
}

/// Run `/workers [<label>]` against the active coordinator session.
/// Always drains any queued SIGINTs on exit so an interrupt pressed during
/// `/workers` never leaks into the next command or turn.
pub async fn run(
    client: &Client,
    mut prompter: Prompter<'_>,
    session: &Session,
    target: Option<&str>,
) {
    run_inner(client, &mut prompter, session, target).await;
    while prompter.interrupts.try_recv().is_ok() {}
}

async fn run_inner(
    client: &Client,
    prompter: &mut Prompter<'_>,
    session: &Session,
    target: Option<&str>,
) {
    let workers = match fetch_workers(client, prompter.interrupts, session).await {
        Ok(workers) => workers,
        Err(FetchWorkersError::NoSession) => {
            eprintln!("no active session yet");
            return;
        }
        Err(FetchWorkersError::Interrupted) => {
            eprintln!("\ncommand interrupted");
            return;
        }
        Err(FetchWorkersError::Failed(msg)) => {
            eprintln!("could not list workers: {msg}");
            return;
        }
    };
    let Some(label) = target else {
        for line in format_worker_list(&workers) {
            eprintln!("{line}");
        }
        return;
    };
    let Some(worker) = workers.iter().find(|w| w.label == label) else {
        eprintln!(
            "no worker \"{}\" in this session; run /workers to list them",
            visible(label)
        );
        return;
    };
    for line in format_worker_header(worker) {
        eprintln!("{line}");
    }
    let _ = resolve_worker_approvals(client, prompter.input, prompter.interrupts, worker, false).await;
}

/// Prepare a coordinator handoff prompt for `/workers collect [<label>]`.
/// Returns `Some((prompt, labels))` when at least one matching settled worker
/// exists, or `None` after reporting why nothing was sent. When `target` is
/// `None`, settled workers already recorded in `session.collected_workers` are
/// skipped; passing `<label>` explicitly collects that worker again.
/// Discards any SIGINT already queued on exit.
pub(crate) async fn prepare_collect(
    client: &Client,
    interrupts: &mut mpsc::Receiver<()>,
    session: &mut Session,
    target: Option<&str>,
) -> Option<(String, Vec<String>)> {
    let result = prepare_collect_inner(client, interrupts, session, target).await;
    while interrupts.try_recv().is_ok() {}
    result
}

async fn prepare_collect_inner(
    client: &Client,
    interrupts: &mut mpsc::Receiver<()>,
    session: &mut Session,
    target: Option<&str>,
) -> Option<(String, Vec<String>)> {
    let workers = match fetch_workers(client, interrupts, session).await {
        Ok(workers) => workers,
        Err(FetchWorkersError::NoSession) => {
            eprintln!("no active session yet");
            return None;
        }
        Err(FetchWorkersError::Interrupted) => {
            eprintln!("\ncommand interrupted");
            return None;
        }
        Err(FetchWorkersError::Failed(msg)) => {
            eprintln!("could not list workers: {msg}");
            return None;
        }
    };
    for worker in &workers {
        if is_active_state(&worker.state) {
            session.collected_workers.remove(&worker.label);
        }
    }
    if let Some(label) = target {
        let Some(worker) = workers.iter().find(|w| w.label == label) else {
            eprintln!(
                "no worker \"{}\" in this session; run /workers to list them",
                visible(label)
            );
            return None;
        };
        if !is_settled_state(&worker.state) {
            eprintln!(
                "worker \"{}\" is not settled yet (state: {})",
                visible(&worker.label),
                visible(&worker.state)
            );
            return None;
        }
        let pair = vec![(worker.label.clone(), worker.state.clone())];
        let prompt = format_collect_prompt(&pair)?;
        eprintln!(
            "collecting settled worker \"{}\" ({})…",
            visible(&worker.label),
            visible(&worker.state)
        );
        return Some((prompt, vec![worker.label.clone()]));
    }
    if workers.is_empty() {
        eprintln!("no workers dispatched in this session");
        return None;
    }
    let all_settled: Vec<(String, String)> = workers
        .iter()
        .filter(|w| is_child_label(&w.label) && is_settled_state(&w.state))
        .map(|w| (w.label.clone(), w.state.clone()))
        .collect();
    if all_settled.is_empty() {
        let active = workers.iter().filter(|w| is_active_state(&w.state)).count();
        eprintln!(
            "no settled workers to collect ({active} still active; run /workers watch to wait)"
        );
        return None;
    }
    let settled: Vec<(String, String)> = all_settled
        .into_iter()
        .filter(|(label, _)| !session.collected_workers.contains(label))
        .collect();
    if settled.is_empty() {
        eprintln!(
            "all settled workers have already been collected (run /workers collect <label> to collect one again)"
        );
        return None;
    }
    let summary: Vec<String> = settled
        .iter()
        .map(|(label, state)| format!("{label} ({state})"))
        .collect();
    let labels: Vec<String> = settled.iter().map(|(label, _)| label.clone()).collect();
    let count = settled.len();
    let plural = if count == 1 { "" } else { "s" };
    eprintln!("collecting {count} settled worker{plural}: {}…", summary.join(", "));
    let prompt = format_collect_prompt(&settled)?;
    Some((prompt, labels))
}

#[cfg(test)]
#[path = "workers_tests.rs"]
mod tests;

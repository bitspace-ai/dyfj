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
use serde_json::{Value, json};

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

/// Parse `/workers [<label>]`.
pub fn parse(args: &[&str]) -> Command {
    match args {
        [] => Command::Workers(None),
        [label] if is_child_label(label) => Command::Workers(Some((*label).to_string())),
        _ => Command::Usage("usage: /workers [<label>]".into()),
    }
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
    for worker in workers {
        if worker.state == "awaiting_approval" {
            any_waiting = true;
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
    let Some(session_id) = session.id.as_deref() else {
        eprintln!("no active session yet");
        return;
    };
    let listed = tokio::select! {
        res = client.request("workers/list", json!({"sessionId": session_id})) => res,
        _ = prompter.interrupts.recv() => {
            eprintln!("\ncommand interrupted");
            return;
        }
    };
    let reply = match listed {
        Ok(reply) => reply,
        Err(err) => {
            eprintln!("could not list workers: {}", visible(&err.to_string()));
            return;
        }
    };
    let workers = parse_workers_reply(&reply);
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
    let pending_reply = tokio::select! {
        res = client.request("approvals/pending", json!({"sessionId": &worker.session_id})) => res,
        _ = prompter.interrupts.recv() => {
            eprintln!("\ncommand interrupted");
            return;
        }
    };
    let pending_value = match pending_reply {
        Ok(value) => value,
        Err(err) => {
            eprintln!(
                "could not check approvals for worker \"{}\": {}",
                visible(&worker.label),
                visible(&err.to_string())
            );
            return;
        }
    };
    let approvals = pending_value
        .get("approvals")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if approvals.is_empty() {
        eprintln!(
            "worker \"{}\" has no pending approvals (state: {})",
            visible(&worker.label),
            visible(&worker.state)
        );
        return;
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
        let verdict = match approval::ask_while_connected(client, prompter.input, &request, model).await {
            Asked::Disconnected => {
                eprintln!("runtime disconnected; approval remains parked");
                break;
            }
            Asked::Answered(Outcome::Cancelled) => {
                eprintln!(
                    "left waiting for worker \"{}\"; run /workers {} to answer later",
                    visible(&worker.label),
                    visible(&worker.label)
                );
                break;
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
            Err(err) => eprintln!(
                "   not answered for worker \"{}\": {}",
                visible(&worker.label),
                visible(&err.to_string())
            ),
        }
    }
}

#[cfg(test)]
#[path = "workers_tests.rs"]
mod tests;

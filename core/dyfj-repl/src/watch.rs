//! Opt-in `/workers watch` loop for reactive worker coordination (BIT-1046).
//!
//! Runs outside rustyline's prompt read so the REPL can safely:
//! - answer incoming child `childApprovalParked` prompts inline, and
//! - auto-wake the coordinator with a bounded synthetic handoff turn when
//!   watched workers settle (`childSettled`), capped at `MAX_AUTO_WAKES` total
//!   wakes per invocation.
//!
//! Ctrl-C exits watch during idle waits, `workers/list` and `approvals/pending`
//! fetches, and approval prompts, and cancels an active wake turn.

use crate::TurnEnd;
use crate::activity::{
    child_approval_parked, child_settled, parse_child_approval_parked, parse_child_settled,
};
use crate::client::{Client, Incoming, StreamFrame, Verdict};
use crate::dev_control::ExitWatch;
use crate::parked;
use crate::session::Session;
use crate::style;
use crate::terminal::Ask;
use crate::workers::{
    self, ApprovalResolveOutcome, FetchWorkersError, WorkerSummary, fetch_workers, is_active_state,
    is_settled_state, resolve_worker_approvals,
};
use std::collections::HashSet;
use tokio::sync::mpsc;

/// Maximum total automatic coordinator wake turns per `/workers watch`
/// invocation. Caps unattended loops if workers repeatedly fail or respawn.
pub const MAX_AUTO_WAKES: usize = 5;

/// Record any `childSettled` event arriving during an active turn on `session`,
/// clearing its collected marker and buffering `(label, state, tagged_with_turn)`
/// for `/workers watch` and `/workers collect`.
pub(crate) fn note_turn_frame(frame: &StreamFrame, tagged_with_turn: bool, session: &mut Session) {
    let StreamFrame::Event { event } = frame else {
        return;
    };
    let Some(session_id) = session.id.as_deref() else {
        return;
    };
    if event.get("sessionId").and_then(serde_json::Value::as_str) != Some(session_id) {
        return;
    }
    if let Some((label, _, state)) = parse_child_settled(event) {
        session.collected_workers.remove(&label);
        if let Some(existing) = session
            .mid_turn_settled
            .iter_mut()
            .find(|(l, _, _)| l == &label)
        {
            existing.1 = state;
            existing.2 = existing.2 || tagged_with_turn;
        } else {
            session.mid_turn_settled.push((label, state, tagged_with_turn));
        }
    }
}

fn clear_active_collected(workers: &[WorkerSummary], session: &mut Session) {
    for worker in workers {
        if is_active_state(&worker.state) {
            session.collected_workers.remove(&worker.label);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WatchEnd {
    Done,
    Disconnected,
    Exit,
}

fn push_settled(pending: &mut Vec<(String, String)>, label: String, state: String) {
    if let Some(existing) = pending.iter_mut().find(|(l, _)| l == &label) {
        existing.1 = state;
    } else {
        pending.push((label, state));
    }
}

fn push_unique_label(labels: &mut Vec<String>, label: String) {
    if !labels.iter().any(|existing| existing == &label) {
        labels.push(label);
    }
}

fn count_active(workers: &[WorkerSummary]) -> (usize, usize) {
    let running = workers.iter().filter(|w| w.state == "running").count();
    let waiting = workers
        .iter()
        .filter(|w| w.state == "awaiting_approval")
        .count();
    (running, waiting)
}

fn active_labels(workers: &[WorkerSummary]) -> HashSet<String> {
    workers
        .iter()
        .filter(|w| is_active_state(&w.state))
        .map(|w| w.label.clone())
        .collect()
}

fn record_watch_message(
    message: Incoming,
    session_id: &str,
    collected_workers: &mut HashSet<String>,
    pending_approvals: &mut Vec<String>,
    pending_settled: &mut Vec<(String, String)>,
) {
    match message {
        Incoming::Approval { respond, .. } => {
            let _ = respond.send(Verdict::deny("turn is no longer active"));
        }
        Incoming::Stream {
            frame: StreamFrame::Event { event },
            turn_id: None,
        } => {
            if event.get("sessionId").and_then(serde_json::Value::as_str) != Some(session_id) {
                return;
            }
            if let Some((label, _)) = parse_child_approval_parked(&event) {
                if let Some(line) = child_approval_parked(&event) {
                    eprintln!("\n{line}");
                }
                push_unique_label(pending_approvals, label);
            } else if let Some((label, _, state)) = parse_child_settled(&event) {
                if let Some(line) = child_settled(&event) {
                    eprintln!("\n{line}");
                }
                collected_workers.remove(&label);
                push_settled(pending_settled, label, state);
            }
        }
        Incoming::Stream { .. } => {}
    }
}

async fn resolve_listed_approvals(
    client: &Client,
    input: &mpsc::Sender<Ask>,
    interrupts: &mut mpsc::Receiver<()>,
    workers: &[WorkerSummary],
    filter_labels: Option<&[String]>,
) -> (bool, ApprovalResolveOutcome) {
    let mut handled_any = false;
    for worker in workers {
        let matches = match filter_labels {
            Some(labels) => labels.iter().any(|l| l == &worker.label),
            None => worker.state == "awaiting_approval",
        };
        if !matches {
            continue;
        }
        handled_any = true;
        let outcome = resolve_worker_approvals(client, input, interrupts, worker, true).await;
        if outcome != ApprovalResolveOutcome::Done {
            return (handled_any, outcome);
        }
    }
    (handled_any, ApprovalResolveOutcome::Done)
}

/// Dispatch a `/workers` action that may run coordinator turns (`collect`, `watch`)
/// or inspect/answer workers (`inspect`), returning whether the REPL should exit.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn handle_workers_action(
    action: workers::WorkersAction,
    line: &str,
    client: &Client,
    input: &mpsc::Sender<Ask>,
    incoming: &mut mpsc::Receiver<Incoming>,
    interrupts: &mut mpsc::Receiver<()>,
    exit: &mut ExitWatch,
    session: &mut Session,
) -> WatchEnd {
    match action {
        workers::WorkersAction::Inspect(target) => {
            let prompter = crate::commands::Prompter { input, incoming, interrupts };
            workers::run(client, prompter, session, target.as_deref()).await;
            session.last_command = Some(line.trim().to_string());
            WatchEnd::Done
        }
        workers::WorkersAction::Collect(target) => {
            if let Some((prompt, labels)) =
                workers::prepare_collect(client, interrupts, session, target.as_deref()).await
            {
                if parked::clear_to_send_for_agent(
                    client,
                    input,
                    session.id.as_deref(),
                    session.model.as_deref(),
                )
                .await
                {
                    if style::color_enabled() {
                        println!();
                    }
                    session.mid_turn_settled.clear();
                    let end =
                        crate::run_turn(client, input, incoming, interrupts, &prompt, session)
                            .await;
                    session.last_command = None;
                    if matches!(end, TurnEnd::Settled) {
                        let handed_off: HashSet<String> = labels.iter().cloned().collect();
                        for label in labels {
                            session.collected_workers.insert(label);
                        }
                        for (label, _, tagged) in std::mem::take(&mut session.mid_turn_settled) {
                            if tagged || !handed_off.contains(&label) {
                                session.collected_workers.remove(&label);
                            }
                        }
                    }
                    return match end {
                        TurnEnd::Disconnected => WatchEnd::Disconnected,
                        TurnEnd::Settled | TurnEnd::Failed | TurnEnd::Cancelled => WatchEnd::Done,
                    };
                }
                if client.is_closed() {
                    return WatchEnd::Disconnected;
                }
                session.last_command = Some(line.trim().to_string());
            } else {
                session.last_command = Some(line.trim().to_string());
            }
            WatchEnd::Done
        }
        workers::WorkersAction::Watch => {
            let end = run(client, input, incoming, interrupts, exit, session).await;
            session.last_command = None;
            end
        }
    }
}

/// Run `/workers watch` against the active coordinator session.
/// Discards any SIGINT already queued when watch exits.
pub(crate) async fn run(
    client: &Client,
    input: &mpsc::Sender<Ask>,
    incoming: &mut mpsc::Receiver<Incoming>,
    interrupts: &mut mpsc::Receiver<()>,
    exit: &mut ExitWatch,
    session: &mut Session,
) -> WatchEnd {
    let end = run_inner(client, input, incoming, interrupts, exit, session).await;
    while interrupts.try_recv().is_ok() {}
    end
}

async fn run_inner(
    client: &Client,
    input: &mpsc::Sender<Ask>,
    incoming: &mut mpsc::Receiver<Incoming>,
    interrupts: &mut mpsc::Receiver<()>,
    exit: &mut ExitWatch,
    session: &mut Session,
) -> WatchEnd {
    let Some(session_id) = session.id.clone() else {
        eprintln!("no active session yet");
        return WatchEnd::Done;
    };

    let mut listed = match fetch_workers(client, interrupts, session).await {
        Ok(workers) => workers,
        Err(FetchWorkersError::NoSession) => {
            eprintln!("no active session yet");
            return WatchEnd::Done;
        }
        Err(FetchWorkersError::Interrupted) => {
            eprintln!("\nwatch stopped");
            return WatchEnd::Done;
        }
        Err(FetchWorkersError::Failed(msg)) => {
            if client.is_closed() {
                return WatchEnd::Disconnected;
            }
            eprintln!("could not list workers: {msg}");
            return WatchEnd::Done;
        }
    };

    if listed.is_empty() {
        eprintln!("no workers dispatched in this session");
        return WatchEnd::Done;
    }
    clear_active_collected(&listed, session);

    // Answer any already-parked approvals immediately before entering wait.
    let (answered_initial, initial_outcome) =
        resolve_listed_approvals(client, input, interrupts, &listed, None).await;
    match initial_outcome {
        ApprovalResolveOutcome::Done => {}
        ApprovalResolveOutcome::Disconnected => return WatchEnd::Disconnected,
        ApprovalResolveOutcome::Cancelled | ApprovalResolveOutcome::Interrupted => {
            eprintln!("watch stopped");
            return WatchEnd::Done;
        }
    }
    if answered_initial {
        match fetch_workers(client, interrupts, session).await {
            Ok(refreshed) => listed = refreshed,
            Err(FetchWorkersError::Interrupted) => {
                eprintln!("\nwatch stopped");
                return WatchEnd::Done;
            }
            Err(FetchWorkersError::NoSession) => return WatchEnd::Done,
            Err(FetchWorkersError::Failed(msg)) => {
                if client.is_closed() {
                    return WatchEnd::Disconnected;
                }
                eprintln!("could not list workers: {msg}");
                return WatchEnd::Done;
            }
        }
    }

    let mut active = active_labels(&listed);
    if active.is_empty() {
        let settled = listed.iter().filter(|w| is_settled_state(&w.state)).count();
        eprintln!(
            "no active workers to watch ({settled} settled; run /workers collect to hand them off)"
        );
        return WatchEnd::Done;
    }

    let mut pending_approvals: Vec<String> = Vec::new();
    let mut pending_settled: Vec<(String, String)> = Vec::new();
    let mut auto_wakes: usize = 0;
    let mut announced_wait = false;

    loop {
        if !pending_approvals.is_empty() {
            let targets = std::mem::take(&mut pending_approvals);
            let refreshed = match fetch_workers(client, interrupts, session).await {
                Ok(workers) => workers,
                Err(FetchWorkersError::Interrupted) => {
                    eprintln!("\nwatch stopped");
                    return WatchEnd::Done;
                }
                Err(FetchWorkersError::NoSession) => return WatchEnd::Done,
                Err(FetchWorkersError::Failed(msg)) => {
                    if client.is_closed() {
                        return WatchEnd::Disconnected;
                    }
                    eprintln!("could not list workers: {msg}");
                    return WatchEnd::Done;
                }
            };
            let (_, outcome) =
                resolve_listed_approvals(client, input, interrupts, &refreshed, Some(&targets))
                    .await;
            match outcome {
                ApprovalResolveOutcome::Done => {}
                ApprovalResolveOutcome::Disconnected => return WatchEnd::Disconnected,
                ApprovalResolveOutcome::Cancelled | ApprovalResolveOutcome::Interrupted => {
                    eprintln!("watch stopped");
                    return WatchEnd::Done;
                }
            }
            listed = match fetch_workers(client, interrupts, session).await {
                Ok(workers) => workers,
                Err(FetchWorkersError::Interrupted) => {
                    eprintln!("\nwatch stopped");
                    return WatchEnd::Done;
                }
                Err(FetchWorkersError::NoSession) => return WatchEnd::Done,
                Err(FetchWorkersError::Failed(msg)) => {
                    if client.is_closed() {
                        return WatchEnd::Disconnected;
                    }
                    eprintln!("could not list workers: {msg}");
                    return WatchEnd::Done;
                }
            };
            for worker in &listed {
                if active.contains(&worker.label) && is_settled_state(&worker.state) {
                    push_settled(&mut pending_settled, worker.label.clone(), worker.state.clone());
                }
            }
            active = active_labels(&listed);
            announced_wait = false;
            continue;
        }

        if pending_settled.is_empty() {
            if active.is_empty() {
                eprintln!("all watched workers settled");
                return WatchEnd::Done;
            }
            if !announced_wait {
                let (running, waiting) = count_active(&listed);
                eprintln!(
                    "watching workers ({running} running, {waiting} waiting) - Ctrl-C to return to prompt"
                );
                announced_wait = true;
            }
            tokio::select! {
                biased;
                () = client.closed() => return WatchEnd::Disconnected,
                () = exit.requested() => return WatchEnd::Exit,
                Some(()) = interrupts.recv() => {
                    eprintln!("\nwatch stopped");
                    return WatchEnd::Done;
                }
                message = incoming.recv() => match message {
                    Some(msg) => {
                        record_watch_message(
                            msg,
                            &session_id,
                            &mut session.collected_workers,
                            &mut pending_approvals,
                            &mut pending_settled,
                        );
                        // Drain any immediately queued events so frames already
                        // buffered together batch into one coordinator wake turn.
                        while let Ok(queued) = incoming.try_recv() {
                            record_watch_message(
                                queued,
                                &session_id,
                                &mut session.collected_workers,
                                &mut pending_approvals,
                                &mut pending_settled,
                            );
                        }
                    }
                    None => return WatchEnd::Disconnected,
                }
            }
            continue;
        }

        // Drain any already-queued idle frames before starting a wake turn so a
        // stale untagged `childSettled` frame for a worker already in
        // `pending_settled` is folded here instead of leaking into `run_turn`.
        while let Ok(queued) = incoming.try_recv() {
            record_watch_message(
                queued,
                &session_id,
                &mut session.collected_workers,
                &mut pending_approvals,
                &mut pending_settled,
            );
        }
        if !pending_approvals.is_empty() {
            continue;
        }

        if auto_wakes >= MAX_AUTO_WAKES {
            eprintln!(
                "watch stopped: reached automatic wake cap ({MAX_AUTO_WAKES}); run /workers collect to continue"
            );
            return WatchEnd::Done;
        }

        if interrupts.try_recv().is_ok() {
            eprintln!("\nwatch stopped");
            return WatchEnd::Done;
        }

        if !parked::clear_to_send_for_agent(
            client,
            input,
            Some(&session_id),
            session.model.as_deref(),
        )
        .await
        {
            if client.is_closed() {
                return WatchEnd::Disconnected;
            }
            eprintln!("watch stopped: coordinator session approval was left waiting");
            return WatchEnd::Done;
        }

        if interrupts.try_recv().is_ok() {
            eprintln!("\nwatch stopped");
            return WatchEnd::Done;
        }

        let batch = std::mem::take(&mut pending_settled);
        let Some(prompt) = workers::format_collect_prompt(&batch) else {
            continue;
        };
        let handed_off: HashSet<String> = batch.iter().map(|(label, _)| label.clone()).collect();
        auto_wakes += 1;

        let summary: Vec<String> = batch
            .iter()
            .map(|(label, state)| format!("{label} ({state})"))
            .collect();
        eprintln!(
            "waking coordinator ({auto_wakes}/{MAX_AUTO_WAKES}) for settled worker(s): {}…",
            summary.join(", ")
        );
        if style::color_enabled() {
            println!();
        }

        let pre_turn_active = active.clone();
        match crate::run_turn(client, input, incoming, interrupts, &prompt, session).await {
            TurnEnd::Disconnected => return WatchEnd::Disconnected,
            TurnEnd::Failed => {
                eprintln!("watch stopped: coordinator wake turn failed");
                return WatchEnd::Done;
            }
            TurnEnd::Cancelled => {
                eprintln!("watch stopped");
                return WatchEnd::Done;
            }
            TurnEnd::Settled => {
                for label in &handed_off {
                    session.collected_workers.insert(label.clone());
                }
            }
        }

        // Preserve `childSettled` notices emitted during the wake turn:
        // turn-tagged notices always re-queue (catching re-dispatched or newly
        // started children), while untagged idle notices that raced with
        // `attachTurn` only re-queue for labels not already in `handed_off`.
        for (label, state, tagged) in std::mem::take(&mut session.mid_turn_settled) {
            if tagged || !handed_off.contains(&label) {
                session.collected_workers.remove(&label);
                push_settled(&mut pending_settled, label, state);
            }
        }

        listed = match fetch_workers(client, interrupts, session).await {
            Ok(workers) => workers,
            Err(FetchWorkersError::Interrupted) => {
                eprintln!("\nwatch stopped");
                return WatchEnd::Done;
            }
            Err(FetchWorkersError::NoSession) => return WatchEnd::Done,
            Err(FetchWorkersError::Failed(msg)) => {
                if client.is_closed() {
                    return WatchEnd::Disconnected;
                }
                eprintln!("could not list workers: {msg}");
                return WatchEnd::Done;
            }
        };

        clear_active_collected(&listed, session);
        for worker in &listed {
            if worker.state == "awaiting_approval" {
                push_unique_label(&mut pending_approvals, worker.label.clone());
            } else if pre_turn_active.contains(&worker.label)
                && !handed_off.contains(&worker.label)
                && is_settled_state(&worker.state)
            {
                push_settled(&mut pending_settled, worker.label.clone(), worker.state.clone());
            }
        }
        active = active_labels(&listed);
        announced_wait = false;

        if pending_approvals.is_empty() && pending_settled.is_empty() && active.is_empty() {
            eprintln!("all watched workers settled");
            return WatchEnd::Done;
        }
    }
}

#[cfg(test)]
#[path = "watch_tests.rs"]
mod tests;

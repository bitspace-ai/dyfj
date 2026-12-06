use super::*;
use crate::dev_control::ExitWatch;
use crate::fake_runtime::{FakeRuntime, socket_path};
use crate::terminal::{Ask, ReadOutcome};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::sync::mpsc;

const COORD_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K80";
const OTHER_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K89";
const ALPHA_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K81";
const BETA_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K82";

fn worker_row(label: &str, session_id: &str, state: &str, pending: u64) -> Value {
    json!({
        "label": label,
        "sessionId": session_id,
        "state": state,
        "pendingApprovals": pending,
        "route": "native",
        "model": "local/qwen",
        "workspace": "",
        "recentActivity": []
    })
}

fn workers_reply(rows: Vec<Value>) -> Value {
    json!({
        "sessionId": COORD_SESSION,
        "workers": rows
    })
}

fn parked_write_file(id: &str) -> Value {
    json!({
        "approvalId": id,
        "parkedAt": "2026-12-05T00:00:00.000Z",
        "request": {
            "commandId": "write_file",
            "callId": "call-alpha-1",
            "title": "Write File",
            "arguments": {"path": "a.txt", "content": "hello"}
        }
    })
}

fn turn_ok_reply(text: &str) -> Value {
    json!({
        "sessionId": COORD_SESSION,
        "text": text,
        "model": "local/qwen",
        "stopReason": "end_turn",
        "usage": {
            "inputTokens": 10,
            "outputTokens": 5,
            "costUsd": 0.0
        },
        "durationMs": 12
    })
}

fn strict_terminal(
    lines: Vec<ReadOutcome>,
) -> (mpsc::Sender<Ask>, tokio::task::JoinHandle<Vec<String>>) {
    let (tx, mut rx) = mpsc::channel::<Ask>(4);
    let shown = tokio::spawn(async move {
        let mut queue: VecDeque<ReadOutcome> = lines.into();
        let mut shown = Vec::new();
        while let Some(ask) = rx.recv().await {
            match ask {
                Ask::Approval {
                    preamble, respond, ..
                } => {
                    shown.push(preamble);
                    let outcome = queue
                        .pop_front()
                        .expect("unexpected approval prompt was shown");
                    let _ = respond.send(outcome);
                }
                Ask::Prompt { .. } => panic!("expected an approval question"),
            }
        }
        assert!(
            queue.is_empty(),
            "scripted approval answers were not all consumed: {queue:?}"
        );
        shown
    });
    (tx, shown)
}

#[tokio::test]
async fn watch_returns_immediately_when_no_active_workers_exist() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await
    });

    let listed = conn.expect_request("workers/list").await;
    conn.answer(
        &listed,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "idle", 0)]),
    )
    .await;

    let end = task.await.unwrap();
    assert_eq!(end, WatchEnd::Done);
    assert!(conn.frame_within(Duration::from_millis(120)).await.is_none());
    assert!(shown.await.unwrap().is_empty());
}

#[tokio::test]
async fn watch_prompts_parked_approval_batches_settlements_and_wakes_coordinator() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![ReadOutcome::Line("y".into())]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await
    });

    // Initial list: alpha and beta are running.
    let listed1 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed1,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "running", 0),
            worker_row("beta", BETA_SESSION, "running", 0),
        ]),
    )
    .await;

    // Ignore an unrelated session's childSettled notice.
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": OTHER_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "idle"
            }
        }
    }))
    .await;

    // Alpha parks on an approval -> watch answers it inline.
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childApprovalParked",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha"
            }
        }
    }))
    .await;

    let listed_parked = conn.expect_request("workers/list").await;
    conn.answer(
        &listed_parked,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "awaiting_approval", 1),
            worker_row("beta", BETA_SESSION, "running", 0),
        ]),
    )
    .await;

    let pending = conn.expect_request("approvals/pending").await;
    assert_eq!(pending["params"]["sessionId"], ALPHA_SESSION);
    conn.answer(&pending, json!({"approvals": [parked_write_file("apr-1")]}))
        .await;

    let answered = conn.expect_request("approvals/answer").await;
    assert_eq!(answered["params"]["sessionId"], ALPHA_SESSION);
    assert_eq!(answered["params"]["approvalId"], "apr-1");
    assert_eq!(answered["params"]["response"]["decision"], "approve");
    conn.answer(&answered, json!({"answered": true})).await;

    // Refresh after answering approval: send both childSettled frames before
    // answering `workers/list` so both frames are likely buffered in `incoming`
    // before watch enters `incoming.recv()`, exercising batching.
    let listed_resumed = conn.expect_request("workers/list").await;
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "idle"
            }
        }
    }))
    .await;
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": BETA_SESSION,
                "label": "beta",
                "state": "failed"
            }
        }
    }))
    .await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    conn.answer(
        &listed_resumed,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "running", 0),
            worker_row("beta", BETA_SESSION, "running", 0),
        ]),
    )
    .await;

    // Coordinator parked-approval preflight before wake turn.
    let coord_pending = conn.expect_request("approvals/pending").await;
    assert_eq!(coord_pending["params"]["sessionId"], COORD_SESSION);
    conn.answer(&coord_pending, json!({"approvals": []})).await;

    let wake_turn = conn.expect_request("turn").await;
    let prompt = wake_turn["params"]["prompt"].as_str().unwrap();
    assert!(prompt.contains("alpha (idle)"), "prompt={prompt}");
    assert!(prompt.contains("beta (failed)"), "prompt={prompt}");
    assert!(prompt.contains("dispatch/read"), "prompt={prompt}");
    conn.answer(&wake_turn, turn_ok_reply("collected both")).await;

    let listed_done = conn.expect_request("workers/list").await;
    conn.answer(
        &listed_done,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "idle", 0),
            worker_row("beta", BETA_SESSION, "failed", 0),
        ]),
    )
    .await;

    let end = task.await.unwrap();
    assert_eq!(end, WatchEnd::Done);
    assert_eq!(shown.await.unwrap().len(), 1);
}

#[tokio::test]
async fn watch_catches_sibling_that_settled_during_wake_turn() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await
    });

    let listed1 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed1,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "running", 0),
            worker_row("beta", BETA_SESSION, "running", 0),
        ]),
    )
    .await;

    // Alpha settles first.
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "idle"
            }
        }
    }))
    .await;

    let p1 = conn.expect_request("approvals/pending").await;
    conn.answer(&p1, json!({"approvals": []})).await;
    let t1 = conn.expect_request("turn").await;
    assert!(t1["params"]["prompt"].as_str().unwrap().contains("alpha (idle)"));
    conn.answer(&t1, turn_ok_reply("read alpha")).await;

    // While turn 1 ran, beta also settled -> post-turn workers/list detects it!
    let listed2 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed2,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "idle", 0),
            worker_row("beta", BETA_SESSION, "idle", 0),
        ]),
    )
    .await;

    let p2 = conn.expect_request("approvals/pending").await;
    conn.answer(&p2, json!({"approvals": []})).await;
    let t2 = conn.expect_request("turn").await;
    let prompt2 = t2["params"]["prompt"].as_str().unwrap();
    assert!(prompt2.contains("beta (idle)"), "prompt2={prompt2}");
    assert!(!prompt2.contains("alpha"), "alpha was already handed off: {prompt2}");
    conn.answer(&t2, turn_ok_reply("read beta")).await;

    let listed3 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed3,
        workers_reply(vec![
            worker_row("alpha", ALPHA_SESSION, "idle", 0),
            worker_row("beta", BETA_SESSION, "idle", 0),
        ]),
    )
    .await;

    assert_eq!(task.await.unwrap(), WatchEnd::Done);
    assert!(shown.await.unwrap().is_empty());
}

#[tokio::test]
async fn watch_enforces_max_auto_wake_cap_and_denies_stray_approvals() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await
    });

    let listed0 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed0,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "running", 0)]),
    )
    .await;

    // Stray approval while idle in watch must be denied fail-closed.
    conn.send(json!({
        "jsonrpc": "2.0",
        "id": "stray-1",
        "method": "approval",
        "params": {"commandId": "bash", "title": "Run Bash"}
    }))
    .await;
    let denied = conn.next_frame().await.expect("stray approval denied");
    assert_eq!(denied["id"], "stray-1");
    assert_eq!(denied["result"]["decision"], "deny");

    // Trigger MAX_AUTO_WAKES consecutive wakes (alpha restarts each turn).
    for _ in 0..MAX_AUTO_WAKES {
        conn.send(json!({
            "jsonrpc": "2.0",
            "method": "stream",
            "params": {
                "t": "event",
                "event": {
                    "type": "childSettled",
                    "sessionId": COORD_SESSION,
                    "childSessionId": ALPHA_SESSION,
                    "label": "alpha",
                    "state": "failed"
                }
            }
        }))
        .await;
        let pending = conn.expect_request("approvals/pending").await;
        conn.answer(&pending, json!({"approvals": []})).await;
        let turn = conn.expect_request("turn").await;
        conn.answer(&turn, turn_ok_reply("restarted alpha")).await;
        let listed = conn.expect_request("workers/list").await;
        conn.answer(
            &listed,
            workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "running", 0)]),
        )
        .await;
    }

    // One more settlement exceeds MAX_AUTO_WAKES -> watch stops without another turn!
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "failed"
            }
        }
    }))
    .await;

    assert_eq!(task.await.unwrap(), WatchEnd::Done);
    assert!(conn.frame_within(Duration::from_millis(120)).await.is_none());
    assert!(shown.await.unwrap().is_empty());
}

#[tokio::test]
async fn watch_stops_cleanly_on_ctrl_c_and_drains_duplicate_interrupts() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let end = run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await;
        (end, interrupts.try_recv().is_err())
    });

    let listed = conn.expect_request("workers/list").await;
    conn.answer(
        &listed,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "running", 0)]),
    )
    .await;

    int_tx.send(()).await.unwrap();
    int_tx.send(()).await.unwrap();

    let (end, drained) = task.await.unwrap();
    assert_eq!(end, WatchEnd::Done);
    assert!(drained, "queued Ctrl-C must be drained on watch exit");
    assert!(shown.await.unwrap().is_empty());
}

#[tokio::test]
async fn watch_catches_redispatched_worker_that_settles_again_during_wake_turn() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await
    });

    let listed1 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed1,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "running", 0)]),
    )
    .await;

    // Alpha fails -> wakes coordinator (turn 1).
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "failed"
            }
        }
    }))
    .await;

    let p1 = conn.expect_request("approvals/pending").await;
    conn.answer(&p1, json!({"approvals": []})).await;
    let t1 = conn.expect_request("turn").await;
    let t1_turn_id = t1["params"]["turnId"].as_str().unwrap().to_string();
    assert!(t1["params"]["prompt"].as_str().unwrap().contains("alpha (failed)"));

    // During turn 1, coordinator re-dispatches alpha and alpha fails AGAIN
    // before turn 1 settles -> tagged stream event carries childSettled.
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "turnId": t1_turn_id,
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "failed"
            }
        }
    }))
    .await;
    conn.answer(&t1, turn_ok_reply("retried alpha")).await;

    // Post-turn workers/list still shows alpha failed, yet watch MUST wake a
    // second time because childSettled arrived during turn 1.
    let listed2 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed2,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "failed", 0)]),
    )
    .await;

    let p2 = conn.expect_request("approvals/pending").await;
    conn.answer(&p2, json!({"approvals": []})).await;
    let t2 = conn.expect_request("turn").await;
    assert!(t2["params"]["prompt"].as_str().unwrap().contains("alpha (failed)"));
    conn.answer(&t2, turn_ok_reply("read second failure")).await;

    let listed3 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed3,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "failed", 0)]),
    )
    .await;

    assert_eq!(task.await.unwrap(), WatchEnd::Done);
    assert!(shown.await.unwrap().is_empty());
}

#[tokio::test]
async fn watch_ignores_stale_untagged_frame_for_handed_off_worker_and_stops_on_failed_wake() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut exit = ExitWatch::none();
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let end = run(&client, &input, &mut incoming, &mut interrupts, &mut exit, &mut session).await;
        (end, session.collected_workers)
    });

    let listed1 = conn.expect_request("workers/list").await;
    conn.answer(
        &listed1,
        workers_reply(vec![worker_row("alpha", ALPHA_SESSION, "running", 0)]),
    )
    .await;

    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "idle"
            }
        }
    }))
    .await;

    let p1 = conn.expect_request("approvals/pending").await;
    conn.answer(&p1, json!({"approvals": []})).await;
    let t1 = conn.expect_request("turn").await;
    // Simulate a late untagged (idle-path) duplicate childSettled arriving
    // during turn 1, followed by a turn RPC error.
    conn.send(json!({
        "jsonrpc": "2.0",
        "method": "stream",
        "params": {
            "t": "event",
            "event": {
                "type": "childSettled",
                "sessionId": COORD_SESSION,
                "childSessionId": ALPHA_SESSION,
                "label": "alpha",
                "state": "idle"
            }
        }
    }))
    .await;
    conn.send(json!({
        "jsonrpc": "2.0",
        "id": t1["id"],
        "error": {"code": -32000, "message": "budget exceeded"}
    }))
    .await;

    let (end, collected) = task.await.unwrap();
    assert_eq!(end, WatchEnd::Done);
    assert!(
        !collected.contains("alpha"),
        "failed wake turn must not mark alpha as collected"
    );
    assert!(conn.frame_within(Duration::from_millis(120)).await.is_none());
    assert!(shown.await.unwrap().is_empty());
}

use super::*;
use crate::commands::parse as parse_command;
use crate::fake_runtime::{FakeRuntime, socket_path};
use crate::terminal::{Ask, ReadOutcome};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::sync::mpsc;

const COORD_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K80";
const ALPHA_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K81";
const BETA_SESSION: &str = "01J9ZQ4W8X6V5T3R2P1N0M9K82";

fn sample_workers_reply() -> Value {
    json!({
        "sessionId": COORD_SESSION,
        "workers": [
            {
                "label": "alpha",
                "sessionId": ALPHA_SESSION,
                "state": "awaiting_approval",
                "pendingApprovals": 1,
                "route": "native",
                "model": "local/qwen",
                "workspace": "/tmp/ws-alpha",
                "recentActivity": ["✓ read_file a.txt"]
            },
            {
                "label": "beta",
                "sessionId": BETA_SESSION,
                "state": "running",
                "pendingApprovals": 0,
                "route": "native",
                "model": "local/qwen",
                "workspace": "/tmp/ws-beta",
                "recentActivity": ["✓ read_file README.md"]
            }
        ]
    })
}

fn parked_write_file(id: &str) -> Value {
    json!({
        "approvalId": id,
        "parkedAt": "2026-12-04T00:00:00.000Z",
        "request": {
            "commandId": "write_file",
            "callId": "call-alpha-1",
            "title": "Write File",
            "arguments": {"path": "a.txt", "content": "hello"}
        }
    })
}

/// Keeps receiving until the sender drops and fails the test if more approval
/// prompts arrive than scripted.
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

#[test]
fn parse_accepts_list_and_valid_label_and_rejects_invalid_args() {
    assert_eq!(parse_command("/workers"), Some(Command::Workers(WorkersAction::Inspect(None))));
    assert_eq!(
        parse_command("/workers alpha-1"),
        Some(Command::Workers(WorkersAction::Inspect(Some("alpha-1".into()))))
    );
    assert!(matches!(
        parse_command("/workers ../bad"),
        Some(Command::Usage(_))
    ));
    assert!(matches!(
        parse_command("/workers UPPER"),
        Some(Command::Usage(_))
    ));
    assert!(matches!(
        parse_command("/workers alpha extra"),
        Some(Command::Usage(_))
    ));
}

#[test]
fn format_worker_list_distinguishes_states_respects_server_state_and_sanitizes() {
    let workers = vec![
        WorkerSummary {
            label: "alpha".into(),
            session_id: ALPHA_SESSION.into(),
            state: "awaiting_approval".into(),
            pending_approvals: 1,
            route: "native".into(),
            model: "local/qwen".into(),
            workspace: "/tmp/a".into(),
            recent_activity: vec!["✓ read_file \x1b[31mhidden\x1b[0m\r\nnext".into()],
        },
        WorkerSummary {
            label: "beta".into(),
            session_id: BETA_SESSION.into(),
            state: "running".into(),
            pending_approvals: 0,
            route: "native".into(),
            model: "local/qwen".into(),
            workspace: "/tmp/b".into(),
            recent_activity: vec![],
        },
        WorkerSummary {
            label: "gamma".into(),
            session_id: "01J9ZQ4W8X6V5T3R2P1N0M9K83".into(),
            state: "failed".into(),
            // Even if a stale count arrived on a failed row, do not turn it into awaiting_approval.
            pending_approvals: 1,
            route: "native".into(),
            model: "local/qwen".into(),
            workspace: "/tmp/c".into(),
            recent_activity: vec!["error (timeout)".into()],
        },
        WorkerSummary {
            label: "delta".into(),
            session_id: "01J9ZQ4W8X6V5T3R2P1N0M9K84".into(),
            state: "awaiting_approval".into(),
            // Zero count does not fabricate "1 pending".
            pending_approvals: 0,
            route: "native".into(),
            model: "local/qwen".into(),
            workspace: "/tmp/d".into(),
            recent_activity: vec![],
        },
    ];
    let rendered = format_worker_list(&workers).join("\n");
    assert!(rendered.contains("awaiting_approval (1 pending)"), "{rendered}");
    assert!(rendered.contains("[running]"), "{rendered}");
    assert!(rendered.contains("[settled: failed]"), "{rendered}");
    assert!(rendered.contains("delta  [awaiting_approval]"), "{rendered}");
    assert!(
        rendered.contains("run /workers <label> to review and answer a waiting approval"),
        "{rendered}"
    );
    assert!(!rendered.contains('\x1b'), "escape sequence leaked: {rendered:?}");
    assert!(!rendered.contains('\r'), "CR leaked: {rendered:?}");
}

#[test]
fn parse_workers_reply_caps_recent_activity_lines_and_length() {
    let long_line = "x".repeat(200);
    let reply = json!({
        "workers": [{
            "label": "alpha",
            "sessionId": ALPHA_SESSION,
            "state": "running",
            "pendingApprovals": 0,
            "route": "native",
            "model": "local/qwen",
            "recentActivity": ["one", "two", "three", "four", long_line]
        }]
    });
    let workers = parse_workers_reply(&reply);
    assert_eq!(workers.len(), 1);
    assert_eq!(workers[0].recent_activity.len(), 3);
    assert_eq!(workers[0].recent_activity[0], "three");
    assert_eq!(workers[0].recent_activity[1], "four");
    assert!(workers[0].recent_activity[2].ends_with('…'));
    assert_eq!(workers[0].recent_activity[2].chars().count(), 161);
}

#[tokio::test]
async fn workers_list_queries_coordinator_session_and_never_prompts() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, None).await;
    });

    let req = conn.expect_request("workers/list").await;
    assert_eq!(req["params"], json!({"sessionId": COORD_SESSION}));
    conn.answer(&req, sample_workers_reply()).await;

    task.await.unwrap();
    assert!(shown.await.unwrap().is_empty());
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn selecting_parked_worker_shows_prompt_and_answers_only_that_worker() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![ReadOutcome::Line("y".into())]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, Some("alpha")).await;
    });

    let listed = conn.expect_request("workers/list").await;
    assert_eq!(listed["params"], json!({"sessionId": COORD_SESSION}));
    conn.answer(&listed, sample_workers_reply()).await;

    let pending = conn.expect_request("approvals/pending").await;
    assert_eq!(pending["params"], json!({"sessionId": ALPHA_SESSION}));
    conn.answer(&pending, json!({"approvals": [parked_write_file("apr-1")]})).await;

    let answer = conn.expect_request("approvals/answer").await;
    assert_eq!(
        answer["params"],
        json!({
            "sessionId": ALPHA_SESSION,
            "approvalId": "apr-1",
            "response": {"decision": "approve"}
        })
    );
    conn.answer(&answer, json!({"answered": true})).await;

    task.await.unwrap();
    let shown = shown.await.unwrap();
    assert_eq!(shown.len(), 1);
    assert!(shown[0].contains("a.txt"), "{shown:?}");
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn ctrl_c_during_worker_approval_leaves_both_parked_and_prompts_only_once() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    // Strict terminal has exactly 1 scripted response; asking apr-2 would panic.
    let (input, shown) = strict_terminal(vec![ReadOutcome::Interrupted]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, Some("alpha")).await;
    });

    let listed = conn.expect_request("workers/list").await;
    conn.answer(&listed, sample_workers_reply()).await;
    let pending = conn.expect_request("approvals/pending").await;
    conn.answer(
        &pending,
        json!({"approvals": [parked_write_file("apr-1"), parked_write_file("apr-2")]}),
    )
    .await;

    task.await.unwrap();
    assert_eq!(shown.await.unwrap().len(), 1);
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn unknown_worker_label_stops_after_workers_list_without_prompting() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, Some("nope")).await;
    });

    let listed = conn.expect_request("workers/list").await;
    conn.answer(&listed, sample_workers_reply()).await;
    task.await.unwrap();
    assert!(shown.await.unwrap().is_empty());
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn worker_with_no_pending_approvals_never_prompts() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, Some("beta")).await;
    });

    let listed = conn.expect_request("workers/list").await;
    conn.answer(&listed, sample_workers_reply()).await;
    let pending = conn.expect_request("approvals/pending").await;
    assert_eq!(pending["params"], json!({"sessionId": BETA_SESSION}));
    conn.answer(&pending, json!({"approvals": []})).await;

    task.await.unwrap();
    assert!(shown.await.unwrap().is_empty());
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn older_runtime_without_workers_list_sends_no_followup_and_never_prompts() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, None).await;
    });

    let listed = conn.expect_request("workers/list").await;
    conn.send(json!({
        "jsonrpc": "2.0",
        "id": listed["id"],
        "error": {"code": -32601, "message": "Method not found: workers/list"}
    }))
    .await;
    task.await.unwrap();
    assert!(shown.await.unwrap().is_empty());
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn rejected_approval_answer_does_not_retry_or_touch_other_workers() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![ReadOutcome::Line("y".into())]);
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, Some("alpha")).await;
    });

    let listed = conn.expect_request("workers/list").await;
    conn.answer(&listed, sample_workers_reply()).await;
    let pending = conn.expect_request("approvals/pending").await;
    conn.answer(&pending, json!({"approvals": [parked_write_file("apr-stale")]}))
        .await;
    let answer = conn.expect_request("approvals/answer").await;
    assert_eq!(answer["params"]["sessionId"], ALPHA_SESSION);
    assert_eq!(answer["params"]["approvalId"], "apr-stale");
    conn.send(json!({
        "jsonrpc": "2.0",
        "id": answer["id"],
        "error": {"code": -32602, "message": "approval already answered"}
    }))
    .await;

    task.await.unwrap();
    assert_eq!(shown.await.unwrap().len(), 1);
    assert!(conn.frame_within(Duration::from_millis(150)).await.is_none());
}

#[tokio::test]
async fn interrupted_workers_list_drains_duplicate_ctrl_c_on_early_return() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (input, shown) = strict_terminal(vec![]);
    let (int_tx, mut interrupts) = mpsc::channel(4);
    int_tx.send(()).await.unwrap();
    int_tx.send(()).await.unwrap();
    let session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let task = tokio::spawn(async move {
        let prompter = Prompter {
            input: &input,
            incoming: &mut incoming,
            interrupts: &mut interrupts,
        };
        run(&client, prompter, &session, None).await;
        interrupts.try_recv().is_err()
    });

    // Server intentionally never answers before Ctrl-C fires.
    let _ = conn.frame_within(Duration::from_millis(100)).await;
    let drained = task.await.unwrap();
    assert!(drained, "queued Ctrl-C must be drained even on early return");
    assert!(shown.await.unwrap().is_empty());
}

#[test]
fn parses_workers_collect_and_watch_subcommands() {
    assert_eq!(
        parse_command("/workers collect"),
        Some(Command::Workers(WorkersAction::Collect(None)))
    );
    assert_eq!(
        parse_command("/workers collect alpha"),
        Some(Command::Workers(WorkersAction::Collect(Some("alpha".into()))))
    );
    assert_eq!(
        parse_command("/workers watch"),
        Some(Command::Workers(WorkersAction::Watch))
    );
    assert!(matches!(
        parse_command("/workers collect ../bad"),
        Some(Command::Usage(_))
    ));
    assert!(matches!(
        parse_command("/workers watch alpha"),
        Some(Command::Usage(_))
    ));
    assert!(matches!(
        parse_command("/workers collect alpha extra"),
        Some(Command::Usage(_))
    ));
}

#[test]
fn format_collect_prompt_validates_labels_and_states_only() {
    let prompt = format_collect_prompt(&[
        ("alpha".into(), "idle".into()),
        ("Bad Label!".into(), "idle".into()),
        ("beta".into(), "running".into()),
        ("gamma".into(), "failed".into()),
    ])
    .expect("valid entries produce a prompt");
    assert_eq!(
        prompt,
        "Dispatched worker(s) settled: alpha (idle), gamma (failed). Call dispatch/read for these worker(s) to inspect their results and continue."
    );
    assert_eq!(
        format_collect_prompt(&[("alpha".into(), "running".into())]),
        None
    );
}

#[tokio::test]
async fn prepare_collect_builds_prompt_for_settled_workers_and_refuses_active_ones() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, _incoming) = Client::connect(&path).await.unwrap();
    let mut conn = runtime.accept().await;
    let (_int_tx, mut interrupts) = mpsc::channel(4);
    let mut session = Session {
        id: Some(COORD_SESSION.into()),
        ..Session::default()
    };

    let mixed_reply = json!({
        "sessionId": COORD_SESSION,
        "workers": [
            {
                "label": "alpha",
                "sessionId": ALPHA_SESSION,
                "state": "idle",
                "pendingApprovals": 0,
                "route": "native",
                "model": "local/qwen",
                "workspace": "",
                "recentActivity": []
            },
            {
                "label": "beta",
                "sessionId": BETA_SESSION,
                "state": "running",
                "pendingApprovals": 0,
                "route": "native",
                "model": "local/qwen",
                "workspace": "",
                "recentActivity": []
            }
        ]
    });

    // Collect all settled -> only alpha.
    let (collected1, ()) = tokio::join!(
        prepare_collect(&client, &mut interrupts, &mut session, None),
        async {
            let req1 = conn.expect_request("workers/list").await;
            conn.answer(&req1, mixed_reply.clone()).await;
        }
    );
    let (prompt1, labels1) = collected1.expect("alpha is settled");
    assert!(prompt1.contains("alpha (idle)"), "prompt1={prompt1}");
    assert!(!prompt1.contains("beta"), "running worker must not be collected: {prompt1}");
    assert_eq!(labels1, vec!["alpha".to_string()]);

    // Marking alpha collected prevents bare `/workers collect` from re-sending it,
    // while explicit `/workers collect alpha` still forces re-collection.
    session.collected_workers.insert("alpha".into());
    let (collected_again, ()) = tokio::join!(
        prepare_collect(&client, &mut interrupts, &mut session, None),
        async {
            let req = conn.expect_request("workers/list").await;
            conn.answer(&req, mixed_reply.clone()).await;
        }
    );
    assert_eq!(collected_again, None);

    let (explicit, ()) = tokio::join!(
        prepare_collect(&client, &mut interrupts, &mut session, Some("alpha")),
        async {
            let req = conn.expect_request("workers/list").await;
            conn.answer(&req, mixed_reply.clone()).await;
        }
    );
    assert!(explicit.is_some(), "explicit /workers collect <label> must still work");

    // Collect specific running worker -> None.
    let (prompt2, ()) = tokio::join!(
        prepare_collect(&client, &mut interrupts, &mut session, Some("beta")),
        async {
            let req2 = conn.expect_request("workers/list").await;
            conn.answer(&req2, mixed_reply).await;
        }
    );
    assert_eq!(prompt2, None);
}

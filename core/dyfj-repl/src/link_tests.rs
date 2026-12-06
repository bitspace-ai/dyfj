use super::*;
use crate::dev_control::DevControl;
use crate::fake_runtime::{FakeRuntime, PATIENCE, socket_path};
use crate::{TurnEnd, run_turn};
use serde_json::json;
use std::io::Write as _;
use tokio::time::timeout;

/// The REPL loop's side of what a test stands in for: its channel to the
/// terminal thread, the open prompt read, orphaned reads, and SIGINT.
struct Repl {
    input: mpsc::Sender<Ask>,
    pending: Option<oneshot::Receiver<ReadOutcome>>,
    orphans: mpsc::Receiver<ReadOutcome>,
    interrupts: mpsc::Receiver<()>,
    exit: ExitWatch,
}

/// The test's side: it receives the asks and answers them, as the
/// terminal thread would, and raises orphans and SIGINT.
struct Terminal {
    asks: mpsc::Receiver<Ask>,
    orphans_tx: mpsc::Sender<ReadOutcome>,
    interrupts_tx: mpsc::Sender<()>,
}

fn harness() -> (Repl, Terminal) {
    let (input, asks) = mpsc::channel(8);
    let (orphans_tx, orphans) = mpsc::channel(8);
    let (interrupts_tx, interrupts) = mpsc::channel(1);
    (
        Repl { input, pending: None, orphans, interrupts, exit: ExitWatch::none() },
        Terminal { asks, orphans_tx, interrupts_tx },
    )
}

impl Repl {
    async fn wait(&mut self, socket: &str) -> Waited {
        let mut delays = fast_backoff();
        wait_for_runtime(
            socket,
            &self.input,
            &mut self.pending,
            &mut self.orphans,
            &mut self.interrupts,
            &mut self.exit,
            &mut None,
            None,
            &mut delays,
        )
        .await
    }
}

impl Terminal {
    /// The next prompt read the loop asked for.
    async fn next_prompt(&mut self) -> oneshot::Sender<ReadOutcome> {
        match timeout(PATIENCE, self.asks.recv()).await.expect("a prompt must be asked") {
            Some(Ask::Prompt { respond }) => respond,
            Some(Ask::Approval { .. }) => panic!("expected a prompt, got an approval"),
            None => panic!("the input channel closed"),
        }
    }
}

/// Short delays keep the tests quick; `backoff` itself is tested apart.
fn fast_backoff() -> impl Iterator<Item = Duration> {
    std::iter::repeat(Duration::from_millis(20))
}

fn resumed_session(id: &str) -> Session {
    Session { id: Some(id.into()), ..Session::default() }
}

const SESSION: &str = "01J0000000000000000000000A";

#[tokio::test]
async fn reconnect_notices_report_inspection_outcomes() {
    for case in ["runner", "recorded", "null", "unexpected", "failed"] {
        let path = socket_path();
        let runtime = FakeRuntime::bind(&path);
        let (client, _incoming) = Client::connect(&path).await.unwrap();
        let mut conn = runtime.accept().await;
        let mut session = resumed_session(SESSION);
        session.choose_model("launch/model".into());
        let answer = async {
            let inspect = conn.expect_request("sessions/inspect").await;
            assert_eq!(inspect["params"]["sessionId"], SESSION);
            match case {
                "runner" => conn.answer(&inspect, json!({"model": null, "runner": "codex-chatgpt\n"})).await,
                "recorded" => conn.answer(&inspect, json!({"model": "recorded/model"})).await,
                "null" => conn.answer(&inspect, json!({"model": null})).await,
                "unexpected" => conn.answer(&inspect, json!({})).await,
                "failed" => conn.send(json!({"jsonrpc": "2.0", "id": inspect["id"], "error": {"code": -32000, "message": "inspection unavailable"}})).await,
                _ => panic!("unknown case"),
            }
        };
        let (notice, ()) = tokio::join!(reconnect_notice(&client, &session, None), answer);
        println!("{case}: {notice}");
        match case {
            "runner" => {
                assert_eq!(
                    notice,
                    format!(
                        "runtime reloaded; resumed session {SESSION}; runner \"{}\" records no model; the next turn uses this REPL's model",
                        visible("codex-chatgpt\n")
                    )
                );
                assert!(!notice.contains("could not be read back"));
                assert!(!notice.contains("--model"));
            }
            "recorded" | "null" => assert_eq!(
                notice,
                format!("runtime reloaded; resumed session {SESSION}")
            ),
            _ => {
                assert_eq!(
                    notice,
                    format!(
                        "runtime reloaded; session {SESSION} could not be read back, and the next turn still names it"
                    )
                );
            }
        }
    }
}

#[test]
fn backoff_doubles_to_a_two_second_cap_and_never_ends() {
    let delays: Vec<Duration> = backoff().take(100).collect();
    assert_eq!(delays.len(), 100, "the backoff must not run out");
    assert_eq!(delays[0], Duration::from_millis(100));
    assert_eq!(delays[1], Duration::from_millis(200));
    assert!(delays.iter().all(|d| *d <= MAX_BACKOFF), "{delays:?}");
    assert_eq!(delays[99], MAX_BACKOFF);
}

/// The client notices the runtime going away on its own, without a request
/// in flight, and a request made afterwards fails at once rather than
/// waiting on a reader that no longer exists.
#[tokio::test]
async fn a_dropped_connection_closes_the_client() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, _incoming) = Client::connect(&path).await.unwrap();
    drop(runtime.accept().await);

    timeout(PATIENCE, client.closed()).await.expect("the client must notice the drop");
    assert!(client.is_closed());
    let late = timeout(Duration::from_secs(1), client.request("runtime/status", json!({})))
        .await
        .expect("a request on a closed client must fail at once, not wait");
    assert!(late.is_err());
}

/// Drop, reconnect, resume: the runtime comes back on the same socket, the
/// REPL re-attaches with the session it was in, and the next turn names
/// that session.
#[tokio::test]
async fn the_repl_reconnects_and_resumes_the_same_session() {
    let path = socket_path();
    let first = FakeRuntime::bind(&path);
    let (client, _incoming) = Client::connect(&path).await.unwrap();
    drop(first.accept().await);
    drop(first);
    timeout(PATIENCE, client.closed()).await.unwrap();

    let (mut repl, _terminal) = harness();
    let restarted = {
        let path = path.clone();
        tokio::spawn(async move {
            // The runtime is down for a few attempts before it returns.
            tokio::time::sleep(Duration::from_millis(150)).await;
            FakeRuntime::bind(&path)
        })
    };
    let waited = timeout(PATIENCE, repl.wait(&path)).await.expect("must reconnect");
    let Waited::Reconnected(client, mut incoming) = waited else {
        panic!("the wait must end in a reconnection, not a quit");
    };
    let second = restarted.await.unwrap();
    let mut conn = second.accept().await;

    let mut session = resumed_session(SESSION);
    let attach = async { conn.answer_attach(Some(SESSION)).await };
    tokio::join!(resume(&client, &session, &path, None, false), attach);

    let turn = async {
        let frame = conn.expect_request("turn").await;
        assert_eq!(frame["params"]["sessionId"], SESSION, "{frame}");
        conn.answer(&frame, json!({"sessionId": SESSION, "text": "back"})).await;
    };
    let (end, ()) = tokio::join!(
        run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "hi", &mut session),
        turn
    );
    assert!(matches!(end, TurnEnd::Settled), "the resumed turn must settle");
    assert_eq!(session.id.as_deref(), Some(SESSION));
}

/// A turn in flight when the runtime goes away is reported as interrupted,
/// not retried, and the next prompt works against the restarted runtime.
#[tokio::test]
async fn a_turn_interrupted_mid_stream_ends_and_the_next_one_works() {
    let path = socket_path();
    let first = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, _terminal) = harness();
    let mut session = resumed_session(SESSION);

    let mut conn = first.accept().await;
    let runtime_dies = async move {
        conn.expect_request("turn").await;
        conn.send(json!({"jsonrpc":"2.0","method":"stream","params":{"t":"delta","text":"part"}}))
            .await;
        drop(conn);
    };
    let (end, ()) = tokio::join!(
        timeout(
            PATIENCE,
            run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "hi", &mut session),
        ),
        runtime_dies
    );
    let end = end.expect("an interrupted turn must end, not hang");
    assert!(matches!(end, TurnEnd::Disconnected), "the turn must report the disconnect");
    assert_eq!(session.turns, 0, "an interrupted turn is not recorded as completed");
    drop(first);

    let second = FakeRuntime::bind(&path);
    let Waited::Reconnected(client, mut incoming) = repl.wait(&path).await else {
        panic!("must reconnect");
    };
    let mut conn = second.accept().await;
    let next = async {
        conn.answer_attach(Some(SESSION)).await;
        let frame = conn.expect_request("turn").await;
        assert_eq!(frame["params"]["prompt"], "again", "the old turn is not resent: {frame}");
        conn.answer(&frame, json!({"sessionId": SESSION, "text": "ok"})).await;
    };
    let run = async {
        resume(&client, &session, &path, None, false).await;
        run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "again", &mut session)
            .await
    };
    let (end, ()) = tokio::join!(run, next);
    assert!(matches!(end, TurnEnd::Settled));
}

/// An approval prompt open when the runtime goes away is cancelled. Its
/// answer, typed afterwards, reaches neither the old runtime nor the new
/// one: nothing the new runtime receives is a response to anything.
#[tokio::test]
async fn an_open_approval_is_cancelled_and_never_answered() {
    let path = socket_path();
    let first = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, mut terminal) = harness();
    let mut session = resumed_session(SESSION);

    let mut conn = first.accept().await;
    let runtime_asks_then_dies = async move {
        conn.expect_request("turn").await;
        conn.send(json!({
            "jsonrpc":"2.0","id":"p1","method":"approval",
            "params":{"commandId":"bash","title":"Run Bash Command","arguments":{"command":"ls"}}
        }))
        .await;
        conn
    };
    let input = repl.input.clone();
    let mut turn =
        Box::pin(run_turn(&client, &input, &mut incoming, &mut repl.interrupts, "hi", &mut session));

    // The approval question reaches the terminal and stays open.
    let conn = tokio::select! {
        _ = &mut turn => panic!("the turn ended before the approval was asked"),
        conn = runtime_asks_then_dies => conn,
    };
    let open_read = tokio::select! {
        _ = &mut turn => panic!("the turn ended before the approval was asked"),
        ask = terminal.asks.recv() => match ask {
            Some(Ask::Approval { respond, .. }) => respond,
            _ => panic!("expected the approval question"),
        },
    };
    drop(conn);
    drop(first);

    let end = timeout(PATIENCE, &mut turn)
        .await
        .expect("the disconnect must cancel the open approval, not wait for an answer");
    assert!(matches!(end, TurnEnd::Disconnected));
    drop(turn);

    let second = FakeRuntime::bind(&path);
    let Waited::Reconnected(client, mut incoming) = repl.wait(&path).await else {
        panic!("must reconnect");
    };
    let mut conn = second.accept().await;
    tokio::join!(resume(&client, &session, &path, None, false), conn.answer_attach(Some(SESSION)));

    // The operator answers the cancelled question only now.
    let _ = open_read.send(ReadOutcome::Line("y".into()));

    let next = async {
        let frame = conn.expect_request("turn").await;
        conn.answer(&frame, json!({"sessionId": SESSION, "text": "ok"})).await;
    };
    let run = async {
        run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "next", &mut session)
            .await
    };
    let (end, ()) = tokio::join!(run, next);
    assert!(matches!(end, TurnEnd::Settled));

    // Anything else the new runtime receives from this client.
    while let Some(frame) = conn.frame_within(Duration::from_millis(300)).await {
        assert!(
            frame.get("method").is_some(),
            "the new runtime must receive no answer to anything, got {frame}"
        );
    }
}

/// Frames that arrive while the REPL sits at the prompt (a turn abandoned
/// with a second Ctrl-C keeps streaming) must not fill the channel and
/// stall the reader: a stalled reader never sees the connection end, and
/// the REPL would never notice the runtime going away.
#[tokio::test]
async fn an_idle_prompt_notices_a_drop_behind_a_flood_of_frames() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, _terminal) = harness();
    let (_respond, mut read) = oneshot::channel();

    let mut conn = runtime.accept().await;
    for _ in 0..300 {
        conn.send(json!({"jsonrpc":"2.0","method":"stream","params":{"t":"delta","text":"late"}}))
            .await;
    }
    drop(conn);

    let prompted = timeout(
        PATIENCE,
        await_prompt(&client, &mut incoming, &mut read, &mut repl.orphans, &mut repl.exit, None),
    )
    .await
    .expect("the drop must be noticed behind the flood");
    assert!(matches!(prompted, Prompted::Disconnected));
}

/// An approval request that arrives while the REPL sits at the prompt has
/// no turn and no operator watching for it. It is denied, on the
/// connection that raised it: never left unanswered, never approved.
#[tokio::test]
async fn a_stray_approval_at_the_idle_prompt_is_denied() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, _terminal) = harness();
    let (_respond, mut read) = oneshot::channel();
    let mut conn = runtime.accept().await;

    let runtime_side = async {
        conn.send(json!({
            "jsonrpc":"2.0","id":"p9","method":"approval",
            "params":{"commandId":"bash","title":"Run Bash Command"}
        }))
        .await;
        let answer = conn.next_frame().await.expect("the stray approval must be answered");
        assert_eq!(answer["id"], "p9", "{answer}");
        assert_eq!(answer["result"]["decision"], "deny", "never approved: {answer}");
        drop(conn);
    };
    let (prompted, ()) = tokio::join!(
        timeout(
            PATIENCE,
            await_prompt(&client, &mut incoming, &mut read, &mut repl.orphans, &mut repl.exit, None),
        ),
        runtime_side
    );
    assert!(matches!(prompted.expect("the drop must end the wait"), Prompted::Disconnected));
}

#[test]
fn idle_event_notice_renders_child_settled_and_clears_collected_marker() {
    let mut collected = std::collections::HashSet::from(["alpha".to_string(), "beta".to_string()]);
    let settled = json!({
        "type": "childSettled",
        "sessionId": SESSION,
        "childSessionId": "01J00000000000000000000001",
        "label": "alpha",
        "state": "idle"
    });
    assert_eq!(
        idle_event_notice(&settled, Some(SESSION), Some(&mut collected)).as_deref(),
        Some("alpha (child) settled (idle): /workers collect alpha (or /workers)")
    );
    assert!(!collected.contains("alpha"), "new settlement must clear collected marker");
    assert!(collected.contains("beta"), "other labels stay marked");

    // Different session id is ignored and does not touch collected markers.
    let other_session = json!({
        "type": "childSettled",
        "sessionId": "01J00000000000000000000099",
        "childSessionId": "01J00000000000000000000002",
        "label": "beta",
        "state": "failed"
    });
    assert_eq!(
        idle_event_notice(&other_session, Some(SESSION), Some(&mut collected)),
        None
    );
    assert!(collected.contains("beta"));
}

#[tokio::test]
async fn an_idle_prompt_accepts_child_settled_notices_without_blocking_input() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, _terminal) = harness();
    let (respond, mut read) = oneshot::channel();
    let mut conn = runtime.accept().await;
    let mut session = resumed_session(SESSION);
    session.collected_workers.insert("alpha".into());

    let runtime_side = async {
        conn.send(json!({
            "jsonrpc": "2.0",
            "method": "stream",
            "params": {
                "t": "event",
                "event": {
                    "type": "childSettled",
                    "sessionId": SESSION,
                    "childSessionId": "01J00000000000000000000001",
                    "label": "alpha",
                    "state": "idle"
                }
            }
        }))
        .await;
        tokio::time::sleep(Duration::from_millis(20)).await;
        let _ = respond.send(ReadOutcome::Line("/workers collect alpha".into()));
    };

    let (prompted, ()) = tokio::join!(
        timeout(
            PATIENCE,
            await_prompt(
                &client,
                &mut incoming,
                &mut read,
                &mut repl.orphans,
                &mut repl.exit,
                Some(&mut session),
            ),
        ),
        runtime_side
    );
    match prompted.expect("prompt must complete after childSettled") {
        Prompted::Read(Ok(ReadOutcome::Line(line))) => assert_eq!(line, "/workers collect alpha"),
        _ => panic!("expected Prompted::Read with /workers collect alpha"),
    }
    assert!(
        !session.collected_workers.contains("alpha"),
        "idle childSettled frame must clear alpha from collected_workers"
    );
}

/// Once the session is known, a `sessionStart` naming another one (a
/// stray frame, say) does not move this REPL to it.
#[tokio::test]
async fn a_session_start_does_not_replace_a_known_session() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, _terminal) = harness();
    let mut session = resumed_session(SESSION);

    let mut conn = runtime.accept().await;
    let runtime_dies = async move {
        conn.expect_request("turn").await;
        conn.send(json!({"jsonrpc":"2.0","method":"stream","params":{
            "t":"event","event":{"type":"sessionStart","sessionId":"01J0000000000000000000000B"}
        }}))
        .await;
        drop(conn);
    };
    let (end, ()) = tokio::join!(
        run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "hi", &mut session),
        runtime_dies
    );
    assert!(matches!(end, TurnEnd::Disconnected));
    assert_eq!(session.id.as_deref(), Some(SESSION));
}

/// A first turn interrupted before it settles has no receipt to take the
/// session id from, but the runtime announced the session when it opened
/// it. That id is kept, so the next turn resumes the session the runtime
/// created rather than opening a second one.
#[tokio::test]
async fn an_interrupted_first_turn_keeps_the_session_it_opened() {
    let path = socket_path();
    let first = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let (mut repl, _terminal) = harness();
    let mut session = Session::default();

    let mut conn = first.accept().await;
    let runtime_dies = async move {
        let frame = conn.expect_request("turn").await;
        assert!(frame["params"].get("sessionId").is_none(), "a first turn names no session");
        conn.send(json!({"jsonrpc":"2.0","method":"stream","params":{
            "t":"event","event":{"type":"sessionStart","sessionId":SESSION,"traceId":"t","mode":"turn"}
        }}))
        .await;
        drop(conn);
    };
    let (end, ()) = tokio::join!(
        run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "hi", &mut session),
        runtime_dies
    );
    assert!(matches!(end, TurnEnd::Disconnected));
    assert_eq!(session.id.as_deref(), Some(SESSION), "the announced session is kept");
    drop(first);

    let second = FakeRuntime::bind(&path);
    let Waited::Reconnected(client, mut incoming) = repl.wait(&path).await else {
        panic!("must reconnect");
    };
    let mut conn = second.accept().await;
    let next = async {
        conn.answer_attach(Some(SESSION)).await;
        let frame = conn.expect_request("turn").await;
        assert_eq!(frame["params"]["sessionId"], SESSION, "{frame}");
        conn.answer(&frame, json!({"sessionId": SESSION, "text": "ok"})).await;
    };
    let run = async {
        resume(&client, &session, &path, None, false).await;
        run_turn(&client, &repl.input, &mut incoming, &mut repl.interrupts, "again", &mut session).await
    };
    let (end, ()) = tokio::join!(run, next);
    assert!(matches!(end, TurnEnd::Settled));
}

/// While the runtime is down, Ctrl-C, Ctrl-D and `/quit` at the prompt
/// quit at once, as does a SIGINT between reads.
#[tokio::test]
async fn quitting_while_waiting_is_immediate() {
    let path = socket_path();
    for outcome in [
        ReadOutcome::Interrupted,
        ReadOutcome::Eof,
        ReadOutcome::Line("/quit".into()),
        ReadOutcome::Line("/exit".into()),
    ] {
        let (mut repl, mut terminal) = harness();
        let label = format!("{outcome:?}");
        let waiting = repl.wait(&path);
        tokio::pin!(waiting);
        let respond = tokio::select! {
            _ = &mut waiting => panic!("the wait ended before the prompt was asked"),
            ask = terminal.asks.recv() => match ask {
                Some(Ask::Prompt { respond }) => respond,
                _ => panic!("expected a prompt"),
            },
        };
        respond.send(outcome).unwrap();
        let waited = timeout(Duration::from_secs(1), waiting)
            .await
            .unwrap_or_else(|_| panic!("{label} must quit at once"));
        assert!(matches!(waited, Waited::Quit), "{label}");
    }

    let (mut repl, terminal) = harness();
    terminal.interrupts_tx.try_send(()).unwrap();
    let waited = timeout(Duration::from_secs(1), repl.wait(&path)).await.expect("SIGINT quits");
    assert!(matches!(waited, Waited::Quit));

    // Ctrl-C at a cancelled approval's read, which is still on screen.
    let (mut repl, terminal) = harness();
    terminal.orphans_tx.try_send(ReadOutcome::Interrupted).unwrap();
    let waited = timeout(Duration::from_secs(1), repl.wait(&path)).await.expect("orphan Ctrl-C quits");
    assert!(matches!(waited, Waited::Quit));
}

/// A line typed while the runtime is down is not sent anywhere, and the
/// prompt comes back for the next one.
#[tokio::test]
async fn a_line_typed_while_waiting_is_refused_and_the_prompt_returns() {
    let path = socket_path();
    let (mut repl, mut terminal) = harness();
    let waiting = repl.wait(&path);
    tokio::pin!(waiting);
    // `/evidence` answers locally and leaves the wait running too.
    for line in ["hello", "/help", "/evidence"] {
        let respond = tokio::select! {
            _ = &mut waiting => panic!("a typed line must not end the wait"),
            ask = terminal.asks.recv() => match ask {
                Some(Ask::Prompt { respond }) => respond,
                _ => panic!("expected a prompt"),
            },
        };
        respond.send(ReadOutcome::Line(line.into())).unwrap();
    }
    let respond = tokio::select! {
        _ = &mut waiting => panic!("a typed line must not end the wait"),
        ask = terminal.asks.recv() => match ask {
            Some(Ask::Prompt { respond }) => respond,
            _ => panic!("expected a prompt"),
        },
    };
    respond.send(ReadOutcome::Eof).unwrap();
    assert!(matches!(timeout(PATIENCE, waiting).await.unwrap(), Waited::Quit));
}

/// A prompt read still open when the runtime returns carries over: the
/// operator's next line is the next submission, not lost.
#[tokio::test]
async fn an_open_prompt_survives_the_reconnection() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (mut repl, mut terminal) = harness();
    let Waited::Reconnected(_client, _incoming) =
        timeout(PATIENCE, repl.wait(&path)).await.expect("must reconnect")
    else {
        panic!("must reconnect");
    };
    let _conn = runtime.accept().await;
    let respond = terminal.next_prompt().await;
    let pending = repl.pending.take().expect("the open prompt is handed back");
    respond.send(ReadOutcome::Line("carried".into())).unwrap();
    assert!(matches!(pending.await, Ok(ReadOutcome::Line(line)) if line == "carried"));
}

fn temp_log() -> (String, std::fs::File) {
    let path = std::env::temp_dir()
        .join(format!("dyfj-log-{}.log", uuid::Uuid::new_v4().simple()))
        .to_string_lossy()
        .into_owned();
    let file = std::fs::OpenOptions::new().create(true).append(true).open(&path).unwrap();
    (path, file)
}

/// Only what the runtime wrote after the disconnect counts, and of that
/// only the last line that reports an error, once.
#[test]
fn the_log_tail_shows_the_last_new_error_line_once() {
    let (path, mut file) = temp_log();
    writeln!(file, "Error: an old crash, before the disconnect").unwrap();
    let mut tail = LogTail::from_end(&path);
    assert_eq!(tail.new_error_line(), None, "nothing new yet");

    writeln!(file, "starting runtime").unwrap();
    writeln!(file, "Error: Dolt is not reachable").unwrap();
    writeln!(file, "    at connect (store.ts:12)").unwrap();
    writeln!(file, "Node.js v24.0.0").unwrap();
    assert_eq!(tail.new_error_line().as_deref(), Some("Error: Dolt is not reachable"));
    assert_eq!(tail.new_error_line(), None, "the same line is not shown twice");

    writeln!(file, "Error: Dolt is not reachable").unwrap();
    assert_eq!(tail.new_error_line(), None, "a repeat of the shown line stays quiet");
    writeln!(file, "error: port in use").unwrap();
    assert_eq!(tail.new_error_line().as_deref(), Some("error: port in use"));
    let _ = std::fs::remove_file(&path);
}

/// The runtime's own one-line reason for a failed boot wins over a later
/// line that merely mentions an error, and loses its `dyfj runtime: `
/// prefix; one that only promises a stack trace defers to the stack.
#[test]
fn the_log_tail_prefers_the_runtimes_failed_to_start_line() {
    let (path, mut file) = temp_log();
    let mut tail = LogTail::from_end(&path);
    writeln!(file, "dyfj runtime: sandbox OFF (DYFJ_SANDBOX=off): commands ask").unwrap();
    writeln!(
        file,
        "dyfj runtime: failed to start: refusing to bind: /tmp/x.sock exists and is not a socket"
    )
    .unwrap();
    writeln!(file, "warning: ErrorHandler registered twice").unwrap();
    assert_eq!(
        tail.new_error_line().as_deref(),
        Some("failed to start: refusing to bind: /tmp/x.sock exists and is not a socket")
    );

    writeln!(file, "dyfj runtime: failed to start: [Error, 9 bytes]; its stack trace follows")
        .unwrap();
    writeln!(file, "Error: listen EINVAL: invalid argument /tmp/y.sock").unwrap();
    writeln!(file, "    at Server.listen (node:net:2641:5)").unwrap();
    assert_eq!(
        tail.new_error_line().as_deref(),
        Some("Error: listen EINVAL: invalid argument /tmp/y.sock")
    );

    writeln!(
        file,
        "dyfj: could not start local runtime: config: cannot read config.toml (EISDIR)"
    )
    .unwrap();
    assert_eq!(
        tail.new_error_line().as_deref(),
        Some("could not start local runtime: config: cannot read config.toml (EISDIR)")
    );

    writeln!(file, "dyfj runtime: config: [agent].max_tool_steps must be 1-64").unwrap();
    assert_eq!(
        tail.new_error_line().as_deref(),
        Some("config: [agent].max_tool_steps must be 1-64")
    );
    let _ = std::fs::remove_file(&path);
}

/// The log is the runtime's output and untrusted: control bytes are
/// stripped and the line is capped.
#[test]
fn the_log_tail_line_is_sanitised_and_capped() {
    let (path, mut file) = temp_log();
    let mut tail = LogTail::from_end(&path);
    writeln!(file, "Error: \u{1b}[2Jwiped {}", "x".repeat(500)).unwrap();
    let line = tail.new_error_line().expect("an error line");
    assert!(!line.contains('\u{1b}'), "{line:?}");
    assert!(line.contains("wiped"), "{line:?}");
    assert!(line.chars().count() <= 200, "{} chars", line.chars().count());
    let _ = std::fs::remove_file(&path);
}

/// A missing, unreadable or replaced log never fails the wait.
#[test]
fn a_missing_or_replaced_log_is_quiet() {
    let mut missing = LogTail::from_end("/tmp/dyfj-no-such-log.log");
    assert_eq!(missing.new_error_line(), None);

    let (path, mut file) = temp_log();
    writeln!(file, "{}", "padding ".repeat(50)).unwrap();
    let mut tail = LogTail::from_end(&path);
    // Replaced by a shorter file: read the new file from its start.
    std::fs::write(&path, "Error: fresh boot failed\n").unwrap();
    assert_eq!(tail.new_error_line().as_deref(), Some("Error: fresh boot failed"));
    std::fs::remove_file(&path).unwrap();
    assert_eq!(tail.new_error_line(), None);
}

/// The notice after a restart says why, when the supervisor said.
#[test]
fn the_reloaded_notice_names_the_reason_when_there_is_one() {
    assert_eq!(
        reloaded_notice(Some("3 files changed"), "; resumed session X"),
        "runtime reloaded (3 files changed); resumed session X"
    );
    assert_eq!(reloaded_notice(None, ""), "runtime reloaded");
}

/// A reload of both halves is told once, by the REPL that replaced the old
/// one, and says which session it resumed.
#[test]
fn the_both_halves_notice_covers_the_runtime_and_the_repl_in_one_line() {
    assert_eq!(
        both_reloaded_notice(Some("1 file changed"), Some("01J0000000000000000000000A")),
        "runtime and REPL reloaded (1 file changed); resumed session 01J0000000000000000000000A"
    );
    assert_eq!(both_reloaded_notice(None, None), "runtime and REPL reloaded");
    assert_eq!(
        both_reloaded_notice(Some("2 files changed"), None),
        "runtime and REPL reloaded (2 files changed)"
    );
}

/// The session id came from the command line; it is shown as text, not as
/// terminal control.
#[test]
fn the_both_halves_notice_shows_a_session_id_as_plain_text() {
    let notice = both_reloaded_notice(None, Some("a\u{1b}[2Jb"));
    assert!(!notice.contains('\u{1b}'));
}

/// `dyfj dev` asks the REPL to leave before a rebuilt one takes over; at
/// the idle prompt that ends the wait as a quit would.
#[tokio::test]
async fn a_supervisor_exit_request_ends_the_idle_prompt() {
    let path = socket_path();
    let runtime = FakeRuntime::bind(&path);
    let (client, mut incoming) = Client::connect(&path).await.unwrap();
    let _conn = runtime.accept().await;
    let (mut repl, _terminal) = harness();
    let (ours, mut supervisor) = tokio::net::UnixStream::pair().unwrap();
    let control = DevControl::over(ours);
    repl.exit = control.exit_watch();
    let (_respond, mut read) = oneshot::channel();
    tokio::io::AsyncWriteExt::write_all(&mut supervisor, b"{\"type\":\"exit\"}\n").await.unwrap();
    let prompted = timeout(
        PATIENCE,
        await_prompt(&client, &mut incoming, &mut read, &mut repl.orphans, &mut repl.exit, None),
    )
    .await
    .expect("the exit request must end the wait");
    assert!(matches!(prompted, Prompted::Exit));
}

/// The same request while the runtime is down ends the wait for it.
#[tokio::test]
async fn a_supervisor_exit_request_ends_a_wait_for_the_runtime() {
    let path = socket_path();
    let (mut repl, _terminal) = harness();
    let (ours, mut supervisor) = tokio::net::UnixStream::pair().unwrap();
    let control = DevControl::over(ours);
    repl.exit = control.exit_watch();
    tokio::io::AsyncWriteExt::write_all(&mut supervisor, b"{\"type\":\"exit\"}\n").await.unwrap();
    let waited = timeout(PATIENCE, repl.wait(&path)).await.expect("must end");
    assert!(matches!(waited, Waited::Quit));
}

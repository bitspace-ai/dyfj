//! Newline-delimited JSON-RPC over a Unix socket.
//!
//! The Workbench runtime is a peer, not a server: it answers our `turn` and
//! `turn/cancel` requests, and it *sends* us `approval` requests mid-turn and
//! `stream` notifications throughout. So this is a bidirectional peer with a
//! reader task fanning messages out, not a request/response client.

use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::OwnedWriteHalf;
use tokio::sync::{Mutex, mpsc, oneshot, watch};

/// A frame the server streams during a turn. `t` discriminates the union;
/// unknown variants are tolerated rather than fatal, because the server may
/// add frame kinds without this client needing a rebuild.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t")]
pub enum StreamFrame {
    #[serde(rename = "delta")]
    Delta { text: String },
    // Event frames carry turn progress and ARE rendered, through
    // `activity::describe`. The `Done` payload is parsed but ignored: the
    // terminal outcome is taken from the `turn` response, which carries the
    // receipt this client reads.
    #[serde(rename = "event")]
    Event { event: Value },
    #[serde(rename = "done")]
    Done {
        #[allow(dead_code)]
        result: Value,
    },
    #[serde(rename = "error")]
    Error { message: String },
    #[serde(other)]
    Unknown,
}

/// Whether a frame tagged `tagged` belongs to the turn `expected`. A frame
/// with no tag comes from a runtime older than the tag and is taken as the
/// current turn's, as it always was.
pub fn for_turn(tagged: Option<&str>, expected: &str) -> bool {
    tagged.is_none_or(|id| id == expected)
}

/// The runtime validates `turnId` against a UUID shape and rejects anything
/// else, so this is a protocol requirement rather than a formatting choice. It
/// also routes `turn/cancel` by this id: a repeated id would let a cancel land
/// on the wrong turn.
pub fn new_turn_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Our answer to a server-initiated `approval` request.
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum Verdict {
    Decision {
        decision: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        /// `session` on an approval that also allows this call (or the
        /// displayed custom grant scope) for the rest of the session.
        #[serde(skip_serializing_if = "Option::is_none")]
        scope: Option<&'static str>,
        /// Set when the client displayed a custom `grantDescription` before
        /// accepting `scope: "session"` (BIT-1112).
        #[serde(rename = "grantDescriptionDisplayed", skip_serializing_if = "Option::is_none")]
        grant_description_displayed: Option<bool>,
    },
    Select {
        decision: &'static str,
        #[serde(rename = "optionId")]
        option_id: String,
    },
}

impl Verdict {
    pub fn approve() -> Self {
        Verdict::Decision {
            decision: "approve",
            reason: None,
            scope: None,
            grant_description_displayed: None,
        }
    }
    /// Approve, and allow this exact call for the rest of the session.
    pub fn approve_for_session() -> Self {
        Verdict::Decision {
            decision: "approve",
            reason: None,
            scope: Some("session"),
            grant_description_displayed: None,
        }
    }
    /// Approve for the session after rendering a custom `grantDescription`.
    pub fn approve_for_session_with_description() -> Self {
        Verdict::Decision {
            decision: "approve",
            reason: None,
            scope: Some("session"),
            grant_description_displayed: Some(true),
        }
    }
    pub fn deny(reason: impl Into<String>) -> Self {
        Verdict::Decision {
            decision: "deny",
            reason: Some(reason.into()),
            scope: None,
            grant_description_displayed: None,
        }
    }
    /// Ctrl-C at the approval prompt. The runtime treats `abort` as an
    /// interrupted approval and stops the turn. It is not a denial.
    pub fn abort() -> Self {
        Verdict::Decision {
            decision: "abort",
            reason: None,
            scope: None,
            grant_description_displayed: None,
        }
    }
    pub fn select(option_id: impl Into<String>) -> Self {
        Verdict::Select { decision: "select", option_id: option_id.into() }
    }
}

/// What the reader task hands to the main loop.
pub enum Incoming {
    /// A stream frame, with the turn id the runtime tagged it with. A runtime
    /// older than the tag sends none.
    Stream { frame: StreamFrame, turn_id: Option<String> },
    /// A server request we must answer. Dropping the responder without a
    /// verdict schedules an attempt to send a denial — delivery still depends
    /// on the socket, which the writer cannot guarantee, and nothing is sent
    /// once the connection has closed. Answering
    /// deliberately is preferable anyway: a denial the operator never saw is a
    /// refused tool call they must repeat.
    Approval { params: Value, respond: oneshot::Sender<Verdict> },
}

type Pending = Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>>;

/// Removes a request's waiter when the request future goes away, answered or
/// not. An answered request's entry is already gone, so this is a no-op then.
struct Waiter {
    pending: Pending,
    id: i64,
}

impl Drop for Waiter {
    fn drop(&mut self) {
        if let Ok(mut map) = self.pending.try_lock() {
            map.remove(&self.id);
            return;
        }
        let (pending, id) = (Arc::clone(&self.pending), self.id);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                pending.lock().await.remove(&id);
            });
        }
    }
}

pub struct Client {
    write: Arc<Mutex<OwnedWriteHalf>>,
    pending: Pending,
    next_id: Arc<Mutex<i64>>,
    /// Becomes true once, when the reader task sees the connection end. The
    /// reader is its only writer.
    closed: watch::Receiver<bool>,
}

impl Client {
    /// Connect and start the reader task. Incoming stream frames and approval
    /// requests arrive on the returned channel.
    pub async fn connect(socket: &str) -> Result<(Self, mpsc::Receiver<Incoming>)> {
        let stream = UnixStream::connect(socket)
            .await
            .with_context(|| format!("connect {socket}"))?;
        Ok(Self::over(stream))
    }

    /// Start the reader task on an already-connected stream.
    pub fn over(stream: UnixStream) -> (Self, mpsc::Receiver<Incoming>) {
        let (read, write) = stream.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (tx, rx) = mpsc::channel(256);
        let (closed_tx, closed) = watch::channel(false);

        tokio::spawn(read_loop(
            read,
            Arc::clone(&pending),
            Arc::clone(&write),
            tx,
            closed_tx,
        ));

        (Self { write, pending, next_id: Arc::new(Mutex::new(1)), closed }, rx)
    }

    /// Whether the connection to the runtime has ended. A reader task that
    /// went away without saying so (it panicked) counts as closed, as it does
    /// for `closed`, so the two never disagree.
    pub fn is_closed(&self) -> bool {
        *self.closed.borrow() || self.closed.has_changed().is_err()
    }

    /// Resolves once the connection to the runtime has ended, at once if it
    /// already has.
    pub async fn closed(&self) {
        let mut closed = self.closed.clone();
        let _ = closed.wait_for(|closed| *closed).await;
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        let id = {
            let mut next = self.next_id.lock().await;
            let id = *next;
            *next += 1;
            id
        };
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);
        // Checked after the waiter is in the map, not before. The reader marks
        // the connection closed and only then drains the map, so a waiter
        // inserted after the drain sees the flag here, and one inserted before
        // it is failed by the drain. Either way the request cannot wait on a
        // reader that is gone.
        if self.is_closed() {
            self.pending.lock().await.remove(&id);
            return Err(anyhow!("{CLOSED}"));
        }
        // This future is dropped before it resolves when the operator abandons
        // a turn or a command with Ctrl-C; the guard then removes the waiter so
        // an abandoned request does not stay in the map until the connection
        // closes.
        let _waiter = Waiter { pending: Arc::clone(&self.pending), id };
        let frame = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        self.send(&frame).await?;
        match rx.await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(message)) => Err(anyhow!(message)),
            Err(_) => Err(anyhow!("request {method} was dropped before it answered")),
        }
    }

    /// Send a request without registering a waiter for its response.
    ///
    /// Used for `turn/cancel`, which is issued from inside the select! that
    /// also renders frames and answers approvals: awaiting it there would
    /// block all of them until the runtime replied. The response arrives with
    /// an id no one is waiting on and is discarded by the dispatcher.
    ///
    /// `Ok` means the frame was queued, not that it arrived. Setup failures
    /// reach the caller; a socket write that fails afterwards is reported on
    /// stderr from the sending task.
    pub fn send_without_waiting(&self, method: &str, params: Value) -> Result<()> {
        if self.is_closed() {
            return Err(anyhow!("{CLOSED}"));
        }
        let id = {
            let mut next = self
                .next_id
                .try_lock()
                .map_err(|_| anyhow!("client is busy"))?;
            let id = *next;
            *next += 1;
            id
        };
        let frame = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        let mut line = serde_json::to_vec(&frame)?;
        line.push(b'\n');
        let method_for_error = method.to_string();
        let write = Arc::clone(&self.write);
        tokio::spawn(async move {
            let mut write = write.lock().await;
            // Report a delivery failure. Returning Ok from this function means
            // the request was queued, not that it arrived; silence here would
            // leave the operator reading "cancelling…" for a cancel that was
            // never sent.
            if let Err(err) = write.write_all(&line).await {
                eprintln!("{method_for_error} could not be sent: {err}");
                return;
            }
            if let Err(err) = write.flush().await {
                eprintln!("{method_for_error} could not be flushed: {err}");
            }
        });
        Ok(())
    }

    /// The write runs in its own task, so a caller dropped mid-write (Ctrl-C
    /// abandoning a command or a turn) cannot leave a partial frame on the
    /// connection: the task finishes the frame whether or not anyone awaits it.
    async fn send(&self, frame: &Value) -> Result<()> {
        let mut line = serde_json::to_vec(frame)?;
        line.push(b'\n');
        let write = Arc::clone(&self.write);
        tokio::spawn(async move {
            let mut write = write.lock().await;
            write.write_all(&line).await?;
            write.flush().await
        })
        .await
        .map_err(|err| anyhow!("send task failed: {err}"))??;
        Ok(())
    }
}

/// Why a request made after the connection ended fails.
const CLOSED: &str = "the runtime connection is closed";

/// The largest frame this client accepts, matching the TypeScript peer's
/// DEFAULT_MAX_FRAME_BYTES in `prototype/src/transport/jsonrpc-peer.ts`.
const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

/// What one bounded read produced.
#[derive(Debug, PartialEq, Eq)]
enum Frame {
    Line(Vec<u8>),
    Eof,
    TooLarge,
}

/// Read one newline-terminated frame of at most `max` bytes, newline excluded.
///
/// A frame past the ceiling is reported as soon as the buffer passes it, not
/// after the newline arrives, so a peer that never sends one cannot grow the
/// buffer without bound. Trailing bytes without a newline at EOF are a frame.
async fn next_frame<R: AsyncBufRead + Unpin>(reader: &mut R, max: usize) -> std::io::Result<Frame> {
    let mut frame = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(if frame.is_empty() { Frame::Eof } else { Frame::Line(frame) });
        }
        let (take, complete) = match available.iter().position(|&b| b == b'\n') {
            Some(at) => (at, true),
            None => (available.len(), false),
        };
        if frame.len() + take > max {
            return Ok(Frame::TooLarge);
        }
        frame.extend_from_slice(&available[..take]);
        reader.consume(if complete { take + 1 } else { take });
        if complete {
            return Ok(Frame::Line(frame));
        }
    }
}

/// Read frames until the connection ends, then fail every waiter rather than
/// leaving the loop hung.
async fn read_loop<R: AsyncRead + Unpin>(
    read: R,
    pending: Pending,
    write: Arc<Mutex<OwnedWriteHalf>>,
    tx: mpsc::Sender<Incoming>,
    closed: watch::Sender<bool>,
) {
    let mut reader = BufReader::new(read);
    let closed_rx = closed.subscribe();
    let closed_because = loop {
        let bytes = match next_frame(&mut reader, MAX_FRAME_BYTES).await {
            Ok(Frame::Line(bytes)) => bytes,
            Ok(Frame::Eof) | Err(_) => break "runtime closed the connection",
            // Resynchronising mid-frame would mean parsing the remainder of
            // the oversized line as frames of its own, so the connection ends
            // here instead.
            Ok(Frame::TooLarge) => {
                eprintln!(
                    "the runtime sent a frame larger than {} MiB; closing the connection",
                    MAX_FRAME_BYTES / (1024 * 1024)
                );
                break "runtime sent an oversized frame";
            }
        };
        let line = String::from_utf8_lossy(&bytes);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // A frame that is not JSON may be the response a request is waiting
        // for, and this client cannot tell which. Skipping it would leave that
        // request waiting with nothing on screen, so the connection ends and
        // the drain below fails every waiter with a reason.
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            eprintln!("the runtime sent a frame that is not valid JSON; closing the connection");
            break "runtime sent a malformed frame";
        };
        dispatch(msg, &pending, &write, &tx, &closed_rx).await;
    };
    // Closed first, then drained: `request` relies on this order to fail a
    // waiter it inserts while the drain runs (see the note there).
    closed.send_replace(true);
    let mut map = pending.lock().await;
    for (_, sender) in map.drain() {
        let _ = sender.send(Err(closed_because.into()));
    }
}

#[cfg(test)]
mod tests {

    /// Mirrors TURN_ID_SHAPE in the runtime's turn-runner. A turn id that
    /// fails this is rejected before the turn starts, so the check belongs
    /// here rather than being discovered against a live socket.
    #[test]
    fn turn_ids_match_the_shape_the_runtime_requires() {
        let id = new_turn_id();
        let bytes = id.as_bytes();
        assert_eq!(id.len(), 36, "{id}");
        assert_eq!(bytes[8], b'-');
        assert_eq!(bytes[13], b'-');
        assert_eq!(bytes[18], b'-');
        assert_eq!(bytes[23], b'-');
        // Version nibble must be 1-8, variant nibble 8/9/a/b.
        let version = id.chars().nth(14).unwrap();
        let variant = id.chars().nth(19).unwrap();
        assert!(('1'..='8').contains(&version), "version {version} in {id}");
        assert!(matches!(variant, '8' | '9' | 'a' | 'b'), "variant {variant} in {id}");
        assert!(
            id.char_indices()
                .all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() }),
            "a hyphen out of place or a non-hex character in {id}"
        );
        assert_ne!(new_turn_id(), new_turn_id(), "ids must not repeat");
    }

    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn a_frame_is_read_up_to_its_newline() {
        let mut input: &[u8] = b"{\"a\":1}\n{\"b\":2}";
        assert_eq!(next_frame(&mut input, 64).await.unwrap(), Frame::Line(b"{\"a\":1}".to_vec()));
        assert_eq!(next_frame(&mut input, 64).await.unwrap(), Frame::Line(b"{\"b\":2}".to_vec()));
        assert_eq!(next_frame(&mut input, 64).await.unwrap(), Frame::Eof);
    }

    #[tokio::test]
    async fn a_frame_at_the_ceiling_is_accepted_and_one_past_it_is_not() {
        let mut at: &[u8] = b"12345678\n";
        assert_eq!(next_frame(&mut at, 8).await.unwrap(), Frame::Line(b"12345678".to_vec()));
        let mut over: &[u8] = b"123456789\n";
        assert_eq!(next_frame(&mut over, 8).await.unwrap(), Frame::TooLarge);
    }

    /// A peer that never sends a newline must not grow the buffer past the
    /// ceiling while it waits for one.
    #[tokio::test]
    async fn a_newline_less_stream_stops_at_the_ceiling() {
        let (mut server, client) = tokio::io::duplex(64);
        let writer = tokio::spawn(async move {
            let chunk = [b'x'; 32];
            for _ in 0..16 {
                if server.write_all(&chunk).await.is_err() {
                    break;
                }
            }
            server
        });
        let mut reader = BufReader::new(client);
        assert_eq!(next_frame(&mut reader, 100).await.unwrap(), Frame::TooLarge);
        drop(reader);
        let _ = writer.await;
    }

    /// An oversized frame ends the connection, and a request waiting on it
    /// fails instead of hanging.
    #[tokio::test]
    async fn an_oversized_frame_fails_the_waiting_requests() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (sender, receiver) = oneshot::channel();
        pending.lock().await.insert(1, sender);
        let (tx, _rx) = mpsc::channel(4);

        let oversized = vec![b'x'; MAX_FRAME_BYTES + 1];
        read_loop(oversized.as_slice(), pending, write, tx, watch::channel(false).0).await;

        let outcome = receiver.await.expect("the waiter must be settled");
        assert_eq!(outcome.unwrap_err(), "runtime sent an oversized frame");
    }

    /// A frame that is not JSON could be the response a request is waiting
    /// for, so it must fail that request rather than leave it hanging.
    #[tokio::test]
    async fn a_malformed_frame_fails_the_waiting_requests() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (sender, receiver) = oneshot::channel();
        pending.lock().await.insert(1, sender);
        let (tx, _rx) = mpsc::channel(4);

        let input: &[u8] = b"\n{\"jsonrpc\":\"2.0\",\"id\":1,\n{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n";
        read_loop(input, pending, write, tx, watch::channel(false).0).await;

        let outcome = receiver.await.expect("the waiter must be settled");
        assert_eq!(outcome.unwrap_err(), "runtime sent a malformed frame");
    }

    /// A request whose frame could not be written leaves no waiter behind.
    #[tokio::test]
    async fn a_failed_send_removes_its_waiter() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, mut write) = client_side.into_split();
        write.shutdown().await.unwrap();
        // The connection is open as far as the client knows, so the request
        // fails at the write, not at the closed check.
        let (_reader_alive, closed) = watch::channel(false);
        let client = Client {
            write: Arc::new(Mutex::new(write)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: Arc::new(Mutex::new(1)),
            closed,
        };
        assert!(!client.is_closed());

        assert!(client.request("runtime/status", json!({})).await.is_err());
        assert!(client.pending.lock().await.is_empty(), "the waiter must be removed");
    }

    /// A reader task that ends without marking the connection closed (it
    /// panicked) still counts as closed, so `is_closed` and `closed` agree and
    /// the main loop cannot spin between them.
    #[tokio::test]
    async fn a_vanished_reader_counts_as_closed() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let (reader, closed) = watch::channel(false);
        let client = Client {
            write: Arc::new(Mutex::new(write)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: Arc::new(Mutex::new(1)),
            closed,
        };
        assert!(!client.is_closed());
        drop(reader);
        assert!(client.is_closed());
        client.closed().await;
    }

    /// A request abandoned before the runtime answers (Ctrl-C during a turn or
    /// a command) leaves no waiter behind either.
    #[tokio::test]
    async fn an_abandoned_request_removes_its_waiter() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (client, _incoming) = Client::over(client_side);
        let mut yields = 0;
        tokio::select! {
            biased;
            _ = client.request("runtime/status", json!({})) => panic!("the fake runtime never answers"),
            _ = async { while yields < 10 { yields += 1; tokio::task::yield_now().await } } => {}
        }
        assert!(client.pending.lock().await.is_empty(), "the waiter must be removed");
    }

    /// Drive the real dispatcher, not JSON accessors beside it.
    ///
    /// The earlier version of this test read `msg["id"]` and asserted things
    /// about the value. That passes whether or not `dispatch` handles a string
    /// id, so it could not have caught the defect it was written for: the
    /// runtime ids its own requests `p1`, `p2`, reading them as integers
    /// dropped every approval, and the turn hung with no diagnostic.
    #[tokio::test]
    async fn dispatch_routes_an_approval_whose_id_is_a_string() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (tx, mut rx) = mpsc::channel(4);

        let msg = json!({
            "jsonrpc": "2.0", "id": "p1", "method": "approval",
            "params": {"commandId": "bash", "title": "Run Bash Command"}
        });
        dispatch(msg, &pending, &write, &tx, &watch::channel(false).1).await;

        match rx.try_recv() {
            Ok(Incoming::Approval { params, respond }) => {
                assert_eq!(params.get("commandId").and_then(Value::as_str), Some("bash"));
                let _ = respond.send(Verdict::deny("test"));
            }
            other => panic!("a string-id approval must reach the main loop, got {:?}",
                            other.is_ok()),
        }
    }

    /// A numeric id belongs to one of our own requests, not the server's.
    #[tokio::test]
    async fn dispatch_resolves_our_own_numeric_response() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);

        let (sender, receiver) = oneshot::channel();
        pending.lock().await.insert(7, sender);

        dispatch(
            json!({"jsonrpc":"2.0","id":7,"result":{"ok":true}}),
            &pending,
            &write,
            &tx,
            &watch::channel(false).1,
        )
        .await;

        let resolved = receiver.await.expect("the waiter must be resolved");
        assert_eq!(resolved.unwrap().get("ok").and_then(Value::as_bool), Some(true));
    }

    /// A notification carries no id and must not be taken for either.
    #[tokio::test]
    async fn dispatch_forwards_a_stream_notification() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (tx, mut rx) = mpsc::channel(4);

        let msg = json!({"jsonrpc":"2.0","method":"stream","params":{"t":"delta","text":"hi"}});
        dispatch(msg, &pending, &write, &tx, &watch::channel(false).1).await;

        match rx.try_recv() {
            Ok(Incoming::Stream { frame: StreamFrame::Delta { text }, turn_id: None }) => {
                assert_eq!(text, "hi")
            }
            _ => panic!("a stream notification must reach the main loop"),
        }
    }

    #[tokio::test]
    async fn dispatch_keeps_the_turn_id_a_frame_carries() {
        let (client_side, _server_side) = tokio::net::UnixStream::pair().unwrap();
        let (_read, write) = client_side.into_split();
        let write = Arc::new(Mutex::new(write));
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (tx, mut rx) = mpsc::channel(4);
        let msg = json!({"jsonrpc":"2.0","method":"stream","params":{"t":"delta","text":"hi","turnId":"old"}});
        dispatch(msg, &pending, &write, &tx, &watch::channel(false).1).await;
        let Ok(Incoming::Stream { turn_id, .. }) = rx.try_recv() else { panic!("stream") };
        assert!(!for_turn(turn_id.as_deref(), "current"));
        assert!(for_turn(turn_id.as_deref(), "old"));
        assert!(for_turn(None, "current"), "an untagged frame is from an older runtime");
    }
}

/// Answer a server-initiated request. Write failures are reported rather than
/// swallowed: an unanswered approval leaves the runtime blocked with no
/// diagnostic at either end, which is the hardest failure of this protocol to
/// diagnose from the outside.
///
/// Nothing is written once the connection has ended. An approval is answered
/// only on the connection that raised it, and a closed one has no runtime
/// left to answer; the REPL then reconnects on a new connection, which never
/// sees this answer.
async fn answer_approval(
    write: &Arc<Mutex<OwnedWriteHalf>>,
    closed: &watch::Receiver<bool>,
    id: Value,
    verdict: Verdict,
) {
    if *closed.borrow() {
        return;
    }
    let frame = json!({"jsonrpc":"2.0","id":id,"result":verdict});
    let Ok(mut line) = serde_json::to_vec(&frame) else {
        eprintln!("approval answer could not be encoded; the runtime is still waiting");
        return;
    };
    line.push(b'\n');
    let mut w = write.lock().await;
    if let Err(err) = w.write_all(&line).await {
        eprintln!("approval answer could not be sent: {err}");
        return;
    }
    if let Err(err) = w.flush().await {
        eprintln!("approval answer could not be flushed: {err}");
    }
}

async fn dispatch(
    msg: Value,
    pending: &Pending,
    write: &Arc<Mutex<OwnedWriteHalf>>,
    tx: &mpsc::Sender<Incoming>,
    closed: &watch::Receiver<bool>,
) {
    let method = msg.get("method").and_then(Value::as_str);
    // JSON-RPC ids may be strings or numbers. Ours are numbers, but the
    // runtime numbers its own requests `p1`, `p2`, … — reading the id as an
    // integer silently dropped every approval request, leaving the runtime
    // waiting on an answer that never came and the turn hung mid-tool.
    let id = msg.get("id").filter(|value| !value.is_null());

    match (method, id) {
        // A response to something we asked. Our own ids are numbers, so a
        // non-numeric id here is not ours.
        (None, Some(id)) => {
            let Some(id) = id.as_i64() else { return };
            if let Some(sender) = pending.lock().await.remove(&id) {
                let outcome = match msg.get("error") {
                    Some(err) => Err(err
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("request failed")
                        .to_string()),
                    None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = sender.send(outcome);
            }
        }
        // A notification from the server.
        (Some("stream"), None) => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let turn_id = params.get("turnId").and_then(Value::as_str).map(str::to_owned);
            if let Ok(frame) = serde_json::from_value::<StreamFrame>(params) {
                let _ = tx.send(Incoming::Stream { frame, turn_id }).await;
            }
        }
        // A request from the server that we must answer. The id is echoed
        // back verbatim, whatever its JSON type.
        (Some("approval"), Some(id)) => {
            let id = id.clone();
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let (respond, answer) = oneshot::channel();
            let write = Arc::clone(write);
            // Waiting for the operator's answer HERE would stall the only
            // reader of the socket: a runtime that disconnected mid-approval
            // would go unnoticed, and outstanding requests would never fail.
            // Wait for it on its own task so the reader keeps reading.
            if tx.send(Incoming::Approval { params, respond }).await.is_err() {
                // No one is listening for approvals. The runtime is still
                // blocked on an answer, so send a denial rather than nothing.
                answer_approval(&write, closed, id, Verdict::deny("client has no approver")).await;
                return;
            }
            let closed = closed.clone();
            tokio::spawn(async move {
                // Fail closed: a dropped responder is not consent. A responder
                // dropped because the runtime disconnected is not answered at
                // all; `answer_approval` writes nothing on a closed connection.
                let verdict = answer
                    .await
                    .unwrap_or_else(|_| Verdict::deny("client did not answer"));
                answer_approval(&write, &closed, id, verdict).await;
            });
        }
        _ => {}
    }
}

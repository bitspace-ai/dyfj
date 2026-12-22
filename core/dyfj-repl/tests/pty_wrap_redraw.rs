#![cfg(unix)]
//! Real-PTY regression tests for `dyfj-repl` line wrapping, backspacing, and
//! terminal-width updates while a prompt is open (`BIT-1069`), and for what a
//! turn's tool activity leaves in scrollback (`BIT-1095`).

use serde_json::{Value, json};
use std::ffi::CStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixListener;
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

struct VtScreen {
    cols: usize,
    rows: usize,
    grid: Vec<Vec<char>>,
    scrollback: Vec<String>,
    row: usize,
    col: usize,
    pending_wrap: bool,
    esc: Vec<u8>,
    in_esc: bool,
    utf8: Vec<u8>,
}

impl VtScreen {
    fn new(cols: usize, rows: usize) -> Self {
        Self {
            cols,
            rows,
            grid: vec![vec![' '; cols]; rows],
            scrollback: Vec::new(),
            row: 0,
            col: 0,
            pending_wrap: false,
            esc: Vec::new(),
            in_esc: false,
            utf8: Vec::new(),
        }
    }

    fn resize(&mut self, new_cols: usize, new_rows: usize) {
        self.cols = new_cols;
        self.rows = new_rows;
        self.grid.resize(new_rows, vec![' '; new_cols]);
        for line in &mut self.grid {
            line.resize(new_cols, ' ');
        }
        self.row = self.row.min(new_rows.saturating_sub(1));
        self.col = self.col.min(new_cols.saturating_sub(1));
        self.pending_wrap = false;
    }

    fn newline(&mut self) {
        self.pending_wrap = false;
        if self.row + 1 < self.rows {
            self.row += 1;
        } else {
            self.scrollback.push(row_text(&self.grid[0]));
            self.grid.remove(0);
            self.grid.push(vec![' '; self.cols]);
        }
    }

    fn put_char(&mut self, ch: char) {
        if self.pending_wrap {
            self.col = 0;
            self.newline();
        }
        self.grid[self.row][self.col] = ch;
        if self.col + 1 == self.cols {
            self.pending_wrap = true;
        } else {
            self.col += 1;
        }
    }

    fn apply_csi(&mut self, seq: &[u8]) {
        let Some(&cmd) = seq.last() else { return };
        let params = std::str::from_utf8(&seq[..seq.len() - 1]).unwrap_or("");
        let count = || params.parse::<usize>().ok().filter(|&n| n > 0).unwrap_or(1);
        match cmd {
            b'K' => {
                self.pending_wrap = false;
                for c in self.col..self.cols {
                    self.grid[self.row][c] = ' ';
                }
            }
            b'A' => {
                self.pending_wrap = false;
                self.row = self.row.saturating_sub(count());
            }
            b'B' => {
                self.pending_wrap = false;
                self.row = (self.row + count()).min(self.rows - 1);
            }
            b'C' => {
                self.pending_wrap = false;
                self.col = (self.col + count()).min(self.cols - 1);
            }
            b'D' => {
                self.pending_wrap = false;
                self.col = self.col.saturating_sub(count());
            }
            b'm' | b'h' | b'l' => {}
            _ => {}
        }
    }

    fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            if self.in_esc {
                self.esc.push(b);
                if self.esc.len() == 1 {
                    if b != b'[' {
                        self.in_esc = false;
                        self.esc.clear();
                    }
                    continue;
                }
                if (0x40..=0x7e).contains(&b) {
                    let seq = self.esc[1..].to_vec();
                    self.in_esc = false;
                    self.esc.clear();
                    self.apply_csi(&seq);
                }
                continue;
            }
            match b {
                0x1b => {
                    self.in_esc = true;
                    self.esc.clear();
                }
                b'\r' => {
                    self.pending_wrap = false;
                    self.col = 0;
                }
                b'\n' => self.newline(),
                0x00..=0x1f | 0x7f => {}
                _ => {
                    self.utf8.push(b);
                    if let Ok(s) = std::str::from_utf8(&self.utf8) {
                        let chars: Vec<char> = s.chars().collect();
                        self.utf8.clear();
                        for ch in chars {
                            self.put_char(ch);
                        }
                    } else if self.utf8.len() >= 4 {
                        self.utf8.clear();
                    }
                }
            }
        }
    }

    fn screen_lines(&self) -> Vec<String> {
        self.grid.iter().map(|r| row_text(r)).collect()
    }

    fn all_lines(&self) -> Vec<String> {
        self.scrollback.iter().cloned().chain(self.screen_lines()).collect()
    }

    fn prompt_count(&self) -> usize {
        self.all_lines().iter().filter(|l| l.contains("dyfj ❯")).count()
    }
}

fn row_text(row: &[char]) -> String {
    row.iter().collect::<String>().trim_end().to_string()
}

fn open_pty(cols: u16, rows: u16) -> (OwnedFd, OwnedFd) {
    // SAFETY: Standard POSIX PTY allocation on newly opened descriptors.
    unsafe {
        let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
        assert!(master >= 0, "posix_openpt failed");
        assert_eq!(libc::grantpt(master), 0, "grantpt failed");
        assert_eq!(libc::unlockpt(master), 0, "unlockpt failed");
        let name = libc::ptsname(master);
        assert!(!name.is_null(), "ptsname failed");
        let slave = libc::open(name, libc::O_RDWR | libc::O_NOCTTY);
        assert!(slave >= 0, "open({}) failed", CStr::from_ptr(name).to_string_lossy());
        let ws = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
        assert_eq!(libc::ioctl(slave, libc::TIOCSWINSZ, &ws), 0, "TIOCSWINSZ failed");
        (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave))
    }
}

fn set_nonblocking(fd: RawFd) {
    // SAFETY: fcntl F_GETFL/F_SETFL on an open descriptor we own.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        assert!(flags >= 0, "F_GETFL failed");
        assert_eq!(libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK), 0, "F_SETFL failed");
    }
}

struct PtyRepl {
    master: OwnedFd,
    child: Child,
    socket: PathBuf,
    stop_server: Arc<AtomicBool>,
    vt: VtScreen,
}

impl PtyRepl {
    fn spawn(cols: u16, rows: u16) -> Self {
        Self::spawn_with(cols, rows, &[], Vec::new())
    }

    /// `spawn` with extra environment, and a runtime that streams `frames`
    /// (the `params` of each `stream` notification) before it answers a turn.
    fn spawn_with(cols: u16, rows: u16, env: &[(&str, &str)], frames: Vec<Value>) -> Self {
        let socket = std::env::temp_dir().join(format!("dyfj-pty-{}.sock", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket).expect("bind fake runtime socket");
        let stop_server = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop_server);
        thread::spawn(move || {
            let Ok((stream, _)) = listener.accept() else { return };
            let mut writer = stream.try_clone().expect("clone stream");
            let reader = BufReader::new(stream);
            for line in reader.lines() {
                if stop_flag.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(line) = line else { break };
                let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                let id = msg.get("id").cloned().unwrap_or(Value::Null);
                if msg.get("method").and_then(Value::as_str) == Some("turn") {
                    for params in &frames {
                        let mut params = params.clone();
                        params["turnId"] = msg["params"]["turnId"].clone();
                        let note = json!({"jsonrpc": "2.0", "method": "stream", "params": params});
                        if writeln!(writer, "{note}").is_err() {
                            return;
                        }
                    }
                }
                let result = match msg.get("method").and_then(Value::as_str) {
                    Some("runtime/status") => json!({"pid": 1, "activeModel": "test", "models": []}),
                    Some("models/list") => json!({"models": []}),
                    _ => json!({}),
                };
                let reply = json!({"jsonrpc": "2.0", "id": id, "result": result});
                if writeln!(writer, "{reply}").is_err() {
                    break;
                }
                let _ = writer.flush();
            }
        });

        let (master, slave) = open_pty(cols, rows);
        set_nonblocking(master.as_raw_fd());
        let slave_in = slave.try_clone().expect("clone slave stdin");
        let slave_out = slave.try_clone().expect("clone slave stdout");
        let slave_err = slave;

        let mut cmd = Command::new(env!("CARGO_BIN_EXE_dyfj-repl"));
        cmd.env("DYFJ_SOCKET", &socket)
            .env("TERM", "xterm-256color")
            .env_remove("NO_COLOR")
            .env_remove("DYFJ_ACTIVITY")
            .envs(env.iter().copied())
            .stdin(Stdio::from(slave_in))
            .stdout(Stdio::from(slave_out))
            .stderr(Stdio::from(slave_err));
        // SAFETY: `setsid` is async-signal-safe and gives the child its own
        // session without touching the parent test runner's controlling tty.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        let child = cmd.spawn().expect("spawn dyfj-repl");

        let mut repl = Self {
            master,
            child,
            socket,
            stop_server,
            vt: VtScreen::new(cols as usize, rows as usize),
        };
        repl.wait_for_prompt();
        repl
    }

    fn drain(&mut self, idle: Duration, max_wait: Duration) {
        let start = Instant::now();
        let mut last_read = Instant::now();
        let mut buf = [0u8; 4096];
        let mut file = unsafe { std::fs::File::from_raw_fd(libc::dup(self.master.as_raw_fd())) };
        loop {
            match file.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    self.vt.feed(&buf[..n]);
                    last_read = Instant::now();
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    if last_read.elapsed() >= idle || start.elapsed() >= max_wait {
                        break;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    }

    fn wait_for_prompt(&mut self) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            self.drain(Duration::from_millis(30), Duration::from_millis(100));
            if self.vt.prompt_count() >= 1 {
                return;
            }
        }
        panic!("timed out waiting for initial prompt; screen: {:?}", self.vt.screen_lines());
    }

    fn send_bytes(&mut self, bytes: &[u8]) {
        // SAFETY: writing to our open PTY master fd.
        let written = unsafe {
            libc::write(self.master.as_raw_fd(), bytes.as_ptr().cast(), bytes.len())
        };
        assert_eq!(written, bytes.len() as isize, "short PTY write");
        self.drain(Duration::from_millis(20), Duration::from_millis(120));
    }

    fn type_chars(&mut self, text: &str) {
        for ch in text.chars() {
            let mut buf = [0u8; 4];
            let encoded = ch.encode_utf8(&mut buf);
            self.send_bytes(encoded.as_bytes());
        }
    }

    /// Submit one line and wait for the prompt that follows its output.
    /// Returns the lines printed between the two prompts.
    fn submit(&mut self, line: &str) -> Vec<String> {
        let before = self.vt.prompt_count();
        self.type_chars(line);
        self.send_bytes(b"\r");
        let deadline = Instant::now() + Duration::from_secs(5);
        while self.vt.prompt_count() <= before {
            assert!(Instant::now() < deadline, "no prompt after {line:?}: {:#?}", self.vt.all_lines());
            self.drain(Duration::from_millis(30), Duration::from_millis(100));
        }
        let lines = self.vt.all_lines();
        let prompts: Vec<usize> =
            (0..lines.len()).filter(|&i| lines[i].contains("dyfj ❯")).collect();
        lines[prompts[before - 1] + 1..prompts[before]].to_vec()
    }

    fn backspace(&mut self, count: usize) {
        for _ in 0..count {
            self.send_bytes(&[0x7f]);
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        // SAFETY: TIOCSWINSZ on PTY master and SIGWINCH to the child process.
        unsafe {
            let ws = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
            assert_eq!(libc::ioctl(self.master.as_raw_fd(), libc::TIOCSWINSZ, &ws), 0);
            assert_eq!(libc::kill(self.child.id() as libc::pid_t, libc::SIGWINCH), 0);
        }
        self.vt.resize(cols as usize, rows as usize);
        self.drain(Duration::from_millis(60), Duration::from_millis(250));
    }
}

impl Drop for PtyRepl {
    fn drop(&mut self) {
        self.stop_server.store(true, Ordering::Relaxed);
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.socket);
    }
}

fn active_draft_lines(vt: &VtScreen) -> Vec<String> {
    let lines = vt.screen_lines();
    let start = lines.iter().rposition(|l| l.starts_with("dyfj ❯ ")).expect("prompt on screen");
    lines[start..].iter().take_while(|l| !l.is_empty()).cloned().collect()
}

#[test]
fn fixed_width_ordinary_and_friction_drafts_wrap_and_backspace_cleanly() {
    let mut repl = PtyRepl::spawn(40, 10);

    // Ordinary prompt spanning 3 wrapped rows at 40 cols (prompt is 7 cols).
    let ordinary = "The quick brown fox jumps over the lazy dog and keeps typing past two wraps";
    repl.type_chars(ordinary);
    assert_eq!(repl.vt.prompt_count(), 1, "ordinary wrap duplicated prompt: {:?}", repl.vt.all_lines());
    assert_eq!(active_draft_lines(&repl.vt).concat(), format!("dyfj ❯ {ordinary}"));
    let expected_col = (7 + ordinary.len()) % 40;
    assert_eq!(repl.vt.col, expected_col, "cursor col after ordinary wrap");

    // Backspace back across both wrap boundaries into row 0.
    repl.backspace(ordinary.len() - 9);
    assert_eq!(repl.vt.prompt_count(), 1, "backspace duplicated prompt: {:?}", repl.vt.all_lines());
    assert_eq!(active_draft_lines(&repl.vt), vec![format!("dyfj ❯ {}", &ordinary[..9])]);
    assert_eq!(repl.vt.col, 7 + 9, "cursor col after backspacing to row 0");

    // Clear line and verify a long `/friction` draft across multiple wraps.
    repl.send_bytes(&[0x03]);
    let friction = "/friction REPL input redraw scrambles lines after reaching the right terminal margin";
    repl.type_chars(friction);
    let prompt_lines: Vec<_> = repl.vt.all_lines().into_iter().filter(|l| l.contains("dyfj ❯")).collect();
    // One cleared prompt from Ctrl-C + one active `/friction` prompt.
    assert_eq!(prompt_lines.len(), 2, "unexpected prompt copies during /friction: {prompt_lines:?}");
    assert_eq!(active_draft_lines(&repl.vt).concat(), format!("dyfj ❯ {friction}"));
    assert_eq!(repl.vt.col, (7 + friction.len()) % 40);

    repl.backspace(40);
    let trimmed = &friction[..friction.len() - 40];
    assert_eq!(active_draft_lines(&repl.vt).concat(), format!("dyfj ❯ {}", trimmed.trim_end()));
    assert_eq!(repl.vt.col, (7 + trimmed.len()) % 40);
}

#[test]
fn terminal_resize_while_prompt_is_open_updates_wrap_width_without_duplicating_prompt() {
    let mut repl = PtyRepl::spawn(80, 24);

    // Narrow the terminal while the prompt is open — simulates splitting a pane
    // or resizing the window before typing.
    repl.resize(40, 24);

    let draft = "/friction typing past forty columns after a resize must wrap cleanly without scrolling";
    repl.type_chars(draft);

    assert_eq!(
        repl.vt.prompt_count(),
        1,
        "resizing while prompt is open left stale wrap width and duplicated the prompt:\n{:#?}",
        repl.vt.all_lines()
    );
    assert_eq!(
        repl.vt.scrollback.iter().filter(|l| l.contains("dyfj ❯")).count(),
        0,
        "prompt lines leaked into scrollback: {:?}",
        repl.vt.scrollback
    );
    assert_eq!(active_draft_lines(&repl.vt).concat(), format!("dyfj ❯ {draft}"));
    assert_eq!(repl.vt.col, (7 + draft.len()) % 40, "cursor col must track the resized 40-col width");

    // Backspace across the 40-column wrap boundary and verify cursor & draft stay aligned.
    repl.backspace(50);
    let trimmed = &draft[..draft.len() - 50];
    assert_eq!(repl.vt.prompt_count(), 1, "backspace after resize duplicated prompt");
    assert_eq!(active_draft_lines(&repl.vt).concat(), format!("dyfj ❯ {}", trimmed.trim_end()));
    assert_eq!(repl.vt.col, (7 + trimmed.len()) % 40);
}

#[test]
fn mid_draft_resize_updates_wrap_width_for_subsequent_typing() {
    let mut repl = PtyRepl::spawn(80, 24);

    // Type a single-row draft at 80 columns, then narrow to 40 columns mid-draft.
    let before = "typing before the pane narrows past forty columns";
    repl.type_chars(before);
    repl.resize(40, 24);

    let prompts_after_resize = repl.vt.prompt_count();
    let after = " and continuing across another wrap boundary cleanly";
    repl.type_chars(after);

    assert_eq!(
        repl.vt.prompt_count(),
        prompts_after_resize,
        "subsequent typing after a mid-draft resize kept duplicating the prompt:\n{:#?}",
        repl.vt.all_lines()
    );
    let full = format!("{before}{after}");
    assert_eq!(active_draft_lines(&repl.vt).concat(), format!("dyfj ❯ {full}"));
    assert_eq!(repl.vt.col, (7 + full.len()) % 40);
}

fn event(event: Value) -> Value {
    json!({"t": "event", "event": event})
}

fn agent_call(id: &str, title: &str, status: &str, extra: Value) -> Value {
    let mut frame = json!({"type": "agentProgress", "kind": "tool_call", "toolCallId": id,
        "title": title, "status": status});
    for (key, value) in extra.as_object().expect("an object") {
        frame[key] = value.clone();
    }
    event(frame)
}

/// One turn with every kind of routine activity, two calls that went wrong,
/// and commentary on either side of a call.
fn busy_turn() -> Vec<Value> {
    vec![
        json!({"t": "delta", "text": "Looking first."}),
        event(json!({"type": "toolStepStarted", "step": 1, "toolCallCount": 2})),
        event(json!({"type": "toolCallStarted", "callId": "n1", "commandId": "read_file", "subject": "a.ts"})),
        event(json!({"type": "toolCallCompleted", "callId": "n1", "commandId": "read_file",
            "subject": "a.ts", "durationMs": 5})),
        event(json!({"type": "toolCallStarted", "callId": "n2", "commandId": "bash", "subject": "npm test"})),
        event(json!({"type": "toolCallCompleted", "callId": "n2", "commandId": "bash",
            "subject": "npm test", "durationMs": 5, "resultStatus": "exit 1"})),
        event(json!({"type": "agentProgress", "kind": "plan",
            "plan": {"steps": [{"content": "Inspect the hooks", "status": "in_progress"}]}})),
        agent_call("e1", "List issues", "in_progress", json!({"input": "list --all", "cwd": "/w"})),
        agent_call("e1", "List issues", "completed", json!({})),
        agent_call("e2", "Edit files", "in_progress", json!({"toolKind": "edit", "fileChanges":
            {"files": [{"path": "src/a.ts", "change": "update", "added": 1, "removed": 1,
                "lines": ["-old text", "+new text"]}]}})),
        agent_call("e2", "Edit files", "completed", json!({})),
        agent_call("e3", "Run checks", "in_progress", json!({})),
        agent_call("e3", "Run checks", "failed", json!({})),
        json!({"t": "delta", "text": "Now I know."}),
        agent_call("e4", "Read notes", "in_progress", json!({})),
        agent_call("e4", "Read notes", "completed", json!({})),
        json!({"t": "delta", "text": "All done."}),
    ]
}

/// What only the live view prints: each is absent from a collapsed turn.
const ROUTINE: [&str; 9] = [
    "step 1: 2 calls",
    "✓ read_file a.ts",
    "plan (external agent)",
    "Inspect the hooks",
    "List issues (external agent)",
    "list --all",
    "Edit files (external agent)",
    "+ new text",
    "▸ Run checks",
];

#[test]
fn a_turn_leaves_only_problems_in_scrollback_and_keeps_the_details() {
    let mut repl = PtyRepl::spawn_with(100, 60, &[], busy_turn());
    let turn = repl.submit("go");
    let shown = turn.join("\n");
    for routine in ROUTINE {
        assert!(!shown.contains(routine), "{routine:?} is routine:\n{shown}");
    }
    assert!(turn.iter().any(|l| l == "  ! bash npm test (5ms) · exit 1"), "{shown}");
    assert!(turn.iter().any(|l| l == "  ✗ Run checks (external agent)"), "{shown}");
    assert!(shown.contains("Now I know.\n\nAll done."), "a hidden call still ends the paragraph:\n{shown}");
    assert!(shown.contains("evidence: 6 calls in 1 step: 4 ok"), "{shown}");
    assert!(shown.contains("/evidence full"), "{shown}");

    let plain = repl.submit("/evidence").join("\n");
    assert!(plain.contains("✓ List issues (external agent)"), "{plain}");
    assert!(!plain.contains("list --all"), "{plain}");

    let full = repl.submit("/evidence full").join("\n");
    for kept in ["✓ read_file a.ts", "✓ List issues (external agent)\n      list --all  [in /w]",
        "      src/a.ts  +1 -1\n        - old text\n        + new text", "      [>] Inspect the hooks"] {
        assert!(full.contains(kept), "{kept:?} must be kept:\n{full}");
    }
}

#[test]
fn activity_on_prints_every_line_again() {
    let mut repl = PtyRepl::spawn_with(100, 90, &[], busy_turn());
    assert!(repl.submit("/activity on").join("\n").contains("activity: on"));
    let shown = repl.submit("go").join("\n");
    for routine in ROUTINE {
        assert!(shown.contains(routine), "{routine:?} must print:\n{shown}");
    }
    assert!(repl.submit("/activity").join("\n").contains("activity: off"), "bare /activity toggles");
    assert!(!repl.submit("go").join("\n").contains("list --all"));
}

#[test]
fn dyfj_activity_on_is_the_default_for_a_new_repl() {
    let mut repl = PtyRepl::spawn_with(100, 90, &[("DYFJ_ACTIVITY", "on")], busy_turn());
    let shown = repl.submit("go").join("\n");
    for routine in ROUTINE {
        assert!(shown.contains(routine), "{routine:?} must print:\n{shown}");
    }
}

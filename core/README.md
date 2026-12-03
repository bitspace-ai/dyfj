# DYFJ Core (Rust)

The Rust substrate for DYFJ. It grows downward as components prove out in the prototype layer and earn their way into the substrate.

A Cargo workspace with two members:

- `dyfj-core` — the schema tracer bullet: a small event read/write library plus a demo binary that round-trips one event through Dolt.
- `dyfj-repl` — the interactive REPL front-end. It owns the terminal and speaks the Workbench UDS protocol as a client, so the agent loop stays in `../prototype/`.

`core/Cargo.toml` is both the workspace root and the `dyfj-core` package, so paths that reference `core/` are unchanged.

## Why Rust here

The strict feedback loop that frustrates human iteration is *positive* feedback for agents. Compile-time correctness, explicit failure modes, and predictable performance matter most where the substrate lives. Layer 0 stance: Rust where its compile/build cycle does not interfere with prototyping; TypeScript stays in `../prototype/` for everything else.

## Build it

You don't need Rust pre-installed if you have [`rustup`](https://rustup.rs/) — `rust-toolchain.toml` will pull the right toolchain automatically.

```sh
cargo build
cargo run
```

`cargo build` builds both members. `cargo run -p dyfj-repl` starts the REPL against a running Workbench runtime, resolving the socket the way the runtime does: `DYFJ_SOCKET`, else `$XDG_RUNTIME_DIR/dyfj/workbench.sock`, else `~/.dyfj/run/workbench.sock`.

The REPL sends the same turn request as the TypeScript client: the chosen model and fast tier, the per-session paid opt-in, and the workspace when a turn starts a new session.

On an interactive terminal when `NO_COLOR` is unset or empty, the REPL separates operator turns from model replies with a dimmed horizontal divider, a bold-green `dyfj ❯ ` prompt, bold operator input (via `rustyline`'s `Highlighter`; approval prompts stay unhighlighted), and dimmed activity, evidence, and receipt lines. Streamed and buffered replies pass through `approval::visible_text` both before parsing and on parser-decoded payloads (dropping `\r` and replacing other literal and entity-decoded control characters except `\n`/`\t` with `U+FFFD`) and then through a block-buffered `pulldown-cmark` renderer (`dyfj-repl/src/markdown.rs` and `markdown_layout.rs`) that flushes at blank lines, ATX headings, and closed code fences (with a 64 KiB buffer ceiling), wraps prose at the terminal width (up to 104 columns, keeping words whole when they fit), lays out GFM pipe tables within the terminal width (up to 140 columns, falling back to wrapped key-value rows when a table has too many columns for the terminal), preserves fenced code blocks verbatim, and turns allowlisted `http(s)://`, `mailto:`, and single-slash POSIX path links into OSC-8 terminal links on color TTYs (falling back to bounded `label (target)` text for non-OSC-8 targets while omitting `javascript:`, `data:`, and `vbscript:`). When stdout or stderr is not a terminal, or `NO_COLOR` is set and non-empty, the added SGR/OSC-8 styling and dividers are omitted and the prompt stays plain `dyfj> `; replies are still rendered and wrapped as plain-text Markdown (markers removed, code lines prefixed `│ `).

Flags: `--model <slug>` (else `DYFJ_WORKBENCH_MODEL`, else the runtime's default), `--approve-paid`, `--fast`, `--session <id>` to resume a session (the id or the `workbench-<id>` slug `dyfj sessions` lists; anything else is refused at startup), and `--workspace <dir>` for a new session (else `DYFJ_WORKSPACE`, else the current directory; a resumed session keeps its own). `--add-dir <dir>[:ro]`, repeatable, adds a read-write or read-only root beside the workspace (else `DYFJ_ADD_DIRS`, comma-separated); the roots are sent on every turn, new or resumed, and the posture line and `/session` list them. A resumed session also keeps its model: `--session` reads the model the session last ran on from `sessions/inspect` to check and announce it, and leaves the routing to the runtime, which runs every turn that names no model on the session's recorded one and reports the route as `session_model`; `--model` names another and wins (`DYFJ_WORKBENCH_MODEL` is a default and does not override it). The startup posture line names these choices when they differ from the runtime's defaults, marks a restored model `restored from session`, and says `no recorded model for this session` when a resumed session has none, in which case it runs on the default as before. Every turn ends with a receipt line: model, turn cost, running session cost, input and output tokens, prompt-cache reads and writes when the provider reported them, tool steps, and the route reason. Lines in the turn's receipt text that begin with `WARNING:` (today, the report that an event write was skipped) are printed with that line, sanitized, including when the answer was streamed.

A `--model` the runtime's catalog does not have, or cannot route because it is unpriced, is refused at launch with the available models listed, before the first prompt. A resumed session's recorded model is checked the same way: one that has left the catalog, been deactivated or lost its pricing is refused, with the available models and a pointer to `--model`, never silently replaced. A session whose recorded model cannot be read at startup (`sessions/inspect` fails, or replies without a `model` that is a string or an explicit null, as a runtime too old to report it does), or whose latest completed turn ran on an external-agent runner with no recorded catalog model (`sessions/inspect` reports a `runner`, as for bare `--runner` or older rows without `model_id`), is refused too, unless `--model` names one, rather than resumed on the configured model; `/session switch` refuses both the same way. New catalog-routed external-agent turns (such as `codex-chatgpt/*`) record their catalog `model_id` on `agent_response`, so `sessions/inspect` reports `model` and a bare follow-up runtime turn restores that slug (still refusing if it is later deactivated or removed). A bare interactive `dyfj` starts this REPL when the binary is built (`cargo build --release -p dyfj-repl`); see the root README's "Build the core" for how the launcher picks it. The launcher warns, and prints that build command, when the built binary is older than a file under `dyfj-repl/src`, the workspace `Cargo.toml` files or `Cargo.lock`; it does not build it. When the runtime's code fingerprint (`runtime/status`) has a different content hash from the `prototype/src` of the checkout the launcher names in `DYFJ_PROTOTYPE_ROOT`, a `warning: runtime is behind the working tree` line follows the posture line, at startup and when the posture is shown again after a reconnect; the hash is the one the runtime computes, pinned to the same test vector (`prototype/testing/fixtures/code-fingerprint`).

The REPL survives a runtime restart (`dyfj stop` then `dyfj start`, a crash, a reload). When the connection drops it prints `runtime disconnected; waiting…` once and retries with a backoff that doubles from 100 ms and is capped at 2 s, without a limit, until the runtime is back or the operator leaves: the prompt stays open while it waits, and Ctrl-C, Ctrl-D, `/quit` or `/exit` there quits at once; `/evidence` prints the last turn's record; any other line is refused, not queued. On reconnecting it reads the session back with `sessions/inspect`, prints `runtime reloaded; resumed session <id>` and a posture line from the new runtime, and the next turn names the same session id, as `--session` would. A turn in flight when the connection dropped is reported as `turn interrupted` and is not retried; if it was the session's first turn, the REPL keeps the session id the runtime announced when it opened the session (its `sessionStart` event), so the next turn resumes that session rather than opening another. Between turns the REPL drains what the runtime sends instead of leaving it queued: stream frames from an abandoned turn are discarded rather than shown under the next prompt (and a late one that arrives during a later turn is dropped by its `turnId` tag), and an approval request is denied on the connection that raised it. Left queued, they could fill the client's channel and stall its reader, which would then never see the connection end. An approval question open at the drop is cancelled and never answered: the client writes nothing to a closed connection, and the new connection never sees an answer. The question itself stays on screen, because a terminal read cannot be abandoned; an answer typed into it is reported as not sent, and Ctrl-C there quits while the runtime is down. While it waits, the REPL reads the runtime log named by `DYFJ_RUNTIME_LOG`, which the launcher sets to this socket's autostart log, starting where the log stood at the drop, and prints the last new line containing `error`, with control characters replaced and capped at 200 characters. A log that is missing or unreadable is skipped without a message, and one that was replaced or truncated is read from its start. A runtime started with `dyfj start` in a terminal writes there instead, so the REPL has no log line to show for it. A runtime has to be running when the REPL starts; only an established connection is waited for.

For a session whose latest completed turn ran on an external-agent runner with no recorded catalog model (`sessions/inspect` reports a `runner`), the reconnect notice is `runtime reloaded; resumed session <id>; runner "<runner>" records no model; the next turn uses this REPL's model`. The runner name is sanitized for display. This reconnect check keeps the open REPL's model; the startup refusal described above still applies. If inspection fails or the reply has an unexpected shape, the REPL reports why and prints `runtime reloaded; session <id> could not be read back, and the next turn still names it`.

Under `dyfj dev` (see `prototype/README.md`) the REPL also has a control channel to the supervisor, on the socket descriptor named by `DYFJ_DEV_CONTROL_FD`; a value that is not a socket descriptor is ignored with one line. Messages are JSON objects, one per line, of at most 4096 bytes, each with a known `type`; anything else is dropped. The supervisor sends `reloading` with a reason before it restarts the runtime, which the REPL shows as `runtime reloaded (<reason>)`; when the same change also rebuilds the REPL, the supervisor marks `reloading` with `replaced: true`, so this REPL stays quiet, and starts the new REPL with the reason in `DYFJ_DEV_RELOADED`, which shows one `runtime and REPL reloaded (<reason>); resumed session <id>` line. The supervisor also sends `exit`, which leaves the REPL the way `/quit` does before a rebuilt REPL takes its place. The REPL sends `session` with its session id when the id changes, and `reload` for `/reload`. `/reload` is a command only while the channel is attached; outside `dyfj dev` it is refused locally. An unknown `/word` is also refused locally, not sent as a prompt. `//word` sends `/word` as prompt text (the escape for a slash-prefixed prompt).

Commands are recognised only when typed alone on one line, so a pasted block that contains `/model` stays prompt text, and an unknown `/word` is refused locally:

- `/model [slug] [--approve-paid] [--fast|--no-fast]` lists models grouped by route (unroutable rows marked) or switches to one, refusing unknown and unroutable slugs.
- `/fast [on|off]` toggles the fast speed tier on models that advertise it, checking the runtime's default model when none was chosen.
- `/session`, `/session list`, `/session switch <id>` show the current session, list recent ones, or resume one. A switch routes to the target session's recorded model, or with none recorded to the configured default, never to a model chosen with `/model` for the previous session, and prints the posture; a target whose recorded model is no longer routable, or that cannot be inspected, is not switched to. `/model` inside a session changes the model the next turn runs on, and that turn records it.
- `/friction <blocker|major|minor|paper-cut> [--escaped] <text>` posts a friction entry with the session, model, workspace name (never its path) and last command as context (`friction/post`), answering any approval the runtime asks for the write.
- `/idea mark <label>` and `/idea list` mark and list ideas for the current session.
- `/evidence` lists every tool call of the last turn, when it started and ended (seconds into the turn) and how it ended, as the runtime reported it. It works while the REPL waits for a disconnected runtime.
- `/help` lists them; `/quit`, `/exit` or Ctrl-D leave. Ctrl-C while a read-only command waits on the runtime abandons that command, as it cancels a turn. The two writes wait instead: during `/friction` it denies any approval the post then asks for and waits for the runtime to settle it, so the abandoned write cannot be approved later, and `/idea mark` waits for the runtime to record the idea, so a retry cannot record it twice. `/friction`'s context names the previous slash command only when no turn came between them.

While a turn runs on a terminal, a status line under it says what the turn is waiting on and for how long, redrawn every second: `… waiting on <model> 47s · turn 1m12s · step 3 · 5 calls · Ctrl-C cancels`, `… running bash npm test 2m05s · …`, or `… starting the turn 3s`. When no runtime event has arrived for 30 s and the silence began after the current wait did, it adds `no runtime event for <time>`; during a plain long wait the wait's own clock already is the silence, so the notice is not repeated. It reports the silence and does not call it a stall. The line is drawn on stderr only when stderr is a terminal, never over streamed answer text, and is erased before anything else is written, so it never reaches scrollback; without a terminal the REPL prints `· working…` once instead. Each tool call is one line when it completes: `✓ read_file src/a.ts (5ms)`, naming what it acted on when the runtime sends a `subject` (on a terminal the status line shows a call while it runs; otherwise `→ <tool> <subject>` is printed when it starts). `!` marks a call that ran but whose result reports a problem, with the runtime's `resultStatus`: `! bash npm test (3.2s) · exit 1`, `! read_file missing.txt (5ms) · error: cannot read missing.txt: not found`, `! bash npm test (3.0s) · timed out after 3000ms (killed; …)`, `! bash npm test (2ms) · did not run` (the runner could not start it). Only a `bash` or `git` result's first line is read as an exit status; a file that begins `exit 1` is content. A `bash` or `git` call whose frame carries no `resultStatus`, as an older runtime's (such as one the `dyfj dev` last-good fallback runs) do not, is marked `?` with `exit status not reported`: a non-zero exit would look the same, so it is never shown as `✓`. The runtime treats those as output the model reads, not failed calls, so the model can go on to report success over one; the `!` line is the evidence against that.

Every turn closes with an evidence summary, built from the runtime's tool frames rather than the model's reply, before the receipt line: `· evidence: 4 calls: 2 ok, 2 commands failed (exit 7; timed out after 3000ms) · 39.0s`: a `bash` or `git` call that exited non-zero or timed out counts as a failed command, and another tool's `error:` reply as `reported a problem`. A command with no reported exit status counts as `reported no exit status`, never as ok. Then, when there are any, the files `write_file` and `edit_file` wrote, each `bash` and `git` command with how it exited (or `reported no completion` for one cut short), the calls that reported a problem, failed, were not approved or reported no completion, and `no command reported exit 0 after these writes: <files>` when no command reported exit 0 after a file was written. A later command that did exit 0 is not called a check: the record cannot tell whether it checked the write, so it says nothing either way. Every summary ends `this is the runtime's record of the calls; it does not check the reply's claims`, and a turn that ran no tools says `no tools ran this turn; the reply is the model's own account`. A turn the runtime settles as cancelled adds `turn cancelled` (with `; the reply above was cut short` when text had streamed). `/evidence` prints every call of the last turn, one line each. On the external-agent (ACP) route, when a turn is reconstructed from earlier turns, the REPL prints `· agent session replaced: <phrase>. Sending <N> earlier messages.` (`1 earlier message` when `<N>` is 1, and `, <M> left out.` in place of the final period when `priorMessagesLeftOut` is positive; `reason not reported` for an unrecognized reason code) from `continuityReconstructing` before any `agentProgress` or streamed text of that turn. An identified call first seen running prints `  ▸ <title> (external agent)`, then an indented detail line when available. Input equal to the frame's title after display sanitizing and before cutting is omitted. The detail line shows a differing input with optional `[in <cwd>]`, `[in <cwd>]` alone, or comma-separated `locations`; absent all of these, no detail line is printed. `inputWithheld` instead prints `(input withheld: it matched a credential pattern)`. The REPL sanitizes each displayed field and applies its existing 80-character subject limit (plus an ellipsis when cut), and shows at most three paths. A `✓`/`✗ <title> (external agent)` line marks completion; a call first seen completed prints only that line. Calls pair by `toolCallId`, with title fallback for frames without an ID; ID-less frames retain completion-only scrollback, and the runtime's per-update path for empty, oversized or credential-shaped IDs sends none of `input`, `cwd`, `locations` or `inputWithheld`. For identified calls, the status line names the most recently started running call until it ends, then an earlier running call if one remains, otherwise `runtime working`. The evidence counts those calls with the rest and adds `external agent calls are as the agent reported them`. The runtime's display-only `agentProgress` carries merged `title`, `name`, `status` and optional `toolCallId`/`toolKind` (128-byte bounds), and optional `input`, `cwd`, `locations` (three paths, each value bounded to 240 UTF-8 bytes, with a trailing `…` inside that limit when cut) or `inputWithheld`. It emits first sight and received-title/status changes for identified calls. Before display sanitizing and cutting, the runtime omits a directory equal to the workspace (ignoring trailing slashes) and makes interior paths relative; outside paths, paths equal to the workspace and paths with a `..` component keep their received spelling. Paths are not resolved on the filesystem. Each workspace path followed by `/` is removed from the displayed title before cutting unless the workspace is root or empty after trimming trailing slashes. The displayed title also passes the command-summary credential checks before cutting. The existing raw and terminal-sanitized credential checks plus `historyTextContainsSecretShape` read the full command, directory and every path before workspace shortening or cutting; a match withholds the whole summary, with no scrubbed copy. After scrubbing, titles and names still matching the history credential check become `[withheld]`, and a matching tool kind is omitted. MCP calls have no summary fields. No tool output is carried, progress is not persisted or replayed, and raw thought text stays unrendered. Older clients ignore the new fields and receive the merged title on completion. Other tools (`bash`, `git`) can change files too, which is why the summary names the file tools.

Plan updates use `agentProgress.kind: "plan"` with `plan.steps` containing
only content and status: `pending`, `in_progress` or `completed`. The runtime
considers the first 20 entries, sanitizes content to 160 UTF-8 bytes including
any trailing ellipsis, and counts invalid entries and entries beyond 20 in
`stepsOmitted` (absent at zero). Non-array entries emit nothing. Whole content
passes the command-summary credential checks before cutting; a match becomes
`[withheld]`. A plan identical to the previous plan sent emits no frame.
The Rust REPL prints `  · plan (external agent)`, then `[x]`, `[>]` or
`[ ]` steps and, when supplied, `… N more steps`. Plans leave its running
call and evidence summary unchanged. The TypeScript spinner says `planning…`
and prints no plan lines.

Identified, non-MCP edit calls may carry `fileChanges` once, on the first
otherwise-emitted frame after diff entries are available. No extra frame is
sent solely for these changes. Files are grouped by received path in order,
with up to five displayed paths, each workspace-relative by the locations
rule and bounded to 240 UTF-8 bytes. Each file has `change` (`add`, `delete`
or `update`), `added` and `removed` counts. Updates drop shared leading
and trailing lines from each hunk before counting. At most 40 signed display
lines are sent per call, filled path by path, each sanitized and bounded to
200 UTF-8 bytes including sign and any ellipsis. A final newline does not add
an empty line. `linesOmitted` and `filesOmitted` report positive omissions.
The full path and both full texts of each displayed path's entries pass the
command-summary credential checks before cutting. A matching path is omitted
and counted in `filesOmitted`; a diff whose text matches a credential pattern
shows its path and counts only, with `withheld: true`, never scrubbed text.

Under a running edit's start line, the Rust REPL replaces input details with
the file paths, nonzero `+added -removed` counts, `added, ` or `deleted, `
labels, signed lines, omission counts, and
`(content withheld: it matched a credential pattern)` where applicable.
Every new text field uses the REPL's existing sanitizing and 80-character
subject limit plus an ellipsis; it also limits the arrays to 20 steps,
five files and 40 lines. Numeric counts are read as unsigned integers. A
plan with no renderable steps and no omission count prints nothing. An
update's path line has no suffix when both counts are zero.
A call first seen completed still prints only its completion line. Edit
details arriving on a call's completion frame are not shown.
The TypeScript client prints no file-change lines. Older Rust clients ignore
plans in scrollback and ignore file-change fields; new clients retain the
existing behavior with older runtimes.

These are display-only edit contents, not command output or tool evidence.
The event log, receipt, recorded evidence, agent prompt and capability
advertisement are unchanged; raw thought text stays unrendered, unpersisted
and unreplayed. The maintainer verified the file-change display in an acceptance test
with real agent turns on the `codex-chatgpt` route with adapter 2.5.0.
Plan display is covered by fixture tests only; no plan update from a
real agent has been observed.

On attach with `--session <id>`, and again before each message it sends on that session, the REPL asks the runtime for approvals parked in that session (`approvals/pending`): a turn the runtime started with no client connection waits on its approval requests until an operator answers them through `approvals/answer`, or until a park times out (a denial) or the turn is cancelled. Each is asked with the same approval prompt as a live turn's and the answer is sent with `approvals/answer`; Ctrl-C leaves it parked and sends nothing, to be asked before the next message or on the next attach, and a runtime that refuses the answer (it timed out, or was answered elsewhere) is reported. While an approval waits, or while the runtime-started turn is still running, a prompt typed to that session is refused by the runtime and never reaches the turn. When a dispatched child session parks an approval, a connected coordinator REPL prints one prompt-free notice line (`<label> (child) is waiting for approval: dyfj --session <id>`).

During a turn, `n` at `approve? [y/N]` denies that call. Ctrl-C at that prompt cancels the turn through `turn/cancel` and returns to the prompt. Ctrl-D or a lost terminal denies the call and does not describe it as the operator's decline. A call the runtime reports as `approval_denied` is shown as `⊘ <tool> not approved`. A failed call is shown as `✗ <tool> (<duration>): <reason>` (milliseconds under a second, then seconds), with the one-line reason the runtime sends live (a server's text is shown here, never recorded; withheld when it echoes an argument value; scrubbed and capped, then made terminal-safe and cut at 160 characters here). A turn that ends with no reply after a failed tool step prints the runtime's `WARNING: turn ended after a failed tool call (<tool>: <reason>); the model gave no reply` (`a refused tool call` when the call never ran), which the receipt also records.

The receipt line's `session $…` is the runtime's figure (`cost.sessionUsd`): every paid call the session has recorded, failed and halted turns included, the same figure the session envelope and the runaway-spend halt check. A runtime that sends none gets this REPL's own sum of its completed turns, shown as `repl total $…`.

On an external-agent (ACP) turn, the receipt line prints the runner's model slug or profile, reported session cost or cost basis, agent-reported token usage (`input`, `output`, and `reasoning`) and context-window use (`used`/`size`) when reported, continuity state, whether the native session is new, reused, replaced or unverified, ACP tool-evidence counts, any history-omission summary, and elapsed milliseconds when reported. On a reconstructed turn, the continuity segment adds the projected message and tool-exchange counts (`<n>msg/<m>tool`), followed by `(shortened, <k> left out)` when `priorMessagesLeftOut` is positive.

`cargo run` requires `DATABASE_URL` and a running Dolt SQL server. It inserts one `session_start` event, reads it back, and prints a match result. The ignored integration tests exercise the same live-Dolt path:

```sh
cargo test -- --ignored
```

For DB-free compile/test against the committed `.sqlx/` query cache:

```sh
SQLX_OFFLINE=true cargo test
```

## What's next

The first meaningful commit here has landed (see `../notes/tracer-bullet.md`). Future Rust work should extend from stabilized needs in the prototype, most likely additional event types, batched writes, query helpers, memory access, or policy/permission checks. There is no global port plan; each move is a separate decision.

## Layout

- `Cargo.toml` — crate metadata, edition 2024
- `rust-toolchain.toml` — pins the Rust toolchain channel for reproducibility
- `src/connect.rs` — MySQL connect options. A URL that keeps the default `utf8mb4` charset and does not name a collation still uses `utf8mb4_unicode_ci`, the collation sqlx 0.8 applied for that charset; a URL with another charset gets no collation added
- `src/events.rs` — minimal event read/write API over the canonical Dolt schema
- `src/main.rs` — tracer-bullet demo wrapper
- `tests/` — ignored live-Dolt integration tests

`Cargo.lock` is tracked because DYFJ Project is source-published — anyone cloning gets a known-good resolved dependency tree. `target/` is gitignored.

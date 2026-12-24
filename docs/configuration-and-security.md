# Configuration, Security, and Tool Policy

Detailed configuration reference for hosted inference and spend approvals, the Decision gate (`[decisions]`), egress/spawn/environment limits, configured external MCP tools, workspace profiles (`[[workspaces]]`), and gate tools. See the [root README](../README.md) for overview and decisions.

## Hosted inference (paid approval)

With no configured companion default, a bare turn uses the registry's local
default. The operator can instead configure a hosted companion default or select
a hosted model from `dyfj models`. Paid inference requires approval on a
loopback session: use `--approve-paid`, `/model <slug> --approve-paid`, or the
standing `[paid].approve_paid_default` posture. Once approved, ordinary calls
inside the configured spend limits run without another budget prompt and are
receipted with cost and prompt-cache telemetry; crossing a limit requires one
explicit confirmation that names every limit the call crosses.
Non-loopback callers cannot inherit or assert paid approval and fail closed.

A recorded cost is either what the provider billed or a catalog estimate (the
model row's rates times the metered tokens), and the `events.cost_basis` column
says which. OpenRouter is the one provider that reports its charge per call
(`usage.cost`), so an OpenRouter call records the billed amount whenever the
usage that carried it covers everything received. Every other cost, and an
OpenRouter call that was aborted or whose usage does not cover its output, is a
catalog estimate. The budget envelopes count whichever was recorded. The
terminal receipt line marks an estimate with `~` (`~$0.0123`) and leaves a
billed or zero cost plain. The stored receipt labels both bases explicitly:
`Actual cost: ~$0.012346 (catalog estimate)` or `Actual cost: $0.012346
(billed)`; a zero cost carries no label.

OpenRouter serves a model from several upstreams at different prices, so each
OpenRouter request carries the row's input and output prices as
`provider.max_price`. A request runs on an upstream at or below the catalog
price, or not at all: when no upstream qualifies, the turn fails with
`openrouter: no upstream at or below $<in> / $<out> per M for <model>`. A model
that only one upstream serves at its row's price fails while that upstream is
unavailable. `max_price` has no cache-read field, so cache reads are not capped.

An optional `[openrouter]` table pins the upstream and asks for zero-data
retention. Without it, OpenRouter may route successive turns of one conversation
to different upstreams, which destroys prompt-cache locality:

```toml
[openrouter]
# Upstreams to try, in order: a provider name ("Fireworks") or a full
# OpenRouter endpoint slug ("fireworks/fp8") to pin one endpoint.
upstream_order = ["fireworks/fp8"]
# Whether OpenRouter may fall back to an upstream outside upstream_order.
allow_fallbacks = false
# Ask for a zero-data-retention upstream.
zdr = true

# Per-model overrides, keyed by catalog slug. Each field merges over the
# defaults above, field by field.
[openrouter.models."deepseek/deepseek-v4.1-flash-1214"]
upstream_order = ["parasail/fp8"]
```

Fresh catalogs include DeepSeek V4.1 Flash 1214. Upgrades retain 1017 for
sessions that recorded that model and add 1214 alongside it. Model selection
and per-model overrides use the full slug. To switch a configured 1017 route
to 1214, explicitly update the model and confirm that its selected upstream
is available for 1214.

Each key is optional, and nothing changes when the table is absent (a request
carries only `max_price`). `upstream_order` holds 1 to 16 entries of at most 64
characters each, from `[A-Za-z0-9 ._/-]`, with no leading or trailing
whitespace, no leading or trailing `/`, no `//`, and no slash-separated segment
that is empty or whitespace alone; an explicitly empty list fails the load.
Setting `allow_fallbacks = false` with no effective `upstream_order` fails the
load, because it would forbid every upstream. Malformed keys fail boot.

A pinned endpoint is the reliable way to keep a cache warm: the provider name
alone still lets OpenRouter choose among that provider's variants.

`[context] compression_trigger_tokens` caps when proactive transcript
compression fires:

```toml
[context]
compression_trigger_tokens = 200000
```

The proactive trigger is half the active model's context window; the ceiling
lowers it (the effective trigger is the smaller of the two), so a 1,048,576-token
model can compress at 200K instead of 524K. Unset leaves the half-window trigger
alone. Accepted values are integers from 4096 through 2,000,000
(`DYFJ_CONTEXT_COMPRESSION_TRIGGER_TOKENS`, which wins over the file). The
comparison is against the transcript's `len / 4` token estimate, whose drift
depends on what the transcript holds: dense code or JSON and omitted tool
schemas push real tokens above the estimate, while replay blocks push the
estimate above the real count. Anchoring the trigger on provider-reported
`tokens_input` is deferred. Compression itself is unchanged: it runs on an
on-machine tier-0 model only, persists `context_compressed` before adopting the
summary, and declines when no local model is routable.

`[context] operator_instructions` points native loopback companion turns at one
operator-owned global instructions markdown file:

```toml
[context]
operator_instructions = "~/path/to/operator-instructions.md"
```

When unset, native companion turns behave unchanged. `DYFJ_OPERATOR_INSTRUCTIONS`
overrides the file layer. Values must be an absolute path or start with `~/`
(expanded against `HOME`), at most 4,096 UTF-8 bytes, naming a file (no trailing
slash), with no control characters and no `.` or `..` segments; malformed values
(including empty strings) fail boot loudly with path-free diagnostics.

On each native loopback companion turn (never on non-loopback turns, and not on
`ask` or `next-work` turns), the loader resolves ancestor symlinks via
`realpath` on the parent directory, verifies the canonical parent is an
account-owned directory without group or other write permissions (`mode & 0o022
=== 0`), checks the target leaf with `lstat` (refusing symlinks and non-regular
files) and opens it with `O_NOFOLLOW` where supported, verifies the opened
handle's `(dev, ino)`, regular-file type, ownership and permissions, and
re-verifies the canonical parent after the read. Files are bounded at 65,536
bytes and 16,000 estimated tokens (`len / 4`) and must be non-empty valid UTF-8;
oversized, shared-writable, non-regular, unreadable, or missing files are
refused fail-closed and degrade safely without failing the turn, logging a
path-free warning. Loaded instructions are injected into the trusted system
prompt under `## Operator Instructions` ahead of untrusted Dolt memories and
workspace `AGENTS.md`, and recorded in receipts and context sources as
`operator instructions <config:context.operator_instructions>` without exposing
the host path. Native shared-skills loading is separate and not part of this
setting.

Each hosted provider reads its key from the process environment and fails closed
when absent — Anthropic (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`),
OpenRouter (`OPENROUTER_API_KEY`), Google Gemini (`GEMINI_API_KEY`), and xAI
(`XAI_API_KEY`). Each key is sent only to its provider's own https host, with
redirects refused; a catalog row that pairs one of these providers with any
other base URL fails closed before a request is made. The **pointer** mechanism
keeps secret values off the config file: for a declared secret env var you write
a `[secrets.pointers]` _pointer_ (an `op://` ref, etc.), never the value, and it
is resolved at process start.
(The separate `[secrets.env]` map, below, is a plaintext surface for
_non-secret_ resolver env — do not put a credential there.)

**Recommended: declare secret pointers in `~/.dyfj/config.toml`.** With a
`[secrets]` section, `dyfj start` alone yields a fully capable runtime — the
engine resolves each declared pointer at boot by invoking a vendor-neutral
resolver command, so hosted turns work without a separate wrapper:

```toml
[secrets]
# The resolver command is vendor-neutral: `op read` is one choice; any command
# that prints the secret to stdout works. The pointer is passed as the final arg.
# NOTE: this is a trusted executable, not inert data — the engine grants it
# --allow-run and executes it at boot. See the trust-boundary note below.
command = ["op", "read"]
# The command runs with stdin closed (no terminal prompt) and a timeout that
# SIGKILLs the immediate resolver process, so a stalled/locked resolver degrades
# fail-closed rather than hanging (a descendant it spawned may outlive the kill).
# NOTE: closing stdin does not stop a GUI-integrated manager (e.g. the 1Password
# app) from raising a biometric prompt out-of-band — see session-first below.
# Milliseconds; default 10000.
timeout_ms = 10000

# Pointers keyed by the declared secret env var (only secret-pointer keys are accepted).
[secrets.pointers]
ANTHROPIC_API_KEY  = "op://<vault>/<item>/credential"
OPENAI_API_KEY     = "op://<vault>/<item>/credential"
OPENROUTER_API_KEY = "op://<vault>/<item>/credential"
GEMINI_API_KEY     = "op://<vault>/<item>/credential"
XAI_API_KEY        = "op://<vault>/<item>/credential"
# Also resolvable this way: TYPESAFE_API_KEY, DYFJ_MEMORY_MCP_TOKEN, DOLT_PASSWORD.
```

**`config.toml` is a trust boundary.** `[secrets].command` is trusted executable
configuration, not inert data: the launcher grants that binary `--allow-run`,
the runtime's run policy admits it, and the engine runs it automatically at
boot. A shell or interpreter there
(`["bash", "-c", …]`) runs arbitrary code. So protect `~/.dyfj/config.toml` with
the same care as executable policy — restrictive file permissions, no untrusted
writers. Pointer strings are passed to the command as process arguments, so
vault/item identifiers may be visible to local process inspection (`ps`); that's
metadata, not the secret value — prefer opaque vault/item names if that matters
to you.

**The resolver runs in an isolated environment.** It is spawned with a cleared
environment, receiving only a minimal non-secret base (`PATH`, `HOME`, `USER`,
`XDG_RUNTIME_DIR`), plus `[secrets.env]`, plus whatever you name in
`[secrets].inherit_env`. It does **not** inherit the runtime's other secrets —
provider keys, `DOLT_PASSWORD`, the memory token — so trusting a command to
resolve one pointer does not hand it every credential the runtime holds; a
compromised or misconfigured resolver's blast radius is bounded to what you
forward. If your resolver needs a launch-scope secret to authenticate (e.g. a
service-account token exported into the runtime's environment), forward it by
name: `inherit_env = ["OP_SERVICE_ACCOUNT_TOKEN"]` (declared secret env vars and
`PATH`/`HOME`/linker names are rejected there).

Resolution is presence-only: the boot log reports
`secret <NAME>: resolved | already-set | unavailable (<reason>)` and never
echoes a value, a captured output, or the resolver's path. An already-set env
var wins and its pointer is not consulted, so projecting a key ambiently still
works and overrides the pointer. Blast radius follows the session-first order: a
_non-probe_ pointer's failure leaves only its own provider unavailable, whereas
failure of the _session probe_ (the first pending pointer) also skips every
remaining unresolved pointer for that boot (see below). Either way it fails
closed with a clear message at point of use; local-first inference is
unaffected. Pointers resolve only at boot, so fixing the cause afterwards
(unlocking the vault, or correcting the resolver command or pointer) does not
repair a runtime that started degraded: restart it (`dyfj stop`, then start it
again). Until then `runtime/status` lists each failed pointer as
`unavailableSecrets` (the env var, or the `[secrets.named]` name, and the
reason, never a value), and
`dyfj status` and the Rust REPL's startup lines print them with that advice.

The resolver is **session-first**: the first declared pointer is resolved alone
to warm the resolver command's auth session, then — _only if that probe
succeeds_ — the rest resolve concurrently. If the probe fails (timeout, a
declined unlock, or a bad first pointer), the remaining pointers are skipped
fail-closed, bounded by a single timeout. This is a **best-effort** measure, not
a guarantee the generic command protocol can enforce: for a resolver whose auth
caches after the first unlock, it reduces the interactive unlocks toward one
rather than one per pointer; a resolver that re-authenticates per invocation
could still prompt more than once. The hard guarantees are the ones the engine
controls: no unbounded hang, and per-provider fail-closed degradation.

**What "fail-closed on timeout" guarantees — precisely.** It is _result-level_:
on a timeout the engine guarantees the env var is **never set**, so the provider
gets no key and fails closed, and it sends `SIGKILL` to the _immediate_ resolver
process. It does **not** reap the resolver's process _tree_ — the resolver is
not started in a process group of its own — so a resolver configured as a **shell wrapper** can
leave a descendant running past the timeout. That descendant **cannot inject
into the runtime**: the env var is never set, and at the timeout the runtime
closes its own ends of the resolver's stdout and stderr pipes, so it holds no
pipe for the descendant and keeps nothing the descendant writes afterwards. It
could still keep a vault session unlocked. **Prefer a direct-binary resolver** — `op read` is a single process with
no descendant tree; a shell-wrapper resolver is responsible for cleaning up its
own children.

**Unattended deployments.** App-biometric unlock is fine for interactive daily
driving, but a headless surface (a launchd agent, a scheduled runner) must never
block on a GUI unlock. For those, use a non-interactive resolver auth — e.g. a
**1Password service account**. Its _token_ is a secret and must not go in the
config file: export it into the runtime's launch environment (prefer a
**keychain-backed** source; a launchd plist's `EnvironmentVariables` stores it
as **plaintext** in that file, weaker and a deliberate last resort; a
shell-profile export is weaker still) and forward it to the resolver by name
with **`inherit_env = ["OP_SERVICE_ACCOUNT_TOKEN"]`** — the resolver runs with a
cleared environment, so it only receives what you forward. Any _non-secret_
resolver knobs (an account name, a `--flag`, a non-interactive toggle) go in
`[secrets.env]`, a **plaintext** surface (declared secret env vars are rejected
there; keep other credentials out of it too — the engine can't know an arbitrary
name is secret). With a service-account token the resolver authenticates
non-interactively — it never touches the desktop app, so there is no biometric
prompt to raise — and a missing or revoked token fails fast → fail-closed. (The
engine itself only closes stdin and bounds the wait with a timeout; whether an
out-of-band GUI prompt appears, and whether a spawned descendant survives the
kill, depend on the resolver you configure — a non-interactive auth like a
service account is what actually avoids the prompt.)

**Alternative: project the key ambiently at process start**, without a
`[secrets]` section:

```sh
ANTHROPIC_API_KEY="op://<vault>/<item>/credential" \
  op run -- dyfj start
```

## Host-side remote git (`[remote_git]`)

`remote_git` (`ls-remote`, `fetch` and [per-call approved push](codex-tool-bridge.md#push-approval)
over SSH) runs on the host for loopback turns
with a resolved, anchored workspace root. Set `ssh_auth_sock` in the `[remote_git]` table
to the path of a persistent SSH agent socket. See the example in
[`config.example.toml`](../prototype/config.example.toml).

`DYFJ_REMOTE_GIT_SSH_AUTH_SOCK` overrides the file layer. The path must be
absolute or start with `~/`. After expansion against `HOME`,
the limit is 107 UTF-8 bytes on Linux and 103 elsewhere. Control characters,
`.` or `..` segments and trailing slashes are invalid. Malformed values,
including an empty environment override, fail boot without echoing the
configured socket value.

An ambient `SSH_AUTH_SOCK` is never read: a pane's socket is per-session and
dies with the pane, and the runtime does not forward it. The socket must be a
live Unix socket when a call runs, so start a persistent agent (for example
one started at login) before calling the tool. Without a configured socket,
Workbench forwards no agent socket and ssh uses the non-agent authentication
allowed by the host ssh configuration. The tool probes the socket with a
500 ms connection timeout before approval and again before execution. A path that is
missing, stale, a file or a directory fails the call (and its precheck) with a
message naming the setting, never echoing the path, and the tool never falls
back to an ambient agent. Only the `remote_git` child process tree receives
the configured socket path through `SSH_AUTH_SOCK`. Codex, its ACP process,
and the `bash` and local `git` tool children do not receive it.

## Decision gate (`[decisions]`)

Workbench has a provider-neutral seam for a **decision gate**: a
non-generative decision model that answers typed questions about a bounded state
packet with calibrated numbers, rather than generating text
(`prototype/src/contract/decision.ts`). A question is a `predicate` (a
probability that a statement holds), a `choice` (one of named alternatives with
per-choice probabilities) or a `score` (a position on a rubric, fractional
positions allowed). Answer payloads are intended to contain criteria keys and
numbers; the types do not enforce those value constraints. Provider-reported
`confidence` is for observability only; callers must not use it to gate a
decision. With `mode = "shadow"` the engine evaluates the configured hook
points and records the outcomes; shadow mode never changes a turn.

`prototype/src/config/decisions-config.ts` parses the section:

```toml
[decisions]
# "off" (default) | "shadow". Shadow evaluates the enabled hooks and records
# the outcomes; neither mode changes routing or turn behavior.
mode = "shadow"
# The only backend the table accepts today.
provider = "typesafe-jev"
# Model identifier passed to the backend. Default "jev-latest".
model = "jev-latest"
# Per-call timeout in milliseconds, an integer from 250 through 10000.
timeout_ms = 3000
# UTF-8 byte ceiling for the state packet, an integer from 1024 through 32768.
max_state_bytes = 16384
# Optional shared ceiling in USD per turn. Omit for uncapped shadow calls.
turn_limit_usd = 0.01
# Hook points the gate is asked at, from "pre_turn" and "post_tool". At most
# two entries, counted before duplicates collapse.
hooks = ["pre_turn", "post_tool"]
```

An absent `[decisions]` table leaves the setting null, and a null or
`mode = "off"` section builds no gate: no evaluation runs and no
`decision_evaluated` event is written. A `mode = "shadow"` section with at
least one enabled hook composes the TypeSafe backend at boot and evaluates the
enabled hook points on companion turns. The static provider host and
environment grants apply regardless of table presence or mode. Every key
is optional within a present table. An unknown key, a mode
outside `off` and `shadow`, an unsupported provider, an empty or over-long
model, a `timeout_ms` or `max_state_bytes` outside its range, or a hook name
that is not `pre_turn` or `post_tool` fails the config load loudly. A non-table
value, including a TOML date/time scalar, also fails the load. `hooks`
accepts at most two input entries, and that bound is applied before duplicates
collapse: `["post_tool", "post_tool"]` loads and collapses to one hook, while a
list of three entries fails the load even if two of them repeat. A hook repeated
within the bound collapses to one, and the returned hooks use the contract's
fixed order (`pre_turn`, then `post_tool`) whatever order the file lists.

The schema has the `decision_evaluated` event type with its store builder
(`schema/migrations/033_events_decision_evaluated.sql`). On companion turns,
`pre_turn` runs after the transcript loads and `post_tool` runs after each
tool step's progress is noted. Each hook with enough budget asks its built-in questions
in one call and records the outcome as a `decision_evaluated` event. The
packet carries the active model, transcript token figures, bounded prompt
and conversation prefixes, and tool-call and failure metadata. Tool messages,
assistant messages that declare tool calls, and pinned compression summaries
contribute roles only. The packet shrinks optional fields before serialization
to stay within `max_state_bytes` as valid JSON, then hashes the JSON it sends.

Both hooks share `turn_limit_usd`, a finite nonnegative amount. Zero skips
all evaluations. Before dispatch the engine reserves $0.002752512 for the
[default Jev request limit](https://docs.typesafe.ai/models) of 64k tokens
(65,536 at the standard $0.042 per million). The adapter does not enable
long context. A smaller remaining allowance silently skips the hook, with
no prompt or evaluation event. The receipt counts skipped hooks and
warns when a positive limit cannot cover even one request.

Packet preparation precedes reservation. A missing credential or an invalid
request rejected locally releases the reservation. Other gate errors,
including timeouts, and missing or zero usage retain it for the rest of the
turn. Positive usage returned by the gate replaces the reservation at
standard rates before the engine checks whether the answers match.

The receipt shows estimated shadow cost and any outstanding reservation
separately. Main model totals and turn, session and daily budget checks
exclude shadow calls, so their cost cannot trigger a budget prompt.
The ceiling resets each turn and assumes the documented request limit
and standard price. If a charge exceeds the reservation, the receipt
flags it and the engine skips further hooks for that turn when a limit
is configured. The charge already incurred can exceed the limit.

Packet preparation and backend failures are recorded by error class and
the turn continues. The event has no packet digest or byte count if packet
preparation failed. Hook evaluation adds latency while the turn waits for
the outcome. The turn's routing and tool decisions never use the answers.
The backend receives caller cancellation, and a cancelled evaluation
does not produce a decision event.

The backend's credential is a declared secret pointer, `TYPESAFE_API_KEY`
(`CONFIG_SCHEMA` in `prototype/src/config/schema.ts`). A `[secrets.pointers]`
entry stores a pointer resolved at boot; startup environment values can also
supply plaintext. The `[decisions]` table has no credential-value field. `api.typesafe.ai:443` is a static `provider`
entry in the runtime's shared network policy (`prototype/src/config/runtime-policy.ts`,
`RUNTIME_NET_GRANT_TABLE`) - the same allowlist that already carries the other
provider hosts. The grant is additive and policy-wide: it adds one host to the
set the runtime may reach, and it creates no per-provider or per-feature
endpoint boundary. The adapter below is what sends to that host, and to no
other.

In shadow mode `[decisions]` sends the packet to TypeSafe. The current
prompt and ordinary user or assistant text may still contain sensitive
information, including text copied or quoted from earlier tool output.
TypeSafe's service terms govern retention.

### TypeSafe Jev adapter

`prototype/src/providers/decisions/` holds the one backend behind that contract.
`createTypeSafeJevGate(config, io)` returns a `DecisionGate` that sends the
state packet and the typed questions to TypeSafe's System One endpoint and maps
the answers back. It sits under L2 `providers/` because it is a provider
adapter, not a new layer.

Egress is pinned in code, not configuration. The endpoint is a constant,
`POST https://api.typesafe.ai/v1/systemone`, and the factory takes no base URL,
so no table, catalog row or operator key can send a credential or a state packet
anywhere else. The key is read from `TYPESAFE_API_KEY` through the `Env` port
and trimmed - leading and trailing whitespace removed - before use, so a stray
newline or indent from a resolver or `.env` file cannot turn the header into an
invalid value the platform rejects opaquely; when what remains is empty the gate
fails with a typed error naming the variable and sends nothing. Each request
carries `redirect: "error"`, so a redirect is refused rather than followed.

One deadline, `timeout_ms`, bounds the whole call, not just the wait for
response headers: this is a shadow call on a small budget, and a backend that
sends headers and then stalls its body would otherwise park the caller. That
holds for a non-2xx body too: the error body is read first and the deadline and
the caller's signal are checked after it, because the shared error-body reader
reports a cut read as truncation rather than rethrowing the abort. The deadline
is joined to the caller's signal, and the join is undone when the call settles:
a caller signal is one object for a whole turn or session, so a listener left
behind would accumulate on it once per evaluation and hold each settled call's
controller alive.

A caller abort settles as the shared `ProviderRequestAbortedError` wherever it
lands - before the call, while the headers are pending, after them, or during
the body read - and a deadline that fires settles as the shared
`ProviderUnreachableError` with reason `timeout`. One cause, one class:
`ProviderRequestAbortedError` is an `Error` carrying the caller's own reason as
its cause, not a `DomainError`, and every other failure below is a
`DomainError`.

The two response paths read their bodies differently, and the difference is the
point. A 2xx body is a JSON document that has to parse, so it is read to a
256 KiB cap and refused one byte past it rather than truncated: a cut document
cannot be parsed, and a truncated one read as a short one would be worse. A
non-2xx body is diagnostic text the shared classifier matches and never relays,
so it goes through the shared truncating reader, which keeps its own bound and
reports a cut read as truncation. A body read that fails on the way - a reset
mid-stream, a broken stream - is classified by the same shared helper the model
adapters use, not as this backend's shape failure.

Request mapping is direct: a `predicate` question becomes a wire `noul`
question, a `choice` a wire `choice`, a `score` a wire `score`, and the `state`
packet goes as the wire `state`. A predicate's `criteria` stays optional.

A question the wire cannot carry is refused before the request body exists, as
the typed request error rather than the response one, because the fault is the
caller's input and not the backend's answer: a `choice` whose `criteria` names
no alternative (the answer names one of those keys and reports a probability
for each, so an empty map leaves nothing to answer), a `score` whose rubric
names no level (a score is a position through `criteria.length - 1`, so an
empty rubric leaves no position to report), and a `score` rubric that repeats a
level. A request that asks no question at all is refused the same way: the
questions map is the whole content of a paid call. One bad question refuses the
whole request, so nothing is paid for it. Each message names the condition and
quotes no caller-supplied text, and a one-alternative `choice` or a one-level
rubric is valid input that is sent.

The questions and answers maps are built from own keys, so a question keyed
`"__proto__"` - an own property of a `JSON.parse` result - travels as an entry
rather than replacing the map's prototype and disappearing from the wire body.

Response validation is strict, and every failure is a typed error whose message
names the condition and carries no part of the body:

- every requested key must be answered, with the wire type its question asked
  for;
- a `noul` answer's `noul` must be a finite number in `[0, 1]`, and maps to a
  contract `predicate` answer's `probability`;
- a `choice` answer's `choice` must be one of the requested criteria keys, and
  its `probabilities` must cover exactly those keys, each in `[0, 1]`;
- a `score` must be a finite number from `0` through `criteria.length - 1`,
  0-indexed over the rubric, fractional values included: a five-level rubric
  accepts `1.43` and `2.67` and refuses `-0.1` and `4.1`;
- a `score` answer's optional `probabilities` map, when present, must be keyed
  by the rubric level's decimal 0-based index (`"0"` through
  `String(criteria.length - 1)`) and must report every level, zero-probability
  ones included; a missing level, a non-index key or a value outside `[0, 1]`
  is refused. An absent map stays absent, which is not the same answer as a map
  of zeros.

A refusal names the offending value by position, never by a caller-supplied
criteria key: `a choice probability at position 0`, not
`probabilities.<the caller's key>`. A key is arbitrary caller text, and this
adapter's messages are treated as safe by construction wherever they cross the
wire.

The wire keys a score answer's per-level `probabilities` by rubric index and
echoes the same index-to-label mapping in `legend`, and the contract keys
`score.probabilities` the same way, so that map carries through unchanged
without a name mapping. An answer that carries none leaves the field absent.
The score and the reported `confidence` are carried, and `confidence` stays
observability only, as the contract requires. A score question's rubric levels
must be distinct: two indices naming the same level would leave a caller that
maps indices back to labels with a collision, and the adapter does not spend a
call to find that out.

The response's `model` identifier is carried only when it is at most 256
characters and shaped like a model name: a letter or digit first, then letters,
digits and `-`, `_`, `.`, `:`, `/`, `+`. The 256 characters are the bound the
configuration already places on a configured identifier. Anything else,
including whitespace, a control character or markup, leaves the configured
identifier in place; the identifier is not matched against the request or the
catalog, only checked for shape and length. It reaches an evaluation and, once
one is recorded, an event row, so a hostile response must not be able to put its
own text there.

Usage preserves the backend's reported output tokens even though output is
billed at $0.00, and computes `costUsd` from input tokens at $0.042 per
million. A reported count must be a non-negative safe integer within
`JEV_MAX_REPORTED_TOKENS`, which is `2^32 - 1`: the ceiling the canonical
schema's `INT UNSIGNED` token columns carry, so a count accepted here fits the
column a recorded evaluation would write it to. An absent, fractional,
negative, unrepresentable or over-ceiling count reads as zero rather than
failing the evaluation or reaching `costUsd` as a figure no arithmetic on it can
be trusted for. A response that names no usable model leaves the configured
identifier in place.

Failures are classified as the model adapters classify them: authentication,
rate limited, redirected, unreachable (this call's deadline included), and an
unclassified non-2xx reported by its status code and the size of the body it
read. Alongside those are the shape failure only this backend produces and the
request the adapter refuses to send. All of these are `DomainError`s, so a
shadow caller can record a class and continue instead of relaying a foreign
message; a caller's own cancellation is the exception above.

Migration 033 permits `decision_evaluated` in `events.event_type`. The schema requires a non-NULL
`resource` and allows NULL `content`. The `decisionEvaluatedEvent` builder
requires both fields at compile time. By convention the producer puts the hook
point in `resource`, the backend in `provider` and `api`, and the model in
`model_id`. A success carries usage and duration. A failure leaves those
figures NULL and carries a classified `provider_error_class`. By convention
the producer excludes raw prompts, transcripts and unredacted tool results
from `content`. When judging a permission request, it may include the
`policy_decision`'s `requestId` as `decisionId`. It omits that link for a
`pre_turn` or `post_tool` evaluation that judges a turn.

The adapter's tests run against the scripted `HttpTransport` fake, `MapEnv` and
`ManualClock`, and never reach the network. The response fixtures carry one
observed response - a live call with synthetic text made by the maintainer,
against the same synthetic state and questions the test sends - and every field
name in them is one that response carried: a per-key `answers` map typed
`noul` / `choice` / `score`, `confidence` on the choice and score answers, by
level index a `legend` and per-level `probabilities` on the score answer, and
`usage.input_tokens` / `usage.output_tokens`. The backend reported itself as
`jev-1.14.0`; the configured identifier stays `jev-latest`, which is what a
response naming no model leaves in place.

## Egress, spawn and environment limits

The runtime's network, process and environment limits are enforced by the
product at its own seams. One
policy (`prototype/src/config/runtime-policy.ts`) holds the static lists and
composes the operator's entries from `config.toml` and the environment: the
`[[mcp.servers]]` hosts, `DYFJ_MEMORY_MCP_URL`, `[network] allow`, the system
nameservers, the Dolt endpoint, `DYFJ_NODE_PATH` and `[secrets].command`.
Its static net and run entries are tagged tables, each entry with the role it
is granted for. The same composition also builds an effective role policy
(`prototype/src/config/effective-policy*.ts`): a versioned, frozen description
with a digest, a check that a session stays inside its run envelope, and pure
Kubernetes and Linux compilers for its filesystem, network and process groups
that refuse, listing every offender, the unsupported conditions they check.
Natively, nothing reads or enforces the effective policy yet. The one place it
is enforced is the opt-in contained Linux target described below.
`dyfj start` builds the runtime's environment from that policy, and the engine
composes the same policy at boot and checks it in code:

- **HTTP.** Every request goes through one guarded fetch: provider calls,
  external MCP discovery and calls (through the MCP SDK's `fetch` option),
  memory recall and the web tools' direct document fetch. A request whose
  `host:port` is not in the policy is refused before it is sent, and each
  redirect hop is checked again. The refusal names only the `host:port`:
  `network egress to "127.0.0.1:1234" refused: the host is not in the
  runtime's network policy. To allow it, add it to [network] allow in
  ~/.dyfj/config.toml …`.
- **Dolt.** The database pool refuses any host or port other than the
  configured `DOLT_HOST` and `DOLT_PORT`, and that endpoint is also a network
  policy entry, so a non-default endpoint is granted to the runtime as well.
  The control socket is the configured path.
- **Processes.** Every child process goes through one guarded spawn: the
  `bash` and `git` tools and their `/bin/kill` stopper, the secrets resolver,
  the ACP agent with its signaler and process-group probe, and the CLI's start
  of the runtime. A binary outside the run list is refused before anything
  starts. A command matches an entry exactly, or is the same file once both
  are resolved (an absolute path through `realpath`, a bare name through PATH);
  a relative path such as `./tool` is always refused.
- **Environment.** `dyfj start` starts the runtime with an explicit
  environment: exactly the policy's names (the profile's list plus
  `[secrets].inherit_env`), the runtime-platform variables `TMPDIR`, `TMP`
  and `TEMP`, and `DYFJ_SOCKET` set to the socket the client resolved.
  Nothing else is inherited. The launcher reads
  `prototype/.env` itself, filling only names the ambient environment leaves
  unset, and starts the runtime without `--env-file`, so a `.env` name outside
  the policy never reaches it. To build that environment, the CLI may read
  every variable in its own environment.

**The runtime runs as plain `node`, without Node's permission model.** These
seams are the limits that matter, and Node's `--permission` cannot take their
place: it grants network, child-process and worker access only whole, with no
host, binary or variable list, and the runtime needs all three. And Node
writes a process's permission flags into the `NODE_OPTIONS` of every process
it starts, through `bash` too, with no way for the caller to opt out, so a
sandboxed runtime would sandbox every Node descendant: the ACP fixture and
Codex agents, and any `node` or `npm` a tool runs in the operator's workspace,
which could then load no native addon. For the same reason `dyfj start` and
autostart's background start run the client as plain `node`. The client's
other routes (the REPL, `exec`, `status`, the launcher's parse check and
probe) start no process and run under
`node --permission --allow-fs-read=* --allow-net`: they read their sources,
`.env` and config.toml, connect to the control socket, and write nothing.

**Accepted risks.** The seams govern the product's own calls. A compromised
dependency could open its own connection, start its own process, or read and
write files, and the web tools' DNS preflight queries the nameservers in
`/etc/resolv.conf` directly, without a guard (those nameservers are policy
entries). The planned follow-up for all of these is an OS-level sandbox that
scopes the runtime's own process (its network, processes and files) without
reaching into the Node processes it starts.

**Tool sandbox (`srt`).** On macOS (Seatbelt) and Linux (`bubblewrap` with
seccomp), Workbench wraps `bash`, `git`, and file-write calls through
Anthropic's `@anthropic-ai/sandbox-runtime` (`srt`), scoped to the session's
launch workspace root (`--workspace <path>`). Dispatched child sessions can
target a linked worktree only when `[dispatch] roots` in `~/.dyfj/config.toml`
includes the directory containing those worktrees. Writes stay inside the
workspace, `srt`'s scratch directory, and `~/.npm/_logs`, with credential paths
and `~/.dyfj` read-denied and GitHub domains always network-denied:

- **Main checkout (`gitDir === commonDir`):**
  - On **macOS (Seatbelt)**, sandboxed `git add` and `git commit` work out of
    the box (through native `git`, the Codex-bridged `git` tool, and sandboxed
    `bash`) while keeping host-execution, pointer, and shared-integrity paths
    under `.git` write-denied (with Seatbelt move-blocking): `.git/config`,
    `.git/config.worktree`, `.git/commondir`, `.git/gitdir`, `.git/hooks`,
    `.git/info`, `.git/objects/pack`, `.git/objects/info`, `.git/packed-refs`,
    `.git/shallow`, `.git/worktrees`, `.git/refs/remotes`, `.git/refs/tags`,
    and `.git/refs/replace`. _Stated residuals:_ because `srt`'s `denyWrite`
    overrides `allowWrite`, a main checkout cannot deny `.git/refs/heads` while
    allowing only the checked-out branch, so a sandboxed command in a macOS
    main checkout can modify other local branch refs under `.git/refs/heads/*`
    and `HEAD`; it can also write `.git/refs/notes/*`, and in repositories
    using `extensions.refStorage=reftable` (where refs live under
    `.git/reftable/`), the `refs/remotes`, `refs/tags`, and `refs/replace` path
    denies do not apply.
  - On **Linux (`bubblewrap`)**, the entire `.git` directory stays write-denied
    in a main checkout (read-only `git status`, `diff`, and `log` work, while
    sandboxed `git add` and `git commit` fail closed with a clear message):
    `bwrap` blocks absent `denyWrite` targets via placeholder bind mounts that
    break `git`'s own reads of `.git/commondir` and absent `.git/packed-refs`.
- **Linked worktree (`gitDir !== commonDir`):** automatically receives tighter
  isolation - writes are granted only to the worktree's own metadata, loose
  objects in the shared object store, and the single checked-out branch's ref,
  lock file, and reflog, while other branches, other worktrees, and the shared
  config/hooks/info and pointer files stay write-denied.
- **Publish layout check:** `publish` verifies that the layout is a trusted
  linked worktree or main checkout whose shared `config`, `config.worktree`,
  `hooks`, and `info`, as well as `commondir` and `gitdir` under the
  checkout's git directory, are write-denied (satisfied by both the macOS
  targeted deny list and Linux whole-`.git` denial) and whose shared config
  carries no `include` or `includeIf`.

**The contained Linux target (opt-in, attended).** An OrbStack isolated
machine (`prototype/sandbox/linux/`) enforces the effective policy below the
seams. There is no Mac file sharing, SSH agent forwarding or Mac-command
integration. The runtime, the executor and the agent CLIs each run as their own
uid in a bubblewrap sandbox, with a Landlock floor and a per-uid firewall
compiled from the policy. The policy's filesystem, network and process
groups are enforced, with two exceptions:
- **Git metadata:** the plan refuses git-metadata protection rather than drop
  it, and the target's envelopes do not ask for it.
- **The executable list:** only the runtime's list is enforced, and only for
  direct `execve`. The executor and the CLIs execute from their roots by
  design, recorded as execute scope `roots`. The
`dyfj-sandbox` launcher (`core/dyfj-sandbox`) starts the runtime and sets
`DYFJ_EXECUTOR_SOCKET`. With that set, the `bash` and `git` tools hand each
command to a fresh executor sandbox: no network, no secrets,
and writes that persist only in the workspace (besides private scratch). A transport failure is reported, never answered
with a local spawn. Killing the runtime kills its executors. Approval is
unchanged. The residuals are stated in that directory's README:
- every machine shares one VM kernel;
- the Landlock execute floor covers direct `execve` only, so a readable binary
  still runs through the dynamic loader;
- provider egress is filtered by resolved address set rather than hostname, so
  a CDN's neighbours are reachable;
- the CLIs' own shells and model logins stay in the CLI role.

Native runs on the Mac are not contained by it.

**Working in the contained target.** The operator's `dyfj-l8 work <repo>
<branch>` seeds a fresh run from a Mac branch, streamed in as a git bundle
(`sandbox/linux/l8-seed.sh`). It asks whether to grant that run's envelope,
and attaches the Workbench REPL to the run's runtime in the operator's
terminal (`sandbox/linux/l8-work.sh`). `dyfj-l8 export` reads the run's new
commits and applies them to a new local branch on the Mac, with hooks off.
It never pushes. The Mac side of export is `prototype/scripts/sandbox-export.ts`:

```sh
node prototype/scripts/sandbox-export.ts --base <seed commit> --plans /etc/dyfj/l8/runs/<run> --out <file.mbox>
node prototype/scripts/sandbox-export.ts status --plans /etc/dyfj/l8/runs/<run>
```

`--plans` names a work run's plan directory; without it, export reads the
machine's provisioned run. `status` prints the number of uncommitted paths an
export would leave behind. Each run has its own plans and needs its own grant.
The REPL is not sandboxed: it runs as the runtime's uid, outside bubblewrap.
`prototype/sandbox/linux/README.md` has the details and the residuals. The
operator commands themselves live with the operator's private tooling.

**Adding a host: `[network] allow`.** A local model server on a port the
static list does not name (the list covers oMLX on 8000, llama.cpp on 8080,
Ollama on 11434 and MLX-LM on 18080) needs an entry:

```toml
[network]
allow = ["127.0.0.1:1234"]
```

Each entry is exactly `host:port`: the port is required, an IPv6 literal is
bracketed (`[::1]:8080`), and a scheme, path, credentials, wildcard, comma or
whitespace is rejected. Hosts are lowercased and lose a trailing dot. An
invalid entry fails the config load rather than being dropped. Restart the
runtime (`dyfj stop`, then start it again) after changing the list. Only
`config.toml` adds hosts: runtime data such as a model catalog row's
`base_url` never does.

## Configured external MCP tools

The optional [Rex MCP connector](../prototype/mcp/rex/README.md) uses this
interface for scoped session inspection and terminal capture.

The daily-driver runtime can expose an exact allowlist of tools from configured
MCP Streamable HTTP servers. This first client surface pins MCP revision
`2026-07-28`; it does not add stdio servers, OAuth, resources, or prompts. Use
HTTPS endpoints. Cleartext HTTP is accepted only for loopback IP literals, and
URL-embedded credentials are refused; `localhost` is not address-pinned and
therefore still requires HTTPS.

Declare a dedicated bearer credential by logical name under `[secrets.named]`.
The resolver returns that credential to an in-memory map; Workbench does not add
it to the runtime environment. The table accepts at most 64 entries; after one
successful session probe, at most eight follower resolver subprocesses run at
once. Then declare the server and each tool by its exact server-reported name:

```toml
[secrets]
command = ["op", "read"]

[secrets.named]
records_mcp = "op://<vault>/<item>/credential"

[[mcp.servers]]
id = "records"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
minimum_clearance = "loopback"
auth = { type = "bearer", secret = "records_mcp" }
tools = [
  { name = "read_record", effect = "read", approval = "allow" },
  { name = "create_record_comment", effect = "write_external", approval = "ask" },
]
```

The native runner exposes a configured `save_issue` (or legacy `create_issue`)
as the local, create-only `mcp.<server>.create_issue` tool. The binding fixes one team ID and maps exact
model-visible project names to stable project IDs; neither ID is model input:

```toml
[[mcp.servers]]
id = "linear"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
minimum_clearance = "loopback"
auth = { type = "bearer", secret = "linear_mcp" }
tools = [
  { name = "get_issue", effect = "read", approval = "allow" },
  { name = "save_issue", effect = "write_external", approval = "ask" },
]

[mcp.servers.linear_issue_creation]
team_id = "team_stable_id"
projects = { "Synthetic Project" = "project_stable_id" }
```

Both `save_issue` and `create_issue` are reserved across configured MCP servers:
without `linear_issue_creation`, neither is exposed as a generic tool. Configure
exactly one with the binding; neither may be a search/fetch capability. For
`save_issue`, Workbench omits `id` and all update/template fields, selecting the
connector's creation operation. The model cannot supply those fields. A malformed
binding fails configuration, and an upstream
schema that cannot accept `title`, `description`, `team`, `project`, `priority`,
and `relatedTo` with the required types withholds the bounded tool. The creation
projection permits nullable upstream strings by sending only strings, ignores
unselected optional fields, and rejects unsupported constraints on the root or
selected fields. Generic MCP schema handling is unchanged. Boot diagnostics
identify a missing binding, missing discovered tool, or unsupported schema using
fixed reasons without echoing upstream schema content. The local model input
requires `title`, `description`, `project`, and `priority`, with optional
`relatedTo`: titles are 1–200 UTF-16 code units and not whitespace-only,
descriptions are at most 16,000 UTF-16 code units, projects are exact configured
names of 1–200,
priorities are integers 0–4, and `relatedTo` contains at most 10 distinct
uppercase issue identifiers of at most 64 code units. These are Workbench
limits, not claims about Linear's service limits.

Each connector write requires operator approval, including under the operator
permission profile, and the tool is registered only for loopback native-runner
turns. Schema validation runs before approval, with relation count checked before
individual items. Relation distinctness is checked after approval and before any
connector call. Duplicate relations produce a local error without creating an
issue. Workbench injects the configured team and project IDs before the one create
attempt. It does not automatically retry a transport failure. Success requires a
syntactically valid issue identifier plus matching team/project ID evidence in the
connector response. Missing required ID evidence or an invalid issue identifier
makes the outcome indeterminate and requires reconciliation in Linear before
retrying. Malformed or conflicting values in explicit `teamId`, `team_id`,
`projectId`, `project_id`, `team.id`, or `project.id` fields also make the outcome
indeterminate, even when another ID matches. The model receives only the
validated identifier. Durable events keep generic MCP arguments/results redacted
and add only that identifier to the bounded success metadata. This does not add
the tool to bare ACP-backed sessions or add a REPL command or `/idea` workflow.

Start this surface through `dyfj start`; the runtime's network policy admits
the configured hosts. At boot, Workbench discovers the
server tools once and registers only the intersection with the configured
allowlist. A missing credential or failed discovery disables every server that
depends on it without disabling unrelated runtime capabilities. The shared
resolver uses its first pending credential as a session probe; if that probe
fails, later credentials are marked unavailable without spawning, so multiple
configured servers may be withheld. Invalid configuration fails boot.

Boot prints one line per server. For a server it reached, it also prints one
warning per configured tool that will not reach the model, naming the tool and
the reason; an unavailable server's line covers all of its tools. `dyfj status` shows the
same lines (`runtime/status` reports them as `externalMcp`):

```text
external MCP linear: configured tool "create_comment" not offered by the server
external MCP linear: configured tool "get_issue" schema rejected: enum of 65 values exceeds 64
external MCP linear: ready (2 tools, 2026-07-28)
external MCP tavily: ready (0 tools + web_search + web_fetch, 2025-11-25)
```

The tool count covers pass-through `mcp.<server>.<tool>` commands; a server
that backs `web_search` or `web_fetch` lists those after it. Each web command
comes from the first server that offers its mapped tool, so a later server's
mapped tool is named as `not used: web_search comes from <server>`. A schema
rejection names the limit or rule it broke, with counts and JSON Schema type
names only, never other upstream schema content. The sanitizer's limits are
64,000 bytes for the whole schema, 12 levels of nesting, 64 properties per
object and 64 values per enum. There is no separate per-string length limit;
the byte limit bounds every string in the schema.

A nullable scalar property is admitted when its schema uses a `type` array
naming one scalar type and `"null"` (`{"type": ["string","null"]}`) and only
supported sibling keywords. It becomes that scalar type plus a `nullable`
flag in the runtime's schema shape. The provider tool projection, the MCP
call's `toolDefinition` and the Workbench bridge's `tools/list` convert the
flag to a standard `type` union. The SDK's cf-worker validator used in schema
comparison tests ignores the internal flag and treats a string property as
string-only. The installed Node MCP client uses input schemas for header
declarations and validates output schemas; it does not validate call arguments
against `toolDefinition.inputSchema`.

Null type arrays over structured types (`object`, `array`) or multiple
non-null types are rejected. A null type array with a sibling `anyOf` is
also rejected, including schemas the previous sanitizer collapsed to string.
Without a null type array, the legacy `anyOf` handling remains: a node with
no supported `type` of its own collapses to `type: "string"`, regardless of
its branches. For example, an `anyOf` of integer and null becomes a string
property. A multi-type array without null also follows that collapse when
it has a sibling `anyOf`; without that sibling, it is rejected.
Inside the runtime, a call may send `null` for a nullable property, and that
null reaches the server as the null the model sent, while every non-null value
is validated against the property's own constraints. A declared `enum` is
exact: an enum that omits null still refuses null even when the property is
nullable.

For this nullable scalar form, discovery preserves `enum` and finite numeric
`minimum` and `maximum` bounds. Other keywords, except the annotations `title`,
`description`, `default`, `examples`, `deprecated`, `readOnly`, `writeOnly` and
`$comment`, cause rejection instead of being dropped. This includes `pattern`
and composition constraints. Annotations are omitted from the runtime shape;
this does not change the existing handling of non-nullable schemas. Output
conversion removes the internal `nullable` keyword for either boolean value.
For command-authored nullable properties with a non-empty `anyOf`, publication
wraps the non-null constraints with a null alternative and keeps any sibling
enum applicable to both alternatives. The property description is retained on
the wrapper.
On nullable properties, conversion omits an empty `anyOf`, which the runtime
ignores, and retains any declared type and enum constraints.

`minimum_clearance = "loopback"` withholds the tools from remote-clearance
turns. `minimum_clearance = "remote"` declares eligibility for both remote and
loopback turns. The current boot integration is the UDS daily-driver runtime. A
read tool can run without a per-call prompt only when its configured approval is
`allow`. Every `write_external` tool must use `ask`, and Workbench still
requires approval when the operator permission profile is active.

Server descriptions and result text are untrusted data. Workbench supplies the
model-facing tool description, caps cumulatively consumed response bodies on a
discovery connection at 4 MiB total and on a tool-call connection at 256 KiB
total before MCP body parsing, retains at most 64 KiB of sanitized discovered
input schema, refuses redirects, and frames returned content as untrusted.
Durable events redact all argument values and the result while retaining bounded
server, tool, revision, and outcome metadata. Use a dedicated, minimally scoped
server credential; the bearer token grants whatever authority the MCP server
assigns to it.

A failed call says why. When the server reports the call failed, the model
gets the server's error text, single-lined, capped at 300 bytes and framed as
untrusted data (for example Linear's `Could not find issue "BIT-99999"`). A
call that throws gets a class line instead of its message: `timed out after
30 s waiting for the server`, `transport error (ECONNRESET)`, `MCP client error
(<SDK code>)`, `MCP protocol error (<code>)`, `network egress refused`, or
`response exceeded the 256 KiB limit`. The operator sees a shorter line, live,
on the REPL's `✗` line. A server's error text is shown there and never
recorded: the runtime log (`[tool-failed] <tool> (<ms> ms): <reason>`), the
failed call's durable event and the stored receipt record `upstream error
(server text not recorded)` instead, because a server can quote an excerpt of
an argument that no check would recognise. A class line for a call that threw
quotes nothing, and is shown and recorded alike. On the live line, when the
server's text echoes any argument value it is withheld too, naming only the
top-level arguments the tool's schema declares (`an argument` otherwise):
`upstream error (text withheld: it echoes argument issueId)`. Otherwise the
line is the text with credential-shaped text scrubbed, single-lined and capped
at 160 bytes. The check reads the first 640 characters, more than the line can
show. It counts a string of eight or more characters anywhere, a shorter
string or a number where it stands as a whole token (bounded by characters
that are not letters or digits), and a cut-off start of a value, three or more
characters long, at the end of those 640 characters; booleans and null never
count. An excerpt or a reformatted argument is not detected, which is why the
live line is all that shows the text. The walk over the arguments is bounded (8
levels, 256 string or number values, and one 1,024-step budget for nodes
visited and keys taken from `for…in`; per-key work in our code stops at the
budget, the engine's own key enumeration for `for…in` is not bounded by it);
past those limits the live line is withheld (`upstream error (text withheld:
arguments too large to check)`). No argument or result payload is logged.

A configured server can also back the native runner's `web_search` and
`web_fetch` tools. Name the upstream tools under `capabilities`; each named tool
must also appear in the server's `tools` allowlist, and at least one of the two
keys is required:

```toml
[[mcp.servers]]
id = "web"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
auth = { type = "bearer", secret = "web_mcp" }
tools = [
  { name = "search", effect = "read", approval = "allow" },
  { name = "fetch", effect = "read", approval = "allow" },
]
capabilities = { search_tool = "search", fetch_tool = "fetch" }
```

The first ready server that declares a discovered search tool supplies
`web_search`, and likewise for `web_fetch`. `web_search` takes a query and an
optional limit (1–10, default 5) and returns bounded snippets, each with a
source ID (`s1`, `s2`, …) when it carries a URL. `web_fetch` takes either an
HTTPS URL or a source ID from the current turn's latest search, refuses any
target it cannot verify as public, and passes the canonical URL to the upstream
fetch tool. A hostname passes only when its A and AAAA lookups both answer
(either may have no records), together they return at least one address, and
none of those is private, loopback or internal; a public IP literal needs no
lookup. The runtime's network policy holds the nameservers in
`/etc/resolv.conf` for these lookups. Per turn, at most 3 searches and 5 fetches run, returned text is capped at 40,000 characters
per fetch and 100,000 per turn, and results are framed as untrusted external
data.

Which models exist, what they cost, and which tier they sit in is registry data,
not code - see the current catalog in `schema/catalog/001_models.sql`. Catalog
pricing and availability rows are operator-curated seed values, not
authoritative provider price sheets. Historical catalog changes are preserved
under `schema/history/`. Repricing or adding a model is a Dolt commit.


## Workspace profiles (`[[workspaces]]`)

One runtime can serve several repositories. The flat sections above (`[gate]`,
`[publish]`, `[sandbox]`, `[dispatch]`, `[workspace] trust_instructions`) stay
the default for every workspace; a `[[workspaces]]` profile overrides just the
sections it declares, for the one repository it names:

```toml
[[workspaces]]
path = "~/projects/dyfj"
trust_instructions = true

[workspaces.gate]
command = ["npm", "test"]
fast_command = ["npm", "run", "test:fast"]
timeout_seconds = 1800

[workspaces.publish]
base_ref = "origin/main"
pre_gate = ["./scripts/pre-gate", "--gate={range}"]
gate = ["./scripts/gate", "--range={range}", "--report={report}"]

[workspaces.sandbox]
allow_domains = ["static.crates.io"]
deny_read = [".example-tool/token"]
require_worktree = true

[workspaces.dispatch]
roots = ["~/projects/dyfj-worktrees"]
```

**The trust boundary is the operator's config file — `~/.dyfj/config.toml`, or
`$DYFJ_ROOT/config.toml` when `DYFJ_ROOT` is set — and only that file.** A
profile is read from the operator's own config; the runtime never reads a
`config.toml`, a `[[workspaces]]` entry, a gate command or an instruction-trust
setting from inside the repository a profile names. A workspace's `AGENTS.md`
stays untrusted unless the operator elevated it — globally, or for that
workspace in this file.

Matching is canonical and most-specific-first: the turn's resolved workspace
root (`realpath`) is compared with each profile's `path` (itself canonicalized,
`~/` expanded), and a workspace under a profiled directory matches it while a
sibling whose name merely shares a prefix does not. Two profiles whose paths
resolve to the same directory fail boot: which one applied would otherwise
depend on file order, and a profile decides what runs. An unknown key in a
profile, or in one of its sections, also fails boot.

Each scoped section is parsed by the same parser as its top-level counterpart,
so a profile cannot accept a value the global section refuses:

- `trust_instructions` — overrides `[workspace] trust_instructions` for this
  workspace. Loopback turns only, exactly as the global setting; a non-loopback
  transport inherits no elevation from any profile.
- `[workspaces.gate]` — that workspace's `gate/start` commands. A profile that
  declares `command` and no `fast_command` has no fast mode: a section is
  replaced whole. A workspace whose profile declares no gate section, and a
  workspace no profile matches, both keep the global `[gate]` when one is
  configured; with no global section such a workspace gets no gate tools at
  all. The runtime owns the gate-run registry whenever the global section or
  any profile declares one, and the turn's own resolved section decides
  whether the tools appear.
- `[workspaces.publish]` — that workspace's publish commands and `base_ref`.
  `base_ref` (default `origin/main`) derives `{range}` as
  `<base_ref>...HEAD`, so a repository whose integration branch is `master`,
  `develop` or `upstream/main` names it instead of the runtime hardcoding
  `origin/main`. `{implementer}` is resolved only when a configured command
  actually names it: a profile whose gate does not pick a reviewer from the
  implementing models starts without resolving one.
- `[workspaces.sandbox]` — additions, never removals. `allow_domains` and
  `deny_read` add to the global `[sandbox]` lists, which add to the built-in list of
  credential paths a sandboxed command may not read; nothing in a profile can
  take a deny away. Because
  `srt` installs `network.allowedDomains` once at `initialize`, a workspace's
  domains are registered per sandboxed command
  (`registerCommandNetworkLists`, under an unguessable per-command id), so one
  workspace's extra hosts never widen another's reach and a configured
  `deniedDomains` entry (GitHub) stays closed.
  `require_worktree = true` write-denies that workspace's main-checkout `.git`
  in the sandbox on every platform, so sandboxed `git add` and `git commit`
  fail closed with a note naming the setting while read-only git still works; a
  linked worktree is unaffected, and other repositories keep their own posture.
- `[workspaces.dispatch]` — that workspace's dispatch `roots`, child width and
  wait bound, in place of the global `[dispatch]`. A coordinator working inside
  one repository starts children only inside that repository's roots.

Two seams widen to the union rather than the profile, and it is worth saying so
plainly. The runtime's spawn and egress policy is composed once at boot, before
any turn names a workspace, so every program a profile declares (its gate and
publish commands) is admitted to the run list at boot, tagged
`workspace-config`; which of them a turn may actually start is still decided by
that turn's own gate or publish policy. The gate-run registry, the publish
ticket registry and the dispatch service are likewise owned by the runtime for
its lifetime, and they exist whenever the global section or any profile
declares that tool — so a configuration with no global `[gate]`, `[publish]` or
`[dispatch]` at all still gets those tools in the workspaces whose profiles
declare them, and nowhere else. Both runtime routes resolve the profile from
the turn's own workspace: the native turn's context stage and the Codex (ACP)
turn's bridge read the same sections, and a Codex turn's instruction trust is
decided from the profile that covers its workspace before the route is chosen,
so neither direction can be bypassed by picking a route. A flat config file
with no `[[workspaces]]` behaves exactly as it did before profiles existed.

## Gate tools

With `[gate]` configured, native and Codex-route sessions receive `gate/start`,
`gate/wait` and `gate/cancel` (bridged as `gate_start`, `gate_wait`, `gate_cancel`).
The configuration is read once at boot from `~/.dyfj/config.toml`:

```toml
[gate]
command = ["npm", "test"]
files_command = ["node", "--test"]
fast_command = ["npm", "run", "test:fast"]
timeout_seconds = 1800
```

`command` is required for the tools to exist. `files_command` and
`fast_command` are optional, with no default argv; each enables its mode.
Commands are argv arrays, never shell
strings. The timeout defaults to 1800 seconds. Malformed keys fail boot.

`gate/start` takes `mode` (`full`, `files` or `fast`). `fast` runs its
configured command without paths. `files` requires a non-empty
`paths` array of existing workspace-relative files; absolute paths, traversal
and symlinks escaping the primary workspace are refused. Every command runs
from the primary workspace root. A start returns a run id immediately; a
second start while that session has an active run is refused with its id.

`files` and `fast` run under srt with the sandbox npm cache and are allowed
without a prompt under `operator` on the local socket
(`policy:allow:sandboxed`); otherwise they ask. Both are absent
when srt is off or missing, and on the isolated executor route:
the executor returns output only after exit and has no cancel operation, so
it cannot support the full log or `gate/cancel`. There is no uncontained
fallback for these modes.

`full` runs workspace code on the runtime's host, outside any sandbox, including
when an isolated executor is configured. It requires a `reason` and asks for
approval every time by default under both `strict` and `operator`. Calls
without an operator on loopback are refused. Host execution is never grantable
for a session unless the operator lists an eligible command in
`[approvals] session_grantable`:

```toml
[approvals]
session_grantable = ["gate/start:full"]
```

Only `gate/start:full` is eligible. `publish/start`, `dispatch/start`,
unsandboxed `bash`, and other entries fail boot with the entry and the eligible
list named. The list is loaded once at boot; when `[approvals]` is present the
runtime prints one line naming the opted-in entries, and otherwise prints no
approval-config line.

The opt-in offers a session grant on the first full prompt; it does not skip
that prompt. Choosing the grant lets this session rerun workspace code on the
host, outside any sandbox, without a further prompt until the session ends,
including after that code changes. The grant matches mode only, never paths
or the reason, lives in memory, and does not transfer to another session.
A grant answered on its prompt records
`policy:allow:operator-approved-opt-in-session-grant`; a later matched call
records `policy:allow:operator-opt-in-session-grant`.

`gate/wait` takes `run` and optional `wait_seconds` (default zero). Waiting is
capped at 30 seconds, reduced on the bridge to at most its tool timeout minus
10 seconds, with zero as the minimum. It returns state (`running`, `passed`,
`failed`, `timed-out`, `cancelled`, `unknown`), mode, paths, exit code, the gate's
`gate-status` line when available, a 16 KiB output tail, and the full log path:
`~/.dyfj/log/gate/<session-id>/<run-id>.log` under the runtime log directory.
This uses the runtime launcher's absolute `HOME` resolution, not `DYFJ_ROOT`.
Log files persist after the run and after a restart; nothing removes or rotates
them automatically. The operator removes them.
The first gate run sets `~/.dyfj`, `~/.dyfj/log` and the gate directories to
owner-only (700) if they are not already; each later run reapplies that mode.
A gate run fails if any of those paths is a symlink. Log files are mode 600.
All srt-sandboxed commands are denied writes under `~/.dyfj`, so they cannot
write to the gate logs.
`gate/cancel` requests a whole-process-group stop; wait for the final state with
`gate/wait`. Both commands run without a prompt and disclose only the calling
session's runs. Timeouts stop the process group. Run records live only in memory;
a restart makes ids unknown. Each session retains at most 64 recent runs. Calls record one
`tool_call` with run metadata; worktree-controlled output stays out of that
event. `tools/list` and `tools/inspect` do not list or inspect the gate tools:
they are bound per session, while those RPCs use a session-independent catalog.

# Testing, Validation, and Aggregate Gate

Detailed reference for local validation commands, the repository aggregate gate (`npm test`), architecture and runtime-neutrality ratchets, sandbox test policy, CodeQL code scanning, and Dependabot updates. See the [root README](../README.md) for overview and engineering posture.

## Validation tasks and aggregate gate

Useful validation tasks:

```sh
npm test                  # repository aggregate gate (full green bar): node scripts/aggregate-test-gate.ts
npm run test:fast         # policy checks, typechecks, unit lane: the same with --fast
npm run test:schema
npm run validate-schema
npm run schema:equivalence    # fresh-install and upgrade paths match
npm run schema:codegen        # regenerate the DDL-derived row types
(cd prototype && npm run test:golden)    # golden characterization suite alone
(cd prototype && npm run test:file -- src/kernel/clock.test.ts)  # named unit test files
```

These diagnostics, examples and helpers are `prototype/package.json` scripts
that run on Node; the model diagnostics and the event check load
`prototype/.env` when it exists. Each one prints its usage with `--help`:

```sh
cd prototype
npm run verify-workbench-events      # one live turn, then check its journal events
npm run model-response-modes         # streamed vs non-streamed, local Ollama
npm run context-size-response        # small vs large context, local Ollama
npm run structured-output            # structured-output modes, local Ollama
npm run structured-output-streaming  # the same, streamed
npm run memory-recall-uat-fixture    # a fixture MCP memory server on loopback
npm run codex-chatgpt-login          # sign the Codex runner home in to ChatGPT
npm run smoke                        # print the Node version
```

Arguments after `--` reach the script, for example
`npm run structured-output -- --model mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit`.

The gate runs on Node (`node scripts/aggregate-test-gate.ts`, decision D32):
it starts each lane as a plain `node`, `cargo` or `dolt` process, from a
cleared environment with only the names it forwards, and holds no per-lane
permission sandbox. Its lanes run unsandboxed as the operator's user, as
product tests do. The TypeScript typecheck is the `typecheck.tsc` lane, over
every file the root `tsconfig.json` includes.

`npm test` first checks the npm install precondition: the root
`node_modules` that npm installed must match the root `package-lock.json`. The
lane compares npm's record of the install (`node_modules/.package-lock.json`)
with the lockfile, package by package and version by version, and checks that
each recorded package still has its `package.json` on disk; for the workspace
member, that is `prototype/package.json`. The `node_modules/dyfj-prototype`
link npm makes to it must be a symlink that resolves to exactly the member
directory the lockfile names, inside the repository, and npm must have
recorded the same target; a link into any other directory fails the lane. A locked optional package may be absent, since npm skips
builds for other platforms. When node_modules is missing or out of date, the
lane fails with `` run `npm ci` at the repository root ``. The lane only
reads: the gate never runs npm. It reports under `test.aggregate` and
also runs in `test:fast`. Then the gate runs a set of deterministic policy
checks, each reported under a stable check id, ahead of the test suites. The
policy checks, the retired-surface scan and the docs-only classification are
written to `node:` builtins and run as `node scripts/<check>.ts`. `subject.resolve` and
`subject.digest` bind the run to one immutable commit: in CI the workflow
supplies the exact commit and release-range base through `DYFJ_GATE_SUBJECT` and
`DYFJ_GATE_RANGE_BASE`, HEAD must match, the commit digest is recomputed from
the object bytes, and a missing or mismatched binding (or a dirty subject tree)
fails closed; a local run without the binding labels those checks explicitly
non-authoritative. `secret.tree` and `public.boundary` scan every tracked file —
tests, binary-looking payloads, and the scanner's own source included; there is
no allowlist and no path exemption — for secret-shaped values and for
operator-identifying material (non-example email addresses, absolute
home-directory paths). A tracked symlink is scanned as its link-target text,
never followed outside the repository. `secret.diff` separately scans what the
release range adds. `diff.whitespace` runs the `git diff --check` equivalent for
the range, `markdown.links` validates changed Markdown structure and
repository-relative links (external reachability is not checked), `shell.parse`
parses changed shell files with `bash -n` and fails closed if the parser is
unavailable, and `dependency.policy` rejects mutable dependency shapes: unpinned
workflow actions, `latest` installer URLs, scripts piped from the network into a
shell, a floating Rust toolchain, and, for each tracked `package.json`, a
dependency that is not an exact version, an `overrides` field (rejected until
a policy for overrides exists), a missing tracked
`package-lock.json`, or a tracked `.npmrc` that does not set
`ignore-scripts=true` and a `min-release-age` of at least 3 days. A workspace
member (`prototype/package.json`, named in the root's `workspaces`) is held to
its workspace root's lockfile and `.npmrc`, because npm installs it from
there; a tracked `.npmrc` or `package-lock.json` beside a member is rejected,
since npm would ignore it, and `workspaces` must list plain relative
directories, with no `.`, `..` or empty segment anywhere in the path. It also
checks `.github/dependabot.yml`: every tracked `package.json` outside a
workspace, and every workspace root, needs an npm update
lane for its directory, that lane must use the `increase` versioning strategy,
and the npm lanes must declare a cooldown of at least 3 days with no
dependency carved out by `include` or `exclude`. The repository runs on Node
alone, so the policy also fails on a tracked manifest or lock file of the
retired runtime at any depth, on a quoted specifier of a scoped package under
the `jsr:` scheme in tracked code or JSON, and on an update lane for that
runtime's ecosystem (`scripts/dependency-policy.ts` names each). `receipt.schema` runs the
`dyfj.assurance.receipt/v1` validator's tests (`scripts/assurance-receipt.ts`),
the fail-closed schema for the public v1 assurance evidence envelope contract.
Every scan diagnostic is value-free — rule id, path, and line only, never the
matched content — and the gate ends with one bounded machine-readable
`gate-status` JSON line listing each check id and result; a required check that
failed, was unavailable, or did not run can never compose into a passing status,
and interruption is reported distinctly from failure. A failing lane does not
stop the gate: every lane still runs, the gate lists each lane that failed
before the `gate-status` line, and it exits with the first failing lane's code;
only an interruption stops it early, and a run it stops reads `interrupted`
even after a failure. The `gate-status` line is
a bounded diagnostic of this run's checks, not an assurance receipt, and
validating the receipt schema generates no receipt. These are pipeline assurance
checks for this repository only: a green gate grants no Workbench runtime
capability and claims no remote review, acceptance testing, or publication —
private gates (disclosure review, independent model review, operator acceptance)
remain outside this repository.

After the policy checks, the gate runs the retired-surface scan, the sandbox
test policy check, the
`arch.imports` module-boundary check, the `runtime.neutral` ratchet, the
`ratchet.base` comparison of the ratchet lists with the merge base, the
`typecheck.tsc` lane, the prototype unit lane (`test.unit`: every
non-integration, non-golden test file, found by walking the tree in
`prototype/scripts/test-files.ts` and run unsandboxed under `node --test`), the
schema unit tests (`schema/validate-schema.test.ts`, `codegen.test.ts` and
`equivalence.test.ts`, which register with `node:test` and run under
`node --test` with the per-file handle check through
`scripts/run-node-test-files.ts`), the local model catalog check
(`schema/model-catalog.test.ts`, run the same way), current and
historical schema checks, `schema.codegen` (the row types in
`prototype/src/store/generated/rows.ts` regenerated from the DDL must match the
committed file) and `schema.equivalence` (`current/` + `catalog/` and
`history/` + `migrations/` must produce the same structure), non-ignored Rust
tests using offline SQLx metadata and
no inherited `DATABASE_URL`, an isolated-Dolt integration lane (every
`*.integration.test.ts`, found by file name, under `node --test`, including
UDS and MCP round trips), and the golden characterization lane
(`test.golden`). The
golden lane starts its own isolated Dolt fixture, a loopback OpenAI-compatible
model server and a loopback Linear MCP server, runs the engine server and the
`dyfj` CLI as child processes, and compares normalized captures (stream frames,
RPC responses, rendered CLI output, and every `events` and `sessions` row a
scenario writes) with the snapshots committed under
`prototype/testing/golden/snapshots/`. The golden suite registers with
`node:test`, so it runs under `node --test` with the per-file handle check and
no permission sandbox. Only an update may write a snapshot: `--update` reaches
the test process as `DYFJ_GOLDEN_UPDATE=1`, and every snapshot write goes
through one function (`prototype/testing/golden/snapshots.ts`) that throws
unless that variable is set. A plain run fails on a missing or changed snapshot
and writes nothing. The harness starts
the engine server and CLI on the `node` running the suite, as the launcher
does: the engine as plain `node`, the CLI under the client's permission flags,
both read from `prototype/src/config/runtime-policy.ts`. Outside Windows, each
lane runs in a process group
of its own, which the gate tears down (TERM, a short grace, then KILL) when the
lane ends or the gate is interrupted, so a test's same-group child processes do
not outlive its lane. Windows has no POSIX process groups, so there the gate
signals only the lane leader and a lane's descendants are not covered. The
three test lanes (`test.unit`, the isolated-Dolt integration lane and
`test.golden`) are also supervised, as `specs/notes/test-supervision-evidence.md`
decides. Each has a deadline (120 s, 900 s and 900 s; `DYFJ_TEST_BOUND_SEC`
overrides all three in whole seconds, up to 2147423): past it the gate tears
the lane down as on an interruption and fails it with a message naming the
deadline. The gate starts each test-lane runner directly as its group's leader,
on Node (`node scripts/run-unit-tests.ts`,
`node scripts/isolated-dolt-integration.ts` and `node testing/golden/run.ts`
under `prototype/`), and hands it a backstop 60 s past that deadline and a lane
token, which an idle same-group token carrier, a `node` child of the runner,
holds on its command line for the whole run. When all of its work is done, the
runner stops its own process group (TERM, then KILL to whatever is left after
2 s), so a same-group descendant does not outlive the lane even if the gate was
killed. The lane helpers exit when their parent dies. The gate hands each
runner its own pid (`DYFJ_LANE_PARENT_PID`), and the runner checks as it
starts, then every 200 ms, that its parent is still that pid; once it is not,
even if the gate died before the runner started, the runner ends the step it
is waiting on and stops its group, as when a test hangs past its backstop. A
runner still running 30 s after either stops its group and exits regardless.
The carrier checks the same way that its parent is still the runner whose pid
names the group, and once it is not, it stops the group itself and exits. If
the group stop cannot list processes (`ps` fails), it does not take the group
for empty: it says so on the lane's output and KILLs the whole group, which
fails the lane. So a gate, or a gate and its runner, killed outright leaves no
lane process behind. The one case this does not cover is a carrier killed
outright as well: its group then holds no token, and a later gate run cannot
recognise it. The
gate records each running test lane's group and token under
`$HOME/.dyfj/run/gate-lanes/`; at its next start it stops a group left behind
by a gate that is no longer running, but only when a live member of that group
still carries the lane token on its command line, so a reused process or group
id is never signalled. The integration lane owns a
temporary Dolt repository and SQL server, with cleanup on normal completion and
handled failure. SIGINT and SIGTERM request cooperative cancellation; the direct
lane process receives SIGTERM followed by a bounded wait and possible SIGKILL.
The Rust tracer test retains its manual-run `.env` loader, but the fixture's
explicit `DATABASE_URL` takes precedence, so the lane does not use the
operator's Dolt database. It requires Node 26, Dolt, and the pinned Rust
toolchain.

Product tests run on `node:test` only (decision D32, `specs/03-testing.md`
§1). Each discovered file goes by its path and content
(`prototype/scripts/test-files.ts`): every file runs under `node --test`, one
process per file, and a file anywhere that calls the retired runtime's test
function or imports `@std/testing/bdd` fails discovery, naming the file. The
files preload a per-file handle check (`prototype/testing/node-handle-check.ts`):
a file that leaves a server, socket, timer or child process live after its
last test fails, with the file and the leaked resource types named, and its
process exits so the run cannot hang. It first waits for the file's own
stdout and stderr to flush, so the runner's in-flight output to its parent is
not reported as a leak, and the exit waits briefly so the runner's report of
the file's tests is not cut off. The check is per file, coarser than a
per-test sanitizer. Each runner fails unless `node` is Node 26, reports an
empty Node subset as `0 files`, and prints a count line for its Node files
(`test.unit node --test: ok | 52 passed | 0 failed | ...`), parsed from the
run's TAP summary, so tests cannot drop from a lane's output unnoticed. `node --test` and its per-file processes
stay in the lane's process group, so the lane deadline and group stop reach a
hung Node test file. Under `node --test`, tests run without a permission
sandbox.

`arch.imports` (`scripts/arch-imports.ts`, reported under `test.aggregate`)
runs on Node (`node scripts/arch-imports.ts`, decision D32) and builds the
module graph of every module under `prototype/src`, `prototype/mcp`,
`prototype/scripts`, and `prototype/diagnostics` itself
(`scripts/arch-imports-graph.ts`): static imports, re-exports, and dynamic
`import()`, with type-only edges (`import type`, `export type`,
`typeof import()`) marked. Each module is parsed by
`scripts/arch-imports-parse.ts`: Node's `module.stripTypeScriptTypes` in strip
mode, which keeps every offset, line and column, then `acorn`, an exact-pinned
root devDependency, as ESTree. What stripping erases in type positions
(type-only imports, import types, string literal types) is read back from the
erased spans with `acorn`'s tokenizer. A relative specifier resolves to the
file it names, extension included; a bare or `node:` specifier is a package
or builtin, not an edge. Every `import()` expression, literal or not, is also
reported on its own, so a dynamic import of a module the same file imports
statically is still seen. It maps each module to the target layer in
`specs/01-architecture.md` §3 (modules not yet moved are mapped by name in
`scripts/arch-layers.json`) and checks import cycles, upward and non-listed
same-layer edges, the `cli/` allow-list, and dynamic local imports, literal or
not. It confines environment access to the declared configuration surface:
`process.env`, and the retired runtime's env object, may be read only in
`prototype/src/config/`
(through its `Env` port) and in the `prototype/scripts/` tooling, a legacy
module mapped into `config` by name gets no exemption, and every `DYFJ_*` key
named anywhere under the lane's roots must be declared in `CONFIG_SCHEMA`. It
also confines the Dolt driver and SQL writes to the store port
(`specs/02-data-layer.md` §2): `mysql2` may be imported only from
`prototype/src/store/`, and a string literal that begins with an SQL write
statement may appear only in the store's journal; the isolated-Dolt test
fixture under `prototype/scripts/` is the one justified exemption from each.
The write rule sees statements written as literals. The `mysql2` confinement
keeps any other SQL inside `store/`, and inside it the readers get only a
handle that runs a single `SELECT`, so only the journal can write. Each
exemption is named, with its justification, in `scripts/arch-layers.json`. A
module that fails to parse, or a local import that does not resolve to a
file or names a module that fails to parse, fails the lane. It runs in ratchet mode: current violations are recorded in
`scripts/arch-imports-baseline.json`, and the lane fails on any violation not in
that baseline and on any baseline entry that no longer occurs, and the
`ratchet.base` lane (below) fails on any baseline entry that is not at the merge
base, with no override, so the baseline can only shrink. An intentional cycle is allowed only by a named entry in
`scripts/arch-cycles.json` (empty today) that lists its exact edges, each of
which must lie inside an import cycle, a justification, and an existing test
file; an entry exempts its edges from the cycle and dynamic-import rules only,
never from layer direction or the `cli/` allow-list. Deep imports that bypass a
`mod.ts`, modules over 600 lines, and functions over 150 lines are reported
without failing. The size limits of `specs/prd/PRD-11-runtime-decomposition.md`
R2 fail the lane: a runtime module (any unit not marked `outside`, so not
`prototype/scripts/` or the diagnostics) over 1,000 lines, or a function in one
over 200 lines, unless `scripts/arch-size-exceptions.json` names it with its
reason and the size it may not exceed. The module limit also covers the Rust
crates: the `.rs` files under `core/` (regular files and symlinks that resolve to
files; symlinked directories below `core/` are skipped) are held to 1,000
lines, skipping any `target/` directory beside a `Cargo.toml`, with no function limit for Rust, and the three REPL modules already over
it are recorded in the same list. An excepted module or function that
grows past its recorded size fails the lane, a recorded size may rise only with
a `growth_reason` the `ratchet.base` lane accepts (below), and an entry for one
back under its limit fails the lane until it is removed (`scripts/arch-imports-size.ts`; its function spans come
from a small best-effort tokenizer, and a function is matched by its file and
reported name). After an intended reduction, regenerate the
baseline with
`node scripts/arch-imports.ts --write-baseline`. The checker's own tests
(`scripts/arch-imports.test.ts`) register with `node:test` and run in the
"Architecture import rules tests" lane through `scripts/run-node-test-files.ts`.

`runtime.neutral` (`scripts/runtime-neutral.ts`, reported under
`test.aggregate`) is the ratchet that kept the move of the TypeScript tier to
Node.js (decision D32) from regressing, and now keeps the retired runtime out.
It counts each whole-word reference to that runtime's global object
(identifier boundaries, comments and strings included) in every git-tracked
`.ts` file, so a member access, an optional chain, an index, a value passed on,
a destructuring and an alias all count, and compares each file's count to `scripts/runtime-neutral-exceptions.json`, one `{path, count, reason}`
entry per file with references. The ratchet is exact. The lane fails on a file
with references and no entry, on a count above its entry, on a count below its
entry (the entry must be lowered in the same change, so a port leaf's drop
shows in its diff), on an entry whose file is gone or has no references, and on
a malformed or duplicate entry. It prints one report line on every run, with
the reference and file counts. No reference remains, so the list is `[]`, and
any new reference fails for want of an entry. The lane and its test are
written to `node:` builtins only. It reads the repository and runs `git`.

`ratchet.base` (`scripts/ratchet-base.ts`, run as `node scripts/ratchet-base.ts`
and reported under `test.aggregate`, in the full gate and `test:fast`; a
docs-only pull-request run skips it, because a Markdown-only change cannot
change any of the lists it reads) checks
the ratchet lists against the merge base, which the lanes above cannot do:
they compare each list with the tree in the same checkout, so on their own a
change could raise an entry together with the code that needs it. It compares
`scripts/runtime-neutral-exceptions.json`, `scripts/arch-size-exceptions.json`
and `scripts/arch-imports-baseline.json` with the same files at the merge base
of HEAD and `DYFJ_GATE_RANGE_BASE`, which CI always binds. Without that binding
it uses the merge base of HEAD and `origin/main`, and says it is the local
fallback; every run prints the base commit and how it was found. An entry of
the first two lists whose `count` or `lines` rose, or that is not at the base,
fails unless it carries a `growth_reason` that is a non-empty string and is new
in this change (it differs from the entry's `growth_reason` at the base); each
accepted growth is printed with its reason, so it is visible to review. Any
arch-imports baseline entry that is not at the base fails, with no override:
the baseline is empty and stays so. When no base can be found (no
`origin/main`, or a shallow clone without the shared history) the lane fails
closed in CI and reports a skip locally.

`typecheck.tsc` (reported under `test.aggregate`) runs `tsc --noEmit` from the
root npm workspace's `typescript` devDependency (7.0.2) with Node's types
(`@types/node` 26.6.11), over the root `tsconfig.json`: `prototype/src`,
`prototype/testing`, `prototype/examples`, `prototype/mcp`,
`prototype/diagnostics`, `prototype/scripts`, `schema/`, `contracts/` and
`scripts/`, with `strict`, `module`/`moduleResolution` `nodenext`,
`verbatimModuleSyntax`, `allowImportingTsExtensions` and
`erasableSyntaxOnly`. The command is
`node node_modules/typescript/bin/tsc --project tsconfig.json` from the
repository root, and it runs in the full gate and in `test:fast`. It is the
gate's only typecheck, over every file the include list names. TypeScript 7 is
the native compiler: the `typescript` package ships its `tsc` binary through
per-platform optional packages (`@typescript/typescript-<os>-<arch>@7.0.2`),
each locked with an integrity hash in the root `package-lock.json`. npm
installs only the one for the running platform (`darwin-arm64` on the macOS
CI runner, `linux-x64` on the Linux one), and with install scripts off it runs
nothing at install time; none of them declares an install script.

Node runs TypeScript by stripping types without transforming code (decision
D32), so `erasableSyntaxOnly` rejects syntax stripping cannot erase: a
constructor parameter property (`public`, `private`, `protected`, `readonly`
or `override` on a constructor parameter), `enum`, `namespace` with values,
and the like, as `TS1294`. `scripts/typecheck-tsc.test.ts` pins that rejection
with a parameter-property fixture. To fix a violation, declare the field in
the class body and assign it in the constructor. This replaces the former
`erasable.syntax` lane.

The Node load probe (`scripts/node-load-probe.ts`) is a manual check, not a
gate lane, until the gate tooling runs on Node. Run it by hand from the
repository root with Node 22.18 or later: `node scripts/node-load-probe.ts`.
It imports each git-tracked non-test module under `prototype/src`,
`prototype/testing` (shared test support) and `contracts/` only, and reports
each one. Test files are those test discovery recognises (`isTestSource` in
`prototype/scripts/test-files.ts`). It resolves npm packages the way Node
does, from the repository root's `node_modules`, which `npm ci` at the root
installs. The golden lane's runner (`prototype/testing/golden/run.ts`) runs
on Node and does nothing when imported, so it loads like any other module.

The same aggregate command runs remotely: a GitHub Actions workflow
(`.github/workflows/gate.yml`) executes `npm test` from a clean checkout
on pull requests and pushes to `main`, with a read-only token, no secrets, and
the subject/range binding described above. It can also be dispatched manually
on any branch (`workflow_dispatch`) with the same token and no secrets; a
manual run has no push or pull-request base, so the caller supplies the
release-range base as the required `range_base` input. Its stable check name, `full-gate`,
is the intended branch-protection required check. On a pull request whose
release range changes Markdown files only (every changed path, deletions
included, ends in `.md`; rename detection is off, so a file renamed to a `.md`
name does not count), the gate runs only the policy lanes — `subject.resolve`,
`subject.digest`, the retired-surface scan, both public-safety tree scans,
`secret.diff`, `diff.whitespace`, `markdown.links`, `shell.parse`,
`dependency.policy` and `receipt.schema` — and the two contract lanes, whose
closure report reads the `closure-claim` markers in the Markdown. The contract
package tests run under `node --test` through the shared Node runner; the
closure-report comparison runs as `node` and writes nothing. It names
every lane it skips before it starts, and its `gate-status` line reads
`"mode":"docs-only"`. The
classification (`scripts/change-scope.ts`, keyed on `GITHUB_EVENT_NAME`) runs
inside the repository-owned command rather than as a workflow path filter, so
both jobs still report a status and the required checks can pass. A push to
`main`, a manual dispatch and every local run keep the full gate, so anything a
docs-only pull request skipped is still checked on `main`. A second job,
`macos-portability`, runs the same command on a macOS runner so process,
filesystem, and runtime portability are observable. The workflow pins its two
third-party actions (checkout and setup-node) by full commit digest (watched
by Dependabot), installs Dolt 2.3.1 from an exact-version release URL — never a `latest` URL,
never a script piped into a shell — and checks each downloaded archive against a
SHA-256 digest committed in the workflow before it is unpacked or executed.
Those digests are repository-owned and never fetched at run time: a checksum
file served by the same origin as the archive proves nothing against an attacker
who controls that origin. The exact-version URL and the reported tool version
remain as secondary evidence, not as the integrity control. Release signatures
are still not verified, and the dependency manifest declares that gap. The Rust
toolchain is installed from the exact pin in `core/rust-toolchain.toml`. Each
job then installs the exact Node release `.node-version` names (26.11.1),
the repository's single Node pin, through the digest-pinned
`actions/setup-node` action, and runs `npm ci` at the repository root before the gate. For Node, the
evidence is that digest pin plus the exact version, not a repository-owned
archive digest.
Workflow-hygiene tests inside the gate assert those properties — including that
every downloaded archive has a committed-digest check between its download and
its unpack — so a drift in the workflow fails the gate itself.
`npm run test:fast` runs every deterministic policy check (including
`arch.imports` and `runtime.neutral`) plus the contract package checks, the `typecheck.tsc` lane and the
`test.unit` lane, reusing the production lane definitions verbatim for quick local
feedback; it is a convenience, not the green bar — `npm test`, locally or
in CI, remains the single full gate. Remote CI is authoritative only for the
public deterministic checks it runs.

The sandbox test policy (`scripts/sandbox-test-policy.ts`, reported under
`test.aggregate`) runs locally and in CI, in both the full and fast gates.
It parses test files and rejects `mkdtemp`/`mkdtempSync` calls rooted at a
literal `/tmp`, including joined paths and local constant references.
Fixture strings and comments are not calls. If a test must create its directory
under `/tmp`, put `// sandbox-test-allow-tmp: <reason>` immediately above the
call. An empty reason does not allow it.

Tests use `node:os` `tmpdir()`: the gate supplies a `TMPDIR` with enough room
for the longest Unix socket suffix. Tests need no `/tmp` fallback.
The check also rejects TCP `listen` calls with a loopback host, a numeric port,
or a `port` option unless an enclosing `test`, `it`, or `describe` has
`{ skip: await loopbackBindSkip() }`, imported from
`prototype/testing/loopback-bind.ts`. This child-process probe follows
`unixSocketBindSkip()`: only a bind refused with `EPERM` skips, the skip states
why, and CI never skips for that refusal. Other bind errors remain failures.
Source-code strings used as subprocess fixtures are outside the static check.

## Code scanning

The CodeQL workflow uses GitHub-hosted runners and the default query suite
for Actions, JavaScript/TypeScript, Python and Rust. It scans pull requests
opened, reopened, updated with new commits, or retargeted to `main` when
`main` is their base. Each push to `main` has its own scan. A weekly scan of the default branch is
scheduled for Mondays at 18:33 UTC.

## Dependency updates

Dependabot proposes weekly update PRs for three surfaces, configured in
`.github/dependabot.yml`: the npm workspace at the repository root (the root
`package.json` and its member `prototype/package.json`, locked by the root
`package-lock.json`; `typescript` among them ships native binaries through
per-platform optional packages, which the same lock and lane cover), the
Rust crate set under `core/` (`Cargo.toml` and
`Cargo.lock`), and the digest-pinned workflow actions under
`.github/workflows/`. The npm lane declares a `cooldown` of 3 days, so
a bot PR never proposes a release younger than the 72-hour floor that
`min-release-age` in the root `.npmrc` holds at install time. Dependabot's own
default cooldown is also 3 days, and cooldown does not apply to security
updates. The npm lane uses the `increase` versioning strategy, which rewrites
an exact pin to the new exact version, so a bot PR keeps the exact-pin rule.
`dependency.policy` checks all three properties. One npm package is excluded by
an `ignore` rule: `@agentclientprotocol/codex-acp`, because the `codex-chatgpt`
runner asserts an exact adapter version at launch and two test fixtures pin the
same string, so a bot bump cannot pass the gate; that adapter is upgraded
deliberately, pin and fixtures together, when external-agent work resumes.

The pins Dependabot does not cover are the Rust toolchain channel in
`core/rust-toolchain.toml`, the exact Node version in `.node-version`, and the
exact Dolt archive versions plus their committed SHA-256 digests in
`.github/workflows/gate.yml` (each digest appears twice per job: in the
archive check and in that archive's cache key). Applying a change to
those is intended to be a manual, operator-inspected step; the configuration
enforces neither the inspection nor who may change them. No gate check flags
them when they age, so keeping them fresh is a manual cadence. The
`dependency.policy` check enforces
pin discipline — exact versions, digests, and a declared 72-hour minimum
release-age floor for registry-published dependencies (for npm, also set at
install time by `min-release-age` in the root `.npmrc`) — but it detects no
staleness: freshness is the
operator's responsibility, not the gate's.

Before treating a Workbench model failure as a DYFJ problem, validate that the
selected local provider can actually generate, not just report health. For
oMLX:

```sh
curl -sS http://127.0.0.1:8000/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

For MLX-LM Server:

```sh
curl -sS http://127.0.0.1:18080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

For llama.cpp:

```sh
curl -sS http://127.0.0.1:8080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"llama-cpp/qwen3.6-35b-a3b","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

For any other local server, name its own model and endpoint (the catalog trim
removed every Ollama row, so pick the slug you run):

```sh
curl -sS http://127.0.0.1:1234/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"<your-model>","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

This should return generated text. `/api/version`, `/api/tags`, and `/api/ps`
are useful diagnostics, but they do not prove the model runner can load.

To inspect the running Dolt SQL server without installing `mysql`, use Dolt as
the client:

```sh
DOLT_CLI_PASSWORD="$DOLT_PASSWORD" dolt --host 127.0.0.1 --port 3306 --no-tls \
  --user "$DOLT_USER" --use-db dolt \
  sql -q "SELECT event_type, session_id, trace_id FROM events ORDER BY created_at DESC LIMIT 5;"
```

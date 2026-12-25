/**
 * Workspace command execution for the agent loop.
 *
 * `bash` runs an arbitrary shell command in the workspace root, or in the
 * workspace directory its `cwd` argument names. It is the system's most
 * dangerous capability, so the command policy routes it through per-call
 * operator approval: it carries a `run.*` (exec-class) effect, and the no-exec
 * invariant in `evaluateCommandPolicy` keeps exec-class effects out of
 * operator auto-approval. Two declared exceptions skip the prompt (BIT-707):
 * a call the read-only allowlist accepts (`bash-allowlist.ts`, operator
 * posture on loopback only), which then runs with git's program-running
 * config switched off (`GIT_SAFETY_ENV`); and a call that repeats exactly one
 * the operator allowed for the rest of the session.
 *
 * When the srt sandbox's boot probe passed (BIT-662) and no executor socket
 * takes precedence, a call runs in the sandbox (`srt-sandbox.ts`), and the
 * policy allows it without a prompt under the operator posture: the sandbox,
 * not shell parsing, bounds it. A call with `unsandboxed: true` runs on the
 * native runner after the operator approves it. Otherwise this
 * module is the explicit danger boundary, and per-call human approval is the
 * floor. The process runner is injectable so
 * tests exercise the output/timeout/truncation logic without spawning
 * a real process.
 *
 * The timeout bounds the call, not just the shell: at the deadline the
 * command's whole process group is stopped (TERM, a short grace, then KILL),
 * output written after the deadline is dropped, and the status line says
 * whether anything could have survived (`bounded-process.ts`). The deadline
 * is 120 s unless the call asks for another with `timeoutSec`, up to a 600 s
 * ceiling; a larger value is refused rather than clamped, so the model learns
 * the limit, and the approval prompt names the effective timeout so the
 * operator approves the duration along with the command.
 */

import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { type Env, processEnv } from "../../config/mod.ts";
import type {
  CommandCall,
  CommandDefinition,
  JsonSchemaObject,
} from "../definition.ts";
import {
  classifyReadOnlyBash,
  resolveFollowingLinks,
} from "./bash-allowlist.ts";
import { createContainment } from "./containment.ts";
import { isWithinRoot } from "./file-access.ts";
import {
  type BoundedResult,
  describeTimeout,
  runBounded,
} from "./bounded-process.ts";
import {
  createExecutorRunner,
  type ExecutorDialer,
} from "./executor-transport.ts";
import {
  type CommandSandbox,
  GIT_DIR_DENIED_NOTE,
  gitDirDeniedNote,
  sandboxContainment,
} from "./srt-sandbox.ts";
import { SANDBOX_NPM_CACHE } from "./srt-policy.ts";

export type BashResult = BoundedResult;

export type BashRunner = (
  command: string,
  cwd: string,
  timeoutMs: number,
  env: Record<string, string>,
  binding?: string,
) => Promise<BashResult>;

const DEFAULT_TIMEOUT_SEC = 120;
/** bash's default deadline, which is also its ceiling on the executor route. */
export const DEFAULT_TIMEOUT_MS = DEFAULT_TIMEOUT_SEC * 1_000;
/**
 * The longest a call may ask for. The whole process group is stopped at the
 * deadline (BIT-571), which is what makes a deadline this long safe to grant.
 */
export const MAX_TIMEOUT_SEC = 600;
const DEFAULT_MAX_BYTES = 64 * 1024;

// bash runs with a deliberately minimal environment. clearEnv drops the parent
// process env — which holds the projected provider keys (ANTHROPIC/OPENAI/GEMINI),
// the Dolt password, and MCP tokens — and only this
// non-secret allowlist is forwarded, so an approved command cannot read or print
// the runtime's secrets through the inherited environment (CWE-532). Reads are
// defensive: a var the runtime is not granted is simply absent (PATH must be
// granted for commands to resolve).
const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "TMPDIR",
] as const;

/**
 * The isolated machine's executor socket, when its launcher set one. With it,
 * the bash and git tools run their commands in the executor and never here.
 */
export function executorSocket(source: Env = processEnv): string | undefined {
  const socket = readEnv(source, "DYFJ_EXECUTOR_SOCKET");
  return socket === undefined || socket === "" ? undefined : socket;
}

function readEnv(source: Env, key: string): string | undefined {
  try {
    return source.get(key);
  } catch {
    return undefined; // not granted to the runtime — treat as absent
  }
}

export function buildSafeBashEnv(
  source: Env = processEnv,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = readEnv(source, key);
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** The authorisation basis of a call the read-only allowlist approved. */
export const BASH_ALLOWLIST_BASIS = "policy:allow:bash-allowlist";

/**
 * The environment added to a call the read-only allowlist approved (BIT-707).
 * Repository config and attributes can make `git status`, `diff`, `log` and
 * `show` run programs, and such a call ran without a prompt, so git's
 * program-running sources are switched off for it:
 * - `core.fsmonitor=false`: no fsmonitor hook on status or diff;
 * - `GIT_ATTR_SOURCE` set to the empty tree, and `core.attributesFile` to
 *   /dev/null: worktree and global attributes assign no diff or filter
 *   driver, so no textconv or clean filter runs;
 * - `safe.bareRepository=explicit`: a bare repository planted in a workspace
 *   subdirectory is not picked up by discovery;
 * - `log.showSignature=false`: no gpg on log;
 * - `core.pager=cat` and `GIT_PAGER=cat`: no pager, though none runs without
 *   a terminal anyway;
 * - `GIT_CONFIG_NOSYSTEM=1`: no system-wide config.
 * What remains is `$GIT_DIR` itself (`.git/config`, `.git/info/attributes`),
 * which the write tools refuse to touch, and the operator's own global config.
 * In particular a configured `diff.external` still runs on `git diff`: an
 * empty override makes git fail rather than skip it, and the model cannot
 * plant one, so it comes only from the operator's config or a command the
 * operator approved.
 */
export const GIT_SAFETY_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_SOURCE: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  GIT_PAGER: "cat",
  GIT_CONFIG_COUNT: "5",
  GIT_CONFIG_KEY_0: "core.fsmonitor",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "core.attributesFile",
  GIT_CONFIG_VALUE_1: "/dev/null",
  GIT_CONFIG_KEY_2: "safe.bareRepository",
  GIT_CONFIG_VALUE_2: "explicit",
  GIT_CONFIG_KEY_3: "log.showSignature",
  GIT_CONFIG_VALUE_3: "false",
  GIT_CONFIG_KEY_4: "core.pager",
  GIT_CONFIG_VALUE_4: "cat",
};

/**
 * Every environment name a bash call can carry: the safe base, the git safety
 * switches, and the working-directory pair. None holds a secret, which is why
 * the isolated executor may receive them (`linux-launch-plan.ts`).
 */
export const BASH_COMMAND_ENV_KEYS: readonly string[] = Object.freeze([
  ...SAFE_ENV_KEYS,
  ...Object.keys(GIT_SAFETY_ENV),
  "PWD",
  "OLDPWD",
]);

/**
 * Real runner: `bash -c <command>` with cwd pinned, bounded by the timeout. At
 * the deadline the command's whole process group is stopped and output
 * collection ends (`bounded-process.ts`).
 */
const defaultRunner: BashRunner = (command, cwd, timeoutMs, env) =>
  runBounded({
    command: "bash",
    args: ["-c", command],
    cwd,
    env,
    timeoutMs,
  });

/**
 * Run a shell command in the workspace and return a single string carrying the
 * exit status and combined stdout/stderr (truncated at a byte cap). Never throws
 * on command failure — a non-zero exit is a normal tool result the model reads
 * and recovers from. Mutating + exec-class; the policy gates it behind approval.
 */
export async function executeBash(
  root: string,
  command: string,
  opts: {
    timeoutMs?: number;
    maxBytes?: number;
    runner?: BashRunner;
    env?: Record<string, string>;
  } = {},
): Promise<string> {
  const cmd = command.trim();
  if (cmd === "") return "error: empty command";
  const runner = opts.runner ?? defaultRunner;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;

  let res: BashResult;
  try {
    res = await runner(cmd, root, timeoutMs, opts.env ?? buildSafeBashEnv());
  } catch (err) {
    return `error: cannot run command: ${(err as Error).message}`;
  }

  let body = res.stdout;
  if (res.stderr) {
    body += (body && !body.endsWith("\n") ? "\n" : "") + res.stderr;
  }
  if (body.length > maxBytes) {
    body = `${
      body.slice(0, maxBytes)
    }\n\n[truncated at ${maxBytes} characters]`;
  }

  const status = res.timedOut
    ? describeTimeout(timeoutMs, res.termination)
    : res.signal
    ? `exit by signal ${res.signal}`
    : `exit ${res.code}`;
  return `${status}\n${body}`.trimEnd();
}

// ── The per-call timeout ─────────────────────────────────────────────────────

/**
 * The deadline for one call from its `timeoutSec` argument: the default when
 * absent, otherwise a whole number of seconds from 1 to `maxSec`. Anything
 * else is refused with a reason the model can act on. The schema's bounds
 * refuse the same values before the approval prompt; this is the executor's
 * own check for callers that reach it directly.
 */
export function resolveBashTimeoutMs(
  timeoutSec: unknown,
  maxSec: number = MAX_TIMEOUT_SEC,
): { timeoutMs: number } | { error: string } {
  if (timeoutSec === undefined) return { timeoutMs: DEFAULT_TIMEOUT_MS };
  if (typeof timeoutSec !== "number" || !Number.isInteger(timeoutSec)) {
    return { error: "timeoutSec must be a whole number of seconds" };
  }
  if (timeoutSec < 1) return { error: "timeoutSec must be at least 1 s" };
  if (timeoutSec > maxSec) {
    return {
      error:
        `timeoutSec must be at most ${maxSec} s (the ${maxSec} s ceiling); ` +
        "ask for a shorter timeout or split the command",
    };
  }
  return { timeoutMs: timeoutSec * 1_000 };
}

// ── The working directory ────────────────────────────────────────────────────

/**
 * The directory one call runs in, from its `cwd` argument: the workspace root
 * when absent, otherwise an existing directory, relative to the root, that
 * resolves inside it with symlinks followed segment by segment. Anything else is refused, and
 * the command does not run.
 */
export function resolveBashCwd(
  root: string,
  cwd: unknown,
): { cwd: string } | { error: string } {
  if (cwd === undefined) return { cwd: root };
  if (typeof cwd !== "string" || cwd === "") {
    return { error: "cwd must be a non-empty path" };
  }
  // Relative only, as the file tools' paths are: an absolute one would put the
  // operator's username and layout into the call's durable arguments.
  if (isAbsolute(cwd)) {
    return { error: "cwd must be relative to the workspace root" };
  }
  try {
    const rootReal = realpathSync(root);
    const real = resolveFollowingLinks(rootReal, cwd);
    if (real === null || !isWithinRoot(rootReal, real)) {
      return { error: "cwd must be inside the workspace" };
    }
    if (!statSync(real).isDirectory()) {
      return { error: "cwd must be a directory" };
    }
    return { cwd: real };
  } catch {
    return { error: "cwd must be an existing directory inside the workspace" };
  }
}

/** Whether a bash call may skip the prompt; see `bash-allowlist.ts`. */
function readOnlyBashCall(root: string, call: CommandCall): boolean {
  const cwd = resolveBashCwd(root, call.arguments.cwd);
  if ("error" in cwd) return false;
  try {
    return classifyReadOnlyBash(
      String(call.arguments.command),
      cwd.cwd,
      realpathSync(root),
    ).allow;
  } catch {
    return false;
  }
}

const TITLE = "Run Bash Command";

/** How much of an unsandboxed call's `reason` the prompt title shows. */
const MAX_TITLE_REASON = 300;

/** Whether a call on the sandboxed route asks to run outside the sandbox. */
function asksUnsandboxed(call: CommandCall): boolean {
  return call.arguments.unsandboxed === true;
}

/** Whether a call on the sandboxed route asks for loopback TCP + PTYs inside the sandbox. */
function asksLoopbackPty(call: CommandCall): boolean {
  return call.arguments.sandbox === "loopback-pty";
}

/**
 * The approval prompt names the effective deadline, e.g. `(timeout 300 s)`,
 * and, for an unsandboxed or widened-sandbox call, what it gains (and a
 * bounded nonblank preview of its reason when supplied).
 */
function bashApprovalTitle(call: CommandCall, maxSec: number): string {
  const resolved = resolveBashTimeoutMs(call.arguments.timeoutSec, maxSec);
  const title = "timeoutMs" in resolved
    ? `${TITLE} (timeout ${resolved.timeoutMs / 1_000} s)`
    : TITLE;
  if (asksUnsandboxed(call)) {
    return `${title} OUTSIDE THE SANDBOX, reason: ${
      String(call.arguments.reason).slice(0, MAX_TITLE_REASON)
    }`;
  }
  if (asksLoopbackPty(call)) {
    const reasonText = typeof call.arguments.reason === "string"
      ? call.arguments.reason.slice(0, 4_096).trim().slice(0, MAX_TITLE_REASON)
      : "";
    const reason = reasonText !== "" ? `, reason: ${reasonText}` : "";
    return `${title} IN SANDBOX WITH LOOPBACK + PTY (file, non-loopback outbound net, and Unix socket limits stay on)${reason}`;
  }
  return title;
}

// ── Command definition ───────────────────────────────────────────────────────

/** Which runner a bash call goes through. */
export type BashRoute = "native" | "contained" | "sandboxed";

/**
 * The route a `bash` call takes from the runtime's environment and sandbox,
 * shared by `defineBash` and the workspace grounding so the model is told the
 * containment its commands actually have. With an executor socket the
 * commands run in the isolated machine and never here, whatever else is set;
 * without it, a sandbox whose boot probe passed runs them; otherwise the
 * native route prompts.
 */
export function resolveBashRoute(
  opts: { env?: Env; sandbox?: CommandSandbox } = {},
): BashRoute {
  if (executorSocket(opts.env) !== undefined) return "contained";
  return opts.sandbox?.status.state === "on" ? "sandboxed" : "native";
}

/** What the command can reach, as the model is told it. */
export function bashReach(route: BashRoute): string {
  return route === "contained"
    ? ". The command runs in the isolated executor: its writes persist only " +
      "in the workspace (it also has private scratch space that is discarded " +
      "after the command), it has no network, and it cannot see the runtime's " +
      "credentials. "
    : route === "sandboxed"
    ? ". The command runs in an OS sandbox: it can write only in the " +
      "workspace, srt's scratch directory ($TMPDIR), npm's log directory " +
      "(~/.npm/_logs) and what a commit needs (scoped to the session branch " +
      "in a linked worktree); it can reach only the npm registry and the " +
      "domains the operator allowed (never GitHub); and it cannot read the " +
      "credential paths on the sandbox's deny list. Writes and connects " +
      "outside that are refused (on macOS, \"Operation not permitted\"). " +
      "npm's cache is under $TMPDIR. "
    : ", but the command is NOT sandboxed — it can read and write anywhere on " +
      "the machine and reach the network, exactly as if the operator ran it. ";
}

/**
 * A runner that runs each command in `sandbox`, with npm's cache moved under
 * srt's scratch directory. When the platform's sandbox write-denies a main
 * checkout's entire `.git` directory (Linux `bwrap`), a failed command whose
 * stderr mentions `.git` carries `GIT_DIR_DENIED_NOTE`.
 */
function sandboxedBashRunner(
  sandbox: CommandSandbox,
  root: string,
  loopbackAndPty = false,
): BashRunner {
  return async (command, cwd, timeoutMs, env) => {
    const result = await sandbox.runShell(command, {
      root,
      cwd,
      timeoutMs,
      env: { ...env, npm_config_cache: SANDBOX_NPM_CACHE },
      ...(loopbackAndPty ? { loopbackAndPty: true } : {}),
    });
    if (result.code !== 0 && /\.git\b/.test(result.stderr)) {
      const policy = await sandbox.policy(root).catch(() => undefined);
      const note = policy === undefined ? null : gitDirDeniedNote(policy);
      if (note !== null) {
        return {
          ...result,
          stderr: `${result.stderr}${result.stderr.endsWith("\n") ? "" : "\n"}${note}`,
        };
      }
    }
    return result;
  };
}

/**
 * When a `bash` call runs without asking the operator, per route: the one
 * statement both the tool's description and the workspace grounding use, so
 * the model is told the same approval rule wherever it reads about bash. Each
 * clause states the exemption as `tools/policy.ts` decides it — a sandboxed
 * call runs unprompted under the operator posture on the loopback socket, a
 * contained call runs unprompted only on an attested, granted envelope within
 * its deadline and on the loopback socket, and a native call prompts except
 * for the read-only allowlist under the operator posture on the loopback
 * socket. Every exemption is loopback-only: off the local socket each route
 * asks, so no clause may state its exemption unconditionally.
 */
export function bashApproval(route: BashRoute): string {
  return route === "sandboxed"
    ? "The command runs without a prompt under the operator posture on the " +
      "local socket; otherwise it requires operator approval, except for " +
      "commands the operator allowed for the rest of the session. "
    : route === "contained"
    ? "The command requires operator approval before it runs, unless on the " +
      "local socket the operator granted the isolated executor's attested " +
      "envelope and the call's deadline is within the envelope's (then it " +
      "runs without a prompt), and except for commands the operator allowed " +
      "for the rest of the session. "
    : "The command requires operator approval before it runs, except for a " +
      "small set of read-only commands (git status/diff/log/show, ls, cat, " +
      "head, tail, wc, grep, rg, sed -n) under the operator posture on the " +
      "local socket, and commands the operator allowed for the rest of the " +
      "session. ";
}

/** bash's description, per route. */
function bashDescription(
  route: BashRoute,
  supportsLoopbackPty: boolean,
): string {
  return (
    "Run a shell command via `bash -c`. The working directory is the workspace " +
    "root, or the workspace directory cwd names" +
    bashReach(route) +
    "Returns the exit status and combined stdout/stderr. " +
    bashApproval(route) +
    (route === "sandboxed"
      ? (supportsLoopbackPty
        ? "If a command needs only loopback TCP (localhost/127.0.0.1) or " +
          "pseudo-terminals (PTYs) (such as local server or terminal tests), " +
          "pass sandbox: \"loopback-pty\" instead of unsandboxed: true: it " +
          "stays inside the OS sandbox (filesystem, credential deny-read, " +
          "non-loopback outbound network and Unix socket limits stay on), " +
          "and under the operator posture with session grants active, the " +
          "operator can approve it once for the rest of the session. " +
          "If a command fails for another sandbox restriction and must run " +
          "unconfined, call again with unsandboxed: true and a reason: it " +
          "then runs NOT sandboxed, and valid requests ask on loopback each time. "
        : "If a command fails only " +
          "because the sandbox refuses it (\"Operation not permitted\", a " +
          "refused connection, a 403 from the proxy) and it must run, call " +
          "again with unsandboxed: true and a reason: it then runs NOT " +
          "sandboxed, and valid requests ask on loopback each time. ") +
        `The command and its whole process tree are stopped after ${DEFAULT_TIMEOUT_SEC} s ` +
        `by default; pass timeoutSec, up to the ${MAX_TIMEOUT_SEC} s ceiling, only when ` +
        "a command needs longer (a full test run, for example). A larger value is " +
        "refused, not clamped. "
      : route === "contained"
      ? `The command and its whole process tree are stopped after ${DEFAULT_TIMEOUT_SEC} s, ` +
        "which is also the longest deadline a call may ask for here, so " +
        "omit timeoutSec unless you want a command stopped sooner. A " +
        "larger value is refused, not clamped. "
      : `The command and its whole process tree are stopped after ${DEFAULT_TIMEOUT_SEC} s ` +
        `by default; pass timeoutSec, up to the ${MAX_TIMEOUT_SEC} s ceiling, only when ` +
        "a command needs longer (a full test run, for example). A larger value is " +
        "refused, not clamped. ") +
    "Pass cwd rather than prefixing the command with cd."
  );
}

/** bash's input schema: the escape's arguments exist only on the sandboxed route. */
function bashInputSchema(
  route: BashRoute,
  maxSec: number,
  supportsLoopbackPty: boolean,
): JsonSchemaObject {
  return {
    type: "object",
    required: ["command"],
    properties: {
      command: {
        type: "string",
        description: "The shell command to run (executed as `bash -c`).",
      },
      cwd: {
        type: "string",
        description:
          "Directory to run in, relative to the workspace root. It must be an " +
          "existing directory inside the workspace. Default: the workspace root.",
      },
      timeoutSec: {
        type: "integer",
        minimum: 1,
        maximum: maxSec,
        description: route === "contained"
          ? `Seconds before the command and its process tree are stopped. Default and ` +
            `ceiling ${DEFAULT_TIMEOUT_SEC}; a larger value is refused.`
          : `Seconds before the command and its process tree are stopped. Default ${DEFAULT_TIMEOUT_SEC}; ` +
            `at most ${MAX_TIMEOUT_SEC} (the ceiling; a larger value is refused).`,
      },
      ...(route === "sandboxed"
        ? {
          ...(supportsLoopbackPty
            ? {
              sandbox: {
                type: "string",
                enum: ["loopback-pty"],
                description:
                  "Keep this command inside the OS sandbox while enabling " +
                  "loopback TCP (localhost/127.0.0.1) and pseudo-terminals (PTYs). " +
                  "Filesystem, credential deny-read, non-loopback outbound network " +
                  "and Unix socket limits stay enforced. Prefer this over " +
                  "unsandboxed for local server and terminal tests; under the " +
                  "operator posture with session grants active, the operator can " +
                  "grant it for the rest of the session. Cannot be combined with " +
                  "unsandboxed: true.",
              },
            }
            : {}),
          unsandboxed: {
            type: "boolean",
            description:
              "Run this command outside the sandbox, with the operator's " +
              "full access. Valid requests ask on loopback each time, and it " +
              "is refused without a reason. Use it only for a command the " +
              "sandbox refused.",
          },
          reason: {
            type: "string",
            description: supportsLoopbackPty
              ? "Required with unsandboxed: true (optional with sandbox: \"loopback-pty\"): " +
                "why the command needs the extra access. A bounded preview is " +
                "shown when approval is requested."
              : "Required with unsandboxed: why the command cannot run in " +
                "the sandbox. The operator sees it in the approval prompt.",
          },
        }
        : {}),
    },
    additionalProperties: false,
  };
}

/** A runner for a socket set with no dialer to reach it: always refuses. */
export const undialable: (...args: unknown[]) => Promise<never> = () =>
  Promise.reject(
    new Error("executor unavailable: no executor connection is configured"),
  );

export function defineBash(
  root: string,
  opts: {
    runner?: BashRunner;
    env?: Env;
    dialExecutor?: ExecutorDialer;
    sandbox?: CommandSandbox;
  } = {},
): CommandDefinition<string> {
  // The supervisor of an isolated machine sets the socket when it starts the
  // runtime. With it, commands run in the executor and never here, whatever
  // runner was injected: without a dialer to reach it, every command is
  // refused rather than run locally. Without it, a sandbox whose boot probe
  // passed runs every command (BIT-662); a sandbox that is off leaves the
  // native route, where every call that is not read-only asks.
  const socket = executorSocket(opts.env);
  const route = resolveBashRoute(opts);
  const sandbox = route === "sandboxed" ? opts.sandbox : undefined;
  const runner = route === "native"
    ? opts.runner
    : route === "sandboxed"
    ? sandboxedBashRunner(sandbox!, root)
    : opts.dialExecutor === undefined
    ? undialable
    : createExecutorRunner(socket!, opts.dialExecutor);
  // Contained, the ceiling is the default: the attested envelope never allows
  // a longer deadline than the default (`deriveApprovalEnvelope`), so a longer
  // one is refused as an argument the model can correct, not asked for
  // (BIT-796).
  const maxSec = route === "contained" ? DEFAULT_TIMEOUT_SEC : MAX_TIMEOUT_SEC;
  // Contained, approval comes from the attested envelope (BIT-736), and the
  // read-only classifier is not used: it stays for the native route only.
  const containment = route === "sandboxed"
    ? {
      ...sandboxContainment(sandbox!),
      escapesSandbox: asksUnsandboxed,
      sandboxCapability: (call: CommandCall) =>
        asksLoopbackPty(call) ? "loopback-pty" : undefined,
      supportsSandboxCapability: (capability: string) =>
        capability === "loopback-pty" && sandbox!.supportsLoopbackPty === true,
    }
    : route !== "contained"
    ? undefined
    : createContainment(socket!, opts.dialExecutor, {
      defaultCommandTimeoutMs: DEFAULT_TIMEOUT_MS,
      callTimeoutMs: (call) => {
        const resolved = resolveBashTimeoutMs(call.arguments.timeoutSec, maxSec);
        return "timeoutMs" in resolved ? resolved.timeoutMs : undefined;
      },
      deadlineArgument: "timeoutSec",
    });
  const supportsLoopbackPty = route === "sandboxed" &&
    sandbox!.supportsLoopbackPty === true;
  return {
    id: "bash",
    ...(containment === undefined ? {} : { containment }),
    title: TITLE,
    description: bashDescription(route, supportsLoopbackPty),
    inputSchema: bashInputSchema(route, maxSec, supportsLoopbackPty),
    approvalTitle: (call) => bashApprovalTitle(call, maxSec),
    grantDescription: (call, context) =>
      asksLoopbackPty(call) && context?.permissionLevel === "operator"
        ? "allow sandboxed loopback + PTY commands for the rest of this session (file, non-loopback outbound net, and Unix socket limits stay on)"
        : undefined,
    // The read-only classifier serves the native route only: on the other
    // two, the boundary decides, not shell parsing.
    ...(route === "native"
      ? { readOnlyCall: (call: CommandCall) => readOnlyBashCall(root, call) }
      : {}),
    // Ordinary and `strict` bash prompts offer an exact-command session grant
    // (matching command, cwd, and timeoutSec). Under the `operator` posture,
    // `sandbox: "loopback-pty"` prompts offer a capability-wide session grant
    // keyed by `["sandbox"]` (covering different commands, cwds, and timeouts
    // in that session and sandbox backend) only when the client acknowledges
    // displaying `grantDescription` (`grantDescriptionDisplayed: true`).
    grantable: true,
    permission: {
      // run.process is an exec-class effect: the no-exec invariant in
      // evaluateCommandPolicy keeps it out of operator auto-approval, so bash
      // routes to "ask" unless `readOnlyCall` accepts it. The honest
      // filesystem/network envelope (a shell command can read, write, and
      // reach the network) is recorded for audit, but the run.process effect
      // is what actually gates it.
      effects: [
        "run.process",
        "read.filesystem",
        "write.filesystem",
        "emit.event",
      ],
      defaultDecision: "allow",
      resources: ["process:run"],
      network: "external",
      filesystem: "write",
      cost: "none",
    },
    // bash output can carry secrets the approver can't pre-screen (env dumps,
    // file contents), so keep the raw result out of the durable event log.
    redactResult: true,
    executor: (call, context) => {
      const timeout = resolveBashTimeoutMs(call.arguments.timeoutSec, maxSec);
      if ("error" in timeout) return `error: ${timeout.error}`;
      const cwd = resolveBashCwd(root, call.arguments.cwd);
      if ("error" in cwd) return `error: ${cwd.error}`;
      // bash starts in the physical directory the allowlist checked: PWD and
      // OLDPWD name it, so a logical `cd ..` or `cd -` cannot start from a
      // symlinked path, and CDPATH is never passed (buildSafeBashEnv does not
      // forward it), so `cd foo` cannot land elsewhere.
      const base = {
        ...buildSafeBashEnv(opts.env),
        PWD: cwd.cwd,
        OLDPWD: cwd.cwd,
      };
      const env = context.authzBasis === BASH_ALLOWLIST_BASIS
        ? { ...base, ...GIT_SAFETY_ENV }
        : base;
      // An unsandboxed call runs on the native runner. The policy asked the
      // operator for it (it is never auto-allowed or session-granted); this
      // check keeps an executor reached any other way from running it.
      const unsandboxed = route === "sandboxed" && asksUnsandboxed(call);
      const loopbackAndPty = route === "sandboxed" && asksLoopbackPty(call);
      if (unsandboxed && loopbackAndPty) {
        return "error: sandbox and unsandboxed cannot be used together";
      }
      if (
        unsandboxed &&
        context.authzBasis !== "policy:allow:operator-approved"
      ) {
        return "error: an unsandboxed command runs only with the operator's approval";
      }
      if (
        loopbackAndPty &&
        context.authzBasis !== "policy:allow:operator-approved" &&
        context.authzBasis !== "policy:allow:operator-approved-session-grant" &&
        context.authzBasis !== "policy:allow:session-grant"
      ) {
        return "error: sandbox loopback-pty runs only with operator approval or a session grant";
      }
      return executeBash(cwd.cwd, String(call.arguments.command), {
        timeoutMs: timeout.timeoutMs,
        runner: unsandboxed
          ? opts.runner
          : loopbackAndPty
          ? sandboxedBashRunner(sandbox!, root, true)
          : route === "contained" && runner !== undefined
          ? (command, at, timeoutMs, env) =>
            runner(command, at, timeoutMs, env, context.binding)
          : runner,
        env,
      });
    },
  };
}

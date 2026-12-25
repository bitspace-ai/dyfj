/**
 * The tool executor's OS sandbox: Anthropic's sandbox-runtime (srt), used as
 * a library (BIT-662). When the boot probe passes, the bash, git and file
 * write tools run each command through `wrapWithSandbox`: Seatbelt on macOS,
 * bubblewrap with seccomp on Linux. The policy is `srt-policy.ts`'s, per
 * workspace; the network is srt's proxy, with a domain allowlist and no ask
 * callback, so an unlisted host is denied without a prompt.
 *
 * srt confines the command, not this runtime: on macOS a process cannot
 * apply a second Seatbelt profile from inside one (probe P0b), so the runtime
 * stays unwrapped and keeps the BIT-663 code-level seams as its boundary.
 * srt's proxies run in this process, so a sandboxed command is awaited with
 * an asynchronous spawn (`runBounded`); a synchronous one would hang a
 * networked child.
 *
 * A boot failure turns off the sandbox's auto-approval; it never runs a
 * command unconfined without a prompt. When srt is switched off (`DYFJ_SANDBOX=off`), the
 * platform is unsupported, a dependency is missing, srt's scratch directory
 * is not safely ours, or the probe does not see the outcomes it expects, the
 * sandbox is `off` with a reason. The tools then take the native route,
 * which prompts as it did before the sandbox (bash's read-only allowlist and
 * session grants still apply), and the posture line says so.
 */

import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import {
  SandboxManager,
  type SandboxRuntimeConfig,
} from "@anthropic-ai/sandbox-runtime";
import srtPackage from "@anthropic-ai/sandbox-runtime/package.json" with { type: "json" };
import { type Env, processEnv } from "../../config/mod.ts";
import { configFilePath } from "../../config/toml.ts";
import type { Containment } from "../definition.ts";
import { type BoundedResult, runBounded } from "./bounded-process.ts";
import {
  compileWorkspacePolicy,
  DEFAULT_ALLOWED_DOMAINS,
  DENIED_DOMAINS,
  type GitLayout,
  type GitLayoutReader,
  readGitLayout,
  type WorkspacePolicy,
} from "./srt-policy.ts";

/** The installed srt version, as the posture line names it. */
export const SRT_BACKEND = `srt ${srtPackage.version}`;

/** srt's fixed scratch directory: it sets `TMPDIR` to it and keeps it writable. */
export const SRT_SCRATCH_DIR = "/tmp/claude";

export type SandboxStatus =
  | { readonly state: "on"; readonly backend: string }
  | { readonly state: "off"; readonly backend: string; readonly reason: string };

/** One sandboxed run: a shell command, or an argv with optional stdin. */
export interface SandboxRun {
  /** The workspace whose policy applies. */
  root: string;
  cwd: string;
  timeoutMs: number;
  env: Record<string, string>;
  stdin?: string;
  signal?: AbortSignal;
  onOutput?: (chunk: Uint8Array) => void;
  /**
   * Allow loopback TCP (bind, inbound, and localhost outbound) and
   * pseudo-terminals for this wrapped command only, keeping filesystem,
   * credential denyRead, non-loopback outbound network allowlist and Unix
   * socket blocks enforced (BIT-1112).
   */
  loopbackAndPty?: boolean;
}

/** The sandbox port the tools receive from the composition root. */
export interface CommandSandbox {
  readonly status: SandboxStatus;
  /**
   * True when this active sandbox supports per-command `sandbox: "loopback-pty"`
   * (macOS Seatbelt with `srt.updateConfig`, BIT-1112).
   */
  readonly supportsLoopbackPty?: boolean;
  /** The policy for a workspace, as the next run there would get it. */
  policy(root: string): Promise<WorkspacePolicy>;
  /**
   * Runs `bash -c <command>` sandboxed. A command's own failure is its
   * result; the call rejects when compiling the policy, wrapping, starting
   * or cleaning up fails.
   */
  runShell(command: string, run: SandboxRun): Promise<BoundedResult>;
  /** Runs `argv` sandboxed; rejects as `runShell` does. */
  runArgv(argv: readonly string[], run: SandboxRun): Promise<BoundedResult>;
}

/**
 * A sandbox that is off: its own runs reject. The tools do not call it; they
 * see `off` and take the native route, which prompts.
 */
export function offSandbox(reason: string): CommandSandbox {
  const refuse = () =>
    Promise.reject(new Error(`the sandbox is off: ${reason}`));
  return {
    status: { state: "off", backend: SRT_BACKEND, reason },
    policy: refuse,
    runShell: refuse,
    runArgv: refuse,
  };
}

/** POSIX single-quoting, for turning an argv into one shell word list. */
export function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The network policy: the default registry plus the operator's
 * `[sandbox] allow_domains`, with the GitHub domains always denied.
 */
export function sandboxNetwork(allowDomains: readonly string[]): {
  allowedDomains: string[];
  deniedDomains: string[];
} {
  const allowed = [...DEFAULT_ALLOWED_DOMAINS];
  for (const domain of allowDomains) {
    if (!allowed.includes(domain)) allowed.push(domain);
  }
  return { allowedDomains: allowed, deniedDomains: [...DENIED_DOMAINS] };
}

/** The srt calls the sandbox makes; injectable so tests can fake a broken srt. */
export interface SrtLibrary {
  isSupportedPlatform(): boolean;
  checkDependencies(): { errors: string[] };
  initialize(config: SandboxRuntimeConfig): Promise<void>;
  updateConfig?(config: SandboxRuntimeConfig): void;
  wrapWithSandbox(
    command: string,
    binShell: string,
    custom: Partial<SandboxRuntimeConfig>,
    abortSignal?: AbortSignal,
    options?: { commandId?: string },
  ): Promise<string>;
  /**
   * srt's per-command network allow list, which lifts the default deny for one
   * wrapped command. Only the entry's own command can present its id, so a
   * workspace's extra domains never widen another workspace's reach.
   */
  registerCommandNetworkLists(
    commandId: string,
    lists: { allowedDomains?: string[] },
  ): void;
  unregisterCommandNetworkLists(commandId: string): void;
  cleanupAfterCommand(): void;
  reset(): Promise<void>;
}

const srtLibrary: SrtLibrary = {
  isSupportedPlatform: () => SandboxManager.isSupportedPlatform(),
  checkDependencies: () => SandboxManager.checkDependencies(),
  initialize: (config) => SandboxManager.initialize(config),
  ...(typeof SandboxManager.updateConfig === "function"
    ? {
      updateConfig: (config: SandboxRuntimeConfig) =>
        SandboxManager.updateConfig(config),
    }
    : {}),
  wrapWithSandbox: (command, binShell, custom, abortSignal, options) =>
    SandboxManager.wrapWithSandbox(
      command,
      binShell,
      custom,
      abortSignal,
      options,
    ),
  registerCommandNetworkLists: (commandId, lists) =>
    SandboxManager.registerCommandNetworkLists(commandId, lists),
  unregisterCommandNetworkLists: (commandId) =>
    SandboxManager.unregisterCommandNetworkLists(commandId),
  cleanupAfterCommand: () => SandboxManager.cleanupAfterCommand(),
  reset: () => SandboxManager.reset(),
};

/**
 * A loopback TCP listener on a free port that records whether anything
 * connected to it. The composition root supplies it from the transport
 * unit, which owns sockets (`listenLoopbackProbe`).
 */
export interface LoopbackProbe {
  readonly port: number;
  accepted(): boolean;
  close(): void;
}

export interface BootOptions {
  /** Opens the boot probe's listener; required, so the probe always checks the network. */
  listenProbe: () => Promise<LoopbackProbe>;
  env?: Env;
  /** `[sandbox] allow_domains` from config.toml. */
  allowDomains?: readonly string[];
  /** `[sandbox] deny_read` from config.toml: added to the built-in deny list. */
  denyRead?: readonly string[];
  /**
   * The extra domains a workspace's own profile adds to its sandbox network
   * allowlist (`[[workspaces]] sandbox.allow_domains`), resolved per run.
   *
   * srt's `network.allowedDomains` is set once at `initialize`, so these cannot
   * join it: they are registered per command with
   * `registerCommandNetworkLists`, under an id only that command presents.
   * A configured `deniedDomains` entry (the GitHub domains) still wins, so a
   * workspace's list can never reopen one.
   */
  allowDomainsFor?: (root: string) => Promise<readonly string[]>;
  /**
   * The workspace's own `sandbox.deny_read`, resolved per run. It adds to the
   * built-in credential list and the global `[sandbox] deny_read`, and can
   * remove neither.
   */
  denyReadFor?: (root: string) => Promise<readonly string[]>;
  /**
   * The workspace's own `sandbox.require_worktree`, resolved per run. True
   * refuses sandboxed git writes in a main checkout for that workspace only.
   */
  requireWorktreeFor?: (root: string) => Promise<boolean>;
  srt?: SrtLibrary;
  home?: string;
  readLayout?: GitLayoutReader;
  /** srt's scratch directory; tests point it elsewhere only to check the ownership refusal. */
  scratchDir?: string;
  /** Platform override for unit tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

/**
 * Creates srt's scratch directory if it is missing (mode 700), and refuses
 * one this user does not own or that others can write: srt hands it to every
 * sandboxed command as `TMPDIR`.
 */
export function ensureScratchDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (stat.uid !== process.getuid?.()) {
    throw new Error(`${dir} is owned by another user`);
  }
  if ((stat.mode & 0o022) !== 0) {
    throw new Error(`${dir} is writable by group or others`);
  }
}

interface WrapLockState {
  queue: Promise<void>;
  poisoned?: Error;
  baseConfig?: SandboxRuntimeConfig;
}

// Keyed by SrtLibrary object identity so multiple createSandbox instances
// sharing the same library (such as the process-singleton SandboxManager)
// serialize config toggles, restore that library's initialized config, and
// share poison state.
const wrapLocks = new WeakMap<SrtLibrary, WrapLockState>();

function getWrapLock(srt: SrtLibrary): WrapLockState {
  let state = wrapLocks.get(srt);
  if (state === undefined) {
    state = { queue: Promise.resolve() };
    wrapLocks.set(srt, state);
  }
  return state;
}

class WrapTimeoutError extends Error {}

const RESTORE_POISON = new Error("sandbox config restoration failed");
const ABANDONED_POISON = new Error("sandbox wrap abandoned while still pending");
const TIMEOUT_POISON = new Error("timed out wrapping sandbox command");

function remainingBudgetMs(deadlineAt: number, fallbackMs: number): number {
  if (!Number.isFinite(deadlineAt)) return fallbackMs;
  return deadlineAt - Date.now();
}

async function waitWithAbortAndTimeout<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  timeoutError: Error,
): Promise<T> {
  signal?.throwIfAborted();
  if (Number.isFinite(timeoutMs) && timeoutMs <= 0) {
    throw timeoutError;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const waiters: Promise<T>[] = [promise];
  if (signal !== undefined) {
    waiters.push(
      new Promise<T>((_resolve, reject) => {
        onAbort = () =>
          reject(signal.reason ?? new Error("sandbox wrap aborted"));
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    waiters.push(
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(timeoutError), timeoutMs);
      }),
    );
  }
  try {
    return await Promise.race(waiters);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal !== undefined && onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function assertNotPoisoned(state: WrapLockState): void {
  if (state.poisoned !== undefined) {
    throw new Error(
      `sandbox wrap lock poisoned; refusing further commands (${state.poisoned.message})`,
    );
  }
}

/**
 * Serializes `wrapWithSandbox` calls per `SrtLibrary` object so temporarily
 * toggling `allowLocalBinding` does not overlap another wrap on that library,
 * observes timeout and caller-supplied `AbortSignal` while queued, and poisons
 * the library fail-closed if restoring config throws or if an abort/timeout
 * leaves an active wrap unresolved.
 */
async function withSrtWrapLock<T>(
  srt: SrtLibrary,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const state = getWrapLock(srt);
  assertNotPoisoned(state);
  const previous = state.queue;
  let release!: () => void;
  state.queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await waitWithAbortAndTimeout(
      previous,
      signal,
      timeoutMs,
      new WrapTimeoutError("timed out waiting for sandbox wrap lock"),
    );
  } catch (error) {
    void previous.finally(release);
    throw error;
  }
  try {
    assertNotPoisoned(state);
    return await fn();
  } finally {
    release();
  }
}

async function wrapWithOptionalLoopbackPty(
  srt: SrtLibrary,
  baseConfig: SandboxRuntimeConfig,
  command: string,
  filesystem: WorkspacePolicy["filesystem"],
  loopbackAndPty: boolean,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  commandId: string | undefined,
): Promise<string> {
  const state = getWrapLock(srt);
  const restoreConfig = state.baseConfig ?? baseConfig;
  const opts = commandId === undefined ? undefined : { commandId };
  const runWrap = async (
    custom: Partial<SandboxRuntimeConfig>,
  ): Promise<string> => {
    signal?.throwIfAborted();
    if (Number.isFinite(timeoutMs) && timeoutMs <= 0) {
      throw new WrapTimeoutError("timed out before wrapping sandbox command");
    }
    let settled = false;
    const rawWrap = Promise.resolve().then(() =>
      srt.wrapWithSandbox(command, "bash", custom, signal, opts)
    );
    void rawWrap.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      return await waitWithAbortAndTimeout(
        rawWrap,
        signal,
        timeoutMs,
        new WrapTimeoutError("timed out wrapping sandbox command"),
      );
    } catch (err) {
      if (!settled) {
        // Assign a fixed content-free poison immediately before inspecting
        // `err`, so an unusual thrown object can never bypass poisoning.
        state.poisoned = ABANDONED_POISON;
        try {
          if (err instanceof WrapTimeoutError) {
            state.poisoned = TIMEOUT_POISON;
          }
        } catch {
          // Keep ABANDONED_POISON.
        }
        void rawWrap.then(
          () => {
            try {
              srt.cleanupAfterCommand();
            } catch {
              // Late cleanup is best-effort on an abandoned wrap.
            }
          },
          () => {},
        );
      }
      throw err;
    }
  };
  if (!loopbackAndPty) {
    return await runWrap({ filesystem });
  }
  let wrappedResult: string | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;
  try {
    srt.updateConfig!({
      ...restoreConfig,
      network: { ...restoreConfig.network, allowLocalBinding: true },
    });
    wrappedResult = await runWrap({ filesystem, allowPty: true });
  } catch (err) {
    primaryError = err;
    hasPrimaryError = true;
  }
  try {
    srt.updateConfig!(restoreConfig);
  } catch (restoreError) {
    // Assign the fixed content-free poison error before touching anything
    // else so no secondary conversion error can bypass poisoning.
    state.poisoned = RESTORE_POISON;
    if (wrappedResult !== undefined) {
      try {
        srt.cleanupAfterCommand();
      } catch {
        // Keep the restoration failure as the surfaced error.
      }
    }
    if (!hasPrimaryError) throw restoreError;
  }
  if (hasPrimaryError) throw primaryError;
  return wrappedResult!;
}

function createSandbox(
  srt: SrtLibrary,
  options: BootOptions,
  baseEnv: Record<string, string>,
  baseConfig: SandboxRuntimeConfig,
): CommandSandbox {
  // The git layout (git directories and session branch) is pinned per
  // workspace, from the first time this runtime compiles a policy there,
  // before any sandboxed command has run in it. A sandboxed command can
  // retarget its worktree's HEAD (a stated residual), or create a `.git`
  // pointer in a workspace that had none; pinning keeps either from widening
  // a later call's writes. Switching the workspace's branch host-side needs
  // a runtime restart before sandboxed commits follow it.
  const readLayout = options.readLayout ?? readGitLayout;
  const pins = new Map<string, Promise<GitLayout | null>>();
  const pinnedLayout = (root: string): Promise<GitLayout | null> => {
    const key = realpathSync(root);
    let pin = pins.get(key);
    if (pin === undefined) {
      pin = readLayout(key, baseEnv).then(
        (layout) => layout,
        (error) => {
          // Not pinned: the next call reads the layout again.
          pins.delete(key);
          throw error;
        },
      );
      pins.set(key, pin);
    }
    return pin;
  };
  const policy = async (root: string) => {
    // A workspace's restrictive settings fail closed. `require_worktree` and
    // `deny_read` can only take capability away, so a lookup that fails must
    // not resolve to the permissive answer: the command is refused rather
    // than run with the operator's restriction silently dropped. (The extra
    // ALLOW domains below are the opposite direction and stay conservative:
    // a failed lookup adds nothing, so the run keeps the narrower allowlist.)
    const requireWorktree = options.requireWorktreeFor === undefined
      ? false
      : await options.requireWorktreeFor(root);
    const workspaceDeny = options.denyReadFor === undefined
      ? []
      : await options.denyReadFor(root);
    const denyRead = [...(options.denyRead ?? []), ...workspaceDeny];
    return await compileWorkspacePolicy(root, {
      pinnedLayout: await pinnedLayout(root),
      env: baseEnv,
      ...(options.home === undefined ? {} : { home: options.home }),
      ...(denyRead.length === 0 ? {} : { extraDenyRead: denyRead }),
      ...(options.readLayout === undefined
        ? {}
        : { readLayout: options.readLayout }),
      ...(requireWorktree ? { requireWorktree: true } : {}),
    });
  };
  /** An unguessable per-command attribution key, as srt requires. */
  const commandId = () => randomBytes(16).toString("base64url");
  const platform = options.platform ?? process.platform;
  const runShell = async (
    command: string,
    run: SandboxRun,
  ): Promise<BoundedResult> => {
    const loopbackAndPty = run.loopbackAndPty === true;
    if (loopbackAndPty) {
      if (platform !== "darwin") {
        throw new Error(
          "sandbox loopback-pty is currently supported on macOS only",
        );
      }
      if (srt.updateConfig === undefined) {
        throw new Error("sandbox backend does not support loopback-pty");
      }
    }
    const deadlineAt = Number.isFinite(run.timeoutMs) && run.timeoutMs > 0
      ? Date.now() + run.timeoutMs
      : Number.POSITIVE_INFINITY;
    const { filesystem } = await policy(run.root);
    const extraDomains = options.allowDomainsFor === undefined
      ? []
      : await options.allowDomainsFor(run.root).catch(() => []);
    const id = extraDomains.length === 0 ? undefined : commandId();
    let registered = false;
    let wrapped: string;
    try {
      wrapped = await withSrtWrapLock(
        srt,
        run.signal,
        remainingBudgetMs(deadlineAt, run.timeoutMs),
        async () => {
          if (id !== undefined) {
            registered = true;
            srt.registerCommandNetworkLists(id, {
              allowedDomains: [...extraDomains],
            });
          }
          return await wrapWithOptionalLoopbackPty(
            srt,
            baseConfig,
            command,
            filesystem,
            loopbackAndPty,
            run.signal,
            remainingBudgetMs(deadlineAt, run.timeoutMs),
            id,
          );
        },
      );
    } catch (error) {
      if (registered && id !== undefined) srt.unregisterCommandNetworkLists(id);
      throw error;
    }
    // srt returns the command unchanged when it has no restriction to
    // apply. Every policy here has some, so an unchanged command means the
    // sandbox did not engage: refuse rather than run it bare.
    if (wrapped === command) {
      if (registered && id !== undefined) srt.unregisterCommandNetworkLists(id);
      srt.cleanupAfterCommand();
      throw new Error("the sandbox did not wrap the command; refusing to run it");
    }
    try {
      const execTimeoutMs = Number.isFinite(deadlineAt)
        ? deadlineAt - Date.now()
        : run.timeoutMs;
      if (Number.isFinite(deadlineAt) && execTimeoutMs <= 0) {
        throw new WrapTimeoutError("timed out before executing sandbox command");
      }
      return await runBounded({
        command: "bash",
        args: ["-c", wrapped],
        cwd: run.cwd,
        env: run.env,
        timeoutMs: execTimeoutMs,
        signal: run.signal,
        onOutput: run.onOutput,
        ...(run.stdin === undefined ? {} : { stdin: run.stdin }),
      });
    } finally {
      // Unregister before cleanup: a registration that outlives its command
      // keeps its id worth presenting.
      if (registered && id !== undefined) srt.unregisterCommandNetworkLists(id);
      srt.cleanupAfterCommand();
    }
  };
  return {
    status: { state: "on", backend: SRT_BACKEND },
    supportsLoopbackPty: platform === "darwin" && srt.updateConfig !== undefined,
    policy,
    runShell,
    runArgv: (argv, run) => runShell(argv.map(shellQuote).join(" "), run),
  };
}

/**
 * The boot probe. In a fresh directory it checks that srt refuses a write
 * outside that directory and a direct connect to a local listener (the proxy
 * is the only route out), and allows a write inside it. The last is the
 * positive control: a sandbox that refuses everything does not pass.
 * Returns null when every outcome is as expected, otherwise the reason.
 */
export async function probeSandbox(
  sandbox: CommandSandbox,
  env: Record<string, string>,
  listenProbe: () => Promise<LoopbackProbe>,
): Promise<string | null> {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "dyfj-srt-probe-")));
  const root = join(parent, "root");
  mkdirSync(root);
  const outside = join(parent, "outside");
  let listener: LoopbackProbe | undefined;
  try {
    const run = { root, cwd: root, timeoutMs: 20_000, env };
    // A control connect, outside the sandbox, shows this bash can make the
    // connection at all; without it, a bash with no /dev/tcp support would
    // pass the refusal check below without srt refusing anything.
    const control = await listenProbe();
    try {
      const reached = await runBounded({
        command: "bash",
        args: ["-c", connectCommand(control.port)],
        ...run,
      });
      if (reached.code !== 0 || !(await acceptedSoon(control))) {
        return "the probe's control connect, outside the sandbox, did not succeed";
      }
    } finally {
      control.close();
    }
    listener = await listenProbe();
    const inside = await sandbox.runShell("printf ok > inside", run);
    if (inside.code !== 0 || readFileSync(join(root, "inside"), "utf8") !== "ok") {
      return "the probe's write inside its directory did not succeed";
    }
    const write = await sandbox.runShell(`printf x > ${shellQuote(outside)}`, run);
    if (write.code === 0 || existsSync(outside)) {
      return "the probe's write outside its directory was not refused";
    }
    const connect = await sandbox.runShell(connectCommand(listener.port), run);
    if (
      connect.code === 0 || connect.timedOut || (await acceptedSoon(listener))
    ) {
      return "the probe's direct connect was not refused";
    }
    return null;
  } catch (error) {
    return `the probe could not run: ${(error as Error).message}`;
  } finally {
    listener?.close();
    try {
      rmSync(parent, { recursive: true, force: true });
    } catch {
      // A probe directory left in the temp dir does not change the verdict.
    }
  }
}

/** A bash command that opens a TCP connection to `port` on loopback. */
function connectCommand(port: number): string {
  return `exec 3<>/dev/tcp/127.0.0.1/${port}`;
}

/** Whether `listener` has accepted a connection, allowing its accept event a moment to arrive. */
async function acceptedSoon(listener: LoopbackProbe): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt++) {
    if (listener.accepted()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return listener.accepted();
}

/** The `DYFJ_SANDBOX` switch: only `off` is meaningful. */
export function sandboxSwitchedOff(env: Env): boolean {
  try {
    return env.get("DYFJ_SANDBOX")?.trim().toLowerCase() === "off";
  } catch {
    return false;
  }
}

/**
 * Starts srt once for the runtime and probes it. A failure to start or probe
 * is an `off` sandbox with its reason.
 */
export async function bootSandbox(
  options: BootOptions,
): Promise<CommandSandbox> {
  const env = options.env ?? processEnv;
  if (sandboxSwitchedOff(env)) return offSandbox("DYFJ_SANDBOX=off");
  const srt = options.srt ?? srtLibrary;
  const baseConfig: SandboxRuntimeConfig = {
    network: sandboxNetwork(options.allowDomains ?? []),
    filesystem: {
      denyRead: [],
      allowWrite: [],
      denyWrite: [],
    },
  };
  try {
    if (!srt.isSupportedPlatform()) {
      return offSandbox(`unsupported platform (${process.platform})`);
    }
    const deps = srt.checkDependencies();
    if (deps.errors.length > 0) {
      return offSandbox(`missing dependencies: ${deps.errors.join("; ")}`);
    }
    ensureScratchDir(options.scratchDir ?? SRT_SCRATCH_DIR);
    await srt.initialize(baseConfig);
    getWrapLock(srt).baseConfig = baseConfig;
  } catch (error) {
    // initialize may have opened its proxies before it failed.
    await srt.reset().catch(() => {});
    return offSandbox(`srt failed to start: ${(error as Error).message}`);
  }
  const baseEnv = hostEnv(env);
  // The runtime's own directory is DYFJ_ROOT when set, so it is denied by
  // path as well as under the built-in `.dyfj` entry.
  const runtimeDir = dirname(configFilePath(env));
  const sandbox = createSandbox(
    srt,
    { ...options, denyRead: [...(options.denyRead ?? []), runtimeDir] },
    baseEnv,
    baseConfig,
  );
  const failure = await probeSandbox(sandbox, baseEnv, options.listenProbe)
    .catch((error) => `the probe could not run: ${(error as Error).message}`);
  if (failure !== null) {
    await srt.reset().catch(() => {});
    return offSandbox(`boot probe failed: ${failure}`);
  }
  return sandbox;
}

/** PATH, HOME, USER and LANG from `env`: the probe's and host-side git's environment. */
function hostEnv(env: Env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "USER", "LANG"]) {
    try {
      const value = env.get(key);
      if (value !== undefined) result[key] = value;
    } catch {
      // not granted: absent
    }
  }
  return result;
}

/**
 * The containment of a tool whose commands run in `sandbox`. Its verdict is
 * `sandboxed` only while the sandbox is on; the policy then decides by
 * posture (`tools/policy.ts`).
 */
export function sandboxContainment(sandbox: CommandSandbox): Containment {
  return {
    route: "srt",
    attest: () => {
      const status = sandbox.status;
      return Promise.resolve(
        status.state === "on"
          ? { status: "sandboxed", backend: status.backend }
          : { status: "unattested", reason: `the sandbox is off: ${status.reason}` },
      );
    },
  };
}

/**
 * Returned by the git tool on `add`/`commit`, and appended to a failed
 * sandboxed bash command that mentions `.git`, when the sandbox write-denies
 * the checkout's entire `.git` directory: a main checkout on Linux `bwrap`,
 * or a workspace whose profile sets `sandbox.require_worktree`.
 */
export const GIT_DIR_DENIED_NOTE =
  "note: this workspace is a main checkout on a platform where the sandbox " +
  "(Linux bubblewrap) denies every write under .git, so sandboxed git add " +
  "and git commit fail here while read-only git operations (status, diff, " +
  "log) still work.";

/** The same note when the refusal is this workspace's own requirement. */
export const REQUIRE_WORKTREE_NOTE =
  "note: this workspace's config sets sandbox.require_worktree, so the " +
  "sandbox denies every write under the main checkout's .git: sandboxed git " +
  "add and git commit fail here while read-only git operations (status, " +
  "diff, log) still work. Commit from a linked worktree, or drop " +
  "require_worktree for this workspace.";

/** The note for a policy's refusal, or null when git writes are allowed. */
export function gitDirDeniedNote(policy: WorkspacePolicy): string | null {
  if (!policy.gitDirDenied) return null;
  return policy.gitDirDeniedBy === "require_worktree"
    ? REQUIRE_WORKTREE_NOTE
    : GIT_DIR_DENIED_NOTE;
}

/** The posture line's sandbox segment. */
export function describeSandbox(status: SandboxStatus): string {
  return status.state === "on"
    ? `sandbox ${status.backend}`
    : `sandbox OFF (${status.reason}): commands ask`;
}

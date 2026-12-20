import type { GateRuntimePorts } from "../tools/mod.ts";
import type { WorkspaceConfigResolver } from "../config/mod.ts";
/**
 * The native runtime's input, services, and result types. The input is the
 * contract request plus the ports the engine calls back through (the
 * `Approver`, the `FrameSink` and the ticket's cancellation window); none of
 * it crosses the wire.
 */

import type { WorkbenchRoutingOptions } from "../providers/mod.ts";
import type {
  AcpPermissionPrompt,
  AcpPermissionSelection,
  AcpRunnerSelection,
  AutoApprovals,
  DispatchRecord,
  ExternalAgentWorkbenchRuntimeResult,
  NativeTurnReceipt,
  PaidEscalationVerdict,
  Runner,
  WorkbenchAuthContext,
  WorkbenchRuntimeEvent,
  WorkbenchRuntimeMode,
  WorkbenchRuntimeRequest,
} from "../contract/mod.ts";
import type { WorkbenchMessage } from "../providers/mod.ts";
import type {
  ConfirmBudgetCeiling,
  SpendBaselines,
} from "../budget/mod.ts";
import type { StepStopReason } from "./step-budget.ts";
import type {
  CommandDefinition,
  ConfirmToolApproval,
  CommandSandbox,
  DispatchSessionFactory,
  ExecutorDialer,
  PublishCatalogPorts,
  RootAnchors,
} from "../tools/mod.ts";

/**
 * What the engine hands the publish tools each turn: the operator's config and
 * the runtime's registry (both process-wide), plus the turn's session id.
 */
export type PublishEnginePorts = Omit<PublishCatalogPorts, "sessionId">;

/**
 * Per-turn factory for a coordinator session's `dispatch/*` tools (BIT-907).
 * Returns `undefined` when `[dispatch]` is not configured or the session is
 * not eligible to coordinate children.
 */
export type DispatchEnginePorts = DispatchSessionFactory;

import type {
  BudgetTallyMode,
  CodexReasoningEffort,
  Env,
  OpenRouterConfig,
  PermissionLevel,
  RuntimePolicy,
} from "../config/mod.ts";
import type {
  AskContextProfile,
  ContextOverflowRecoverer,
  PackedContextSummary,
} from "../context/mod.ts";
import type { DecisionGate } from "../contract/mod.ts";
import type { DecisionsConfig } from "../config/mod.ts";
import type { Clock } from "../kernel/mod.ts";
import type { HttpTransport } from "../providers/mod.ts";
import type { Store } from "../store/mod.ts";
import type { BudgetScopes, SessionGrantScopes } from "./session-owner.ts";
import type { ToolHistoryScopes } from "./tool-history.ts";

export interface WorkbenchInvocation {
  mode: WorkbenchRuntimeMode;
  prompt: string;
  routingOptions: WorkbenchRoutingOptions;
}

/**
 * The engine's approval port (`specs/01-architecture.md` §5.6): each verdict a
 * turn may need from its caller. A verdict answers the waiting stage; it never
 * starts a turn or reaches another session. Each member is a standalone
 * function, so a caller passes a plain object of handlers.
 */
export interface Approver {
  /**
   * Consent handler for paid-inference escalation. Returns a verdict
   * (approve | deny+reason | escalate), not void/throw — so a headless driver
   * can pre-approve or escalate. Drivers inject their own; the core defaults to
   * deny and makes no TTY assumption. The UDS turn runner grants approval
   * only to a loopback caller that set approvePaidInference for the turn.
   */
  confirmPaidEscalation?: (banner: string) => Promise<PaidEscalationVerdict>;
  /**
   * Warn-then-confirm handler when projected spend crosses a spend limit
   * (per call, runaway, turn, session or day). Without it the runtime fails
   * closed at the limit (same posture as the
   * approval gate on non-interactive transports).
   */
  confirmBudgetCeiling?: ConfirmBudgetCeiling;
  /**
   * Approval handler for mutating tools. When a tool's policy is
   * "ask", the runtime calls this for an approve/deny verdict; the default (no
   * handler) denies, fail-closed. The UDS transport asks the operator over the
   * duplex channel; HTTP has no such channel and so denies.
   */
  confirmToolApproval?: ConfirmToolApproval;
  /** External-agent permission requests fail closed when this is absent. */
  confirmExternalAgentPermission?: (
    prompt: AcpPermissionPrompt,
    signal: AbortSignal,
  ) => Promise<AcpPermissionSelection>;
}

/**
 * The engine's frame port, the `onFrame` sink of `specs/01-architecture.md`
 * §5.7: output only, never re-entering the engine. Each member is a
 * standalone function and each is optional: an absent member means the caller
 * does not consume that kind of frame.
 */
export interface FrameSink {
  /**
   * Runtime lifecycle events. A streaming caller (one that renders `onTextDelta`)
   * MUST consume this to honor the superseding-retry reset contract: the
   * `supersedingRetryStarted` event is what tells it to discard the deltas it has
   * shown before a superseding retry replaces them. A caller that streams deltas
   * with overflow recovery enabled but supplies no event channel here (and does
   * not surface the recovery `log` note) cannot be signaled, and would render the
   * stale and replacement deltas concatenated. The same channel carries the
   * required unparsed-markup disclosure. Delivery of either safety signal is
   * fail-closed when this handler is present.
   */
  onRuntimeEvent?: (event: WorkbenchRuntimeEvent) => void | Promise<void>;
  onTextDelta?: (delta: string) => void;
  /**
   * Presentation sink for human-readable turn narration: context loading,
   * workspace/model/route lines, turn text, budget tally, and the receipt.
   * An in-process caller (the verify-workbench-events check) injects console
   * output; the UDS server leaves it unset so client presentation never
   * renders on the server console.
   * Default: silent — the runtime core does not narrate.
   */
  log?: (...parts: unknown[]) => void;
}

/** A turn ticket's cancellation window, as the runtime sees it. */
export interface CancellationWindow {
  /** The runtime has begun finalizing; later cancel requests are declined. */
  closeCancellation(): void;
}

/** The gate plus the resolved `[decisions]` config the pipeline runs under. */
export interface DecisionGateServices {
  readonly gate: DecisionGate;
  readonly config: DecisionsConfig;
}

/**
 * The engine's runtime input: the plain-data request from contract/ plus the
 * in-process hooks and ports this engine consumes. Only the request half is a
 * contract; everything declared here stays inside the process.
 */
export interface WorkbenchRuntimeInput extends WorkbenchRuntimeRequest {
  routingOptions: WorkbenchRoutingOptions;
  /**
   * The approval port: every verdict this turn may need from its caller.
   * Absent verdicts fail closed.
   */
  approver?: Approver;
  abortSignal?: AbortSignal;
  /**
   * The cancellation window of the turn's ticket. The runtime closes it when
   * it begins finalizing, so later cancel requests are declined. Only a turn
   * that can be cancelled by id carries one.
   */
  cancellationWindow?: CancellationWindow;
  /**
   * Earlier turns in the session as real conversation messages, assembled by
   * the caller (e.g. from session_start/model_response events). Seeded into the
   * agent loop ahead of the current user message so resumed conversations carry
   * their history as structured user/assistant turns — not a flattened string.
   * Companion turn mode only; ignored for one-shot ask/next-work modes.
   */
  conversationMessages?: WorkbenchMessage[];
  /** The frame port: the turn's text deltas, runtime events and narration. */
  frames?: FrameSink;
  /** Boot-discovered external MCP commands; filtered again by turn clearance. */
  externalMcpCommands?: readonly CommandDefinition[];
  /**
   * Whether to print the end-of-turn budget tally — a presentation/driver
   * concern. Lifted to the boundary: entrypoints resolve it from
   * DYFJ_BUDGET_TALLY; the core reads only this field (default "paid").
   */
  budgetTallyMode?: BudgetTallyMode;
  /**
   * Default companion model slug, used when a turn specifies no model, tier, or
   * hint (the "bare turn" default). Lifted to the boundary: entrypoints resolve
   * it from config (~/.dyfj/config.toml) / DYFJ_WORKBENCH_MODEL via loadConfig();
   * the core reads only this field and falls through to the registry local
   * default when absent. A headless driver supplies its own.
   */
  defaultCompanionModel?: string | null;
  /**
   * The effort a Codex ChatGPT turn runs at when its routing options name
   * none (config [codex] reasoning_effort), resolved at the boundary. Route
   * resolution applies it to the Codex route only.
   */
  defaultCodexReasoningEffort?: CodexReasoningEffort;
  /**
   * Configured idle limit in seconds for an interactive Codex ChatGPT session
   * ([codex] interactive_idle_seconds), resolved at the boundary.
   */
  codexInteractiveIdleSeconds?: number;
  /**
   * The operator's `[openrouter]` routing policy ([openrouter] in config),
   * resolved once at the boundary. The core reads only this field; absent
   * leaves every OpenRouter request carrying only its `max_price`.
   */
  openRouterConfig?: OpenRouterConfig;
  /**
   * Hard ceiling, in estimated tokens, for proactive transcript compression
   * ([context] compression_trigger_tokens), resolved at the boundary. The
   * effective trigger is the smaller of this and the active model window's
   * proportional trigger; absent keeps the proportional trigger alone.
   */
  compressionTriggerTokens?: number;
  /**
   * Expanded absolute path to the operator's global instructions file
   * ([context] operator_instructions / DYFJ_OPERATOR_INSTRUCTIONS), resolved
   * at the boundary. Honored on native loopback companion turns only; remote
   * callers never receive it.
   */
  operatorInstructions?: string;
  /**
   * Expanded path to the operator's stable SSH agent socket for host-side
   * `remote_git` ([remote_git] ssh_auth_sock / DYFJ_REMOTE_GIT_SSH_AUTH_SOCK),
   * resolved at the boundary. Loopback turns only.
   */
  remoteGitSshAuthSock?: string;
  codexOperatorContext?: boolean;
  codexPath?: "operator" | "minimal";
  codexExtraPath?: string[];
  codexEnvAllow?: string[];
  /**
   * Set by the engine, never by a caller: the session's recorded model this
   * resumed turn was routed to because it named none (`session-model.ts`).
   */
  restoredSessionModel?: string;
  /**
   * Operator permission posture from config ("strict" | "operator"), resolved at
   * the boundary. The core reads only this field (default "strict"); the command
   * policy uses it together with the loopback transport to decide whether
   * contained mutating tools auto-approve or prompt. A headless driver supplies
   * its own.
   */
  permissionLevel?: PermissionLevel;
  /**
   * Maximum model↔tool loop steps in one turn, resolved at the boundary from
   * startup config. The config loader accepts integers from 1 through 256; the
   * runtime clamps direct integer inputs to that range and falls back to its
   * valid default for non-integer or non-finite direct inputs.
   */
  maxToolSteps?: number;
  /**
   * The highest tool-step limit a turn may run with (config), resolved at the
   * boundary. The runtime clamps `maxToolSteps` to it. The transport and
   * `resolveRuntimeEnvDefaults` supply it; a direct caller that omits it, or
   * passes a non-integer, is clamped to 64 only. The transport also refuses a
   * request above it before the turn starts.
   */
  maxToolStepsCeiling?: number;
  /**
   * Whether a turn making forward progress may step past its soft step limit
   * toward the ceiling (config: `[agent] step_extension` /
   * `DYFJ_STEP_EXTENSION`, resolved at the boundary). Absent or false keeps
   * the soft limit as the hard one, which is the behaviour before it existed.
   */
  stepExtension?: boolean;
  /**
   * The `maxToolSteps` above is the operator's own for this session
   * (`--tool-steps N`, `/steps N`, or a turn request's `maxToolSteps`) rather
   * than the configured default. A session's own limit is a hard cap: the
   * operator named the number they want, so progress-based extension does not
   * apply and the turn stops there. Set by the transport when it resolves a
   * request's own limit; never inferred from the value.
   */
  toolStepsOverride?: boolean;
  /**
   * Default budget limits (the engine's startup posture), resolved once at the
   * boundary from the declared config surface (DYFJ_BUDGET_* via
   * resolveBudgetDefaultsFromEnv) so the core reads no env. The core uses these
   * as the per-session defaults; the per-turn overrides below take precedence,
   * and the declared BUDGET_DEFAULTS are the final fallback. A headless driver
   * supplies its own.
   */
  defaultSessionBudgetUsd?: number;
  defaultPerCallBudgetUsd?: number;
  defaultDailyBudgetUsd?: number;
  defaultTurnBudgetUsd?: number;
  defaultRunawayStallUsd?: number;
  /**
   * Per-turn budget-limit overrides. Absent → the default limits above
   * apply. The HTTP boundary only sets these from a request on the LOOPBACK
   * transport, so a remote caller can never raise the spend cap. The core just
   * reads the fields; a headless driver supplies its own.
   */
  sessionLimitUsd?: number;
  perCallLimitUsd?: number;
  dailyLimitUsd?: number;
  turnLimitUsd?: number;
  runawayStallUsd?: number;
  /**
   * Dispatched-child lineage record (BIT-907), populated only by the runtime's
   * headless child launcher and never parsed from client RPC bodies.
   */
  dispatchRecord?: DispatchRecord;
  /**
   * In-process hook called once a turn's `session_start` event and (for new
   * sessions) `sessions` row have been durably committed.
   */
  onSessionRecorded?: (sessionId: string) => void | Promise<void>;
}

export interface NativeWorkbenchRuntimeResult extends NativeTurnReceipt {
  context: {
    profile?: AskContextProfile;
    sources: string[];
    budget?: PackedContextSummary;
  };
  agent: {
    toolStepsUsed: number;
    /** The step count the turn may reach, after any extension. */
    maxToolSteps: number;
    limitReached: boolean;
    handoff?: "model" | "notice";
    /** The configured soft limit, before any extension. */
    softToolSteps?: number;
    /** Why tool use ended when the step budget stopped it. */
    stepStopReason?: StepStopReason;
    autoApprovals: AutoApprovals;
  };
  validation?: WorkbenchValidationSummary;
}

export type WorkbenchRuntimeResult =
  | NativeWorkbenchRuntimeResult
  | ExternalAgentWorkbenchRuntimeResult;

export interface WorkbenchValidationSummary {
  ok: boolean;
  errors: string[];
}

export interface ToolResultSummary {
  commandId: string;
  callId: string;
  isError: boolean;
  result: string;
  /** The result's original length when the engine cut it to fit the window. */
  trimmedFrom?: number;
  /** The call was not approved, so it did not run. */
  approvalDenied?: true;
}

/**
 * The external-agent (ACP) runner the engine delegates to. The composition
 * root binds the concrete runner; the engine never imports it.
 */
export type ExternalAgentRunner = Runner<
  WorkbenchRuntimeInput & {
    runner: AcpRunnerSelection;
    /** Catalog slug when route resolution selected an ACP model row. */
    catalogModelSlug?: string;
  },
  ExternalAgentWorkbenchRuntimeResult
>;

export interface WorkbenchRuntimeServices {
  /** The store every native-turn read and write goes through. */
  store: Store;
  /**
   * Where a turn finds its session's budget scope: the engine's
   * `SessionOwners`, built once at the composition root so ceiling
   * confirmations persist for their scope periods.
   */
  budgetScopes: BudgetScopes;
  /**
   * Where a turn finds its session's "allow for the rest of the session"
   * grants: the same `SessionOwners`. Absent, the prompt offers no grant.
   */
  sessionGrants?: SessionGrantScopes;
  /**
   * Where a turn records the redacted tool results the model received, so
   * its session's later turns can replay them: the same `SessionOwners`.
   * Absent, nothing is recorded and later turns get the withheld line.
   */
  toolHistory?: ToolHistoryScopes;
  /**
   * The engine's workspace-root anchors, built once at the composition root
   * so a root's anchor lasts for the engine process, not one turn.
   */
  rootAnchors: RootAnchors;
  /**
   * Dials the isolated machine's executor socket for the `bash` tool, when
   * the launcher set `DYFJ_EXECUTOR_SOCKET`. Built at the composition root.
   */
  dialExecutor?: ExecutorDialer;
  /**
   * The runtime's srt sandbox (BIT-662), booted once at the composition root.
   * Absent, the tools take the native route.
   */
  sandbox?: CommandSandbox;
  /**
   * The publish tools' shared dependencies (BIT-786): the operator's
   * `[publish]` config and the runtime's ticket registry. Absent - no
   * `[publish]` section - leaves the publish tools unregistered.
   */
  publish?: PublishEnginePorts;
  gate?: GateRuntimePorts;
  /**
   * The shadow decision gate and its resolved `[decisions]` config. Absent -
   * no section, `mode = "off"`, or no enabled hooks - no evaluation runs and
   * no `decision_evaluated` event is written.
   */
  decisionGate?: DecisionGateServices;
  /**
   * The coordinator dispatch tools' shared dependencies (BIT-907). Absent - no
   * `[dispatch]` section - leaves the dispatch tools unregistered.
   */
  dispatch?: DispatchEnginePorts;
  /**
   * Which configured sections apply to a turn's workspace (BIT-982). Absent,
   * the boot-time sections apply to every workspace.
   */
  workspaceConfig?: WorkspaceConfigResolver;
  externalAgentRunner?: ExternalAgentRunner;
  /** Wall clock for durations; the system clock when absent. */
  clock?: Clock;
  /** Environment reads (memory recall config, provider credentials). */
  env?: Env;
  /**
   * Provider HTTP transport; the platform `fetch` guarded by `policy` when
   * absent.
   */
  http?: HttpTransport;
  /**
   * The runtime's egress, spawn and env policy, composed once at the
   * composition root. Provider calls and memory recall are checked against
   * it; the base policy (`baseRuntimePolicy`) when absent.
   */
  policy?: RuntimePolicy;
  /**
   * Test seam for the events-table spend rollup that seeds the session/daily
   * envelopes; the default reads the store's spend rollup (fetchSpendBaselines).
   */
  fetchSpendBaselines?: (sessionId: string) => Promise<SpendBaselines>;
  /**
   * Context-overflow recovery hook (the compressor seam). When a provider
   * call length-stops and classifies as context overflow, the loop consults
   * this before failing: a returned plan buys exactly one retry with the
   * plan's transcript; absent/null — or a retry that still overflows — fails
   * the turn with ContextWindowOverflowError. Never loops.
   */
  recoverContextOverflow?: ContextOverflowRecoverer;
}

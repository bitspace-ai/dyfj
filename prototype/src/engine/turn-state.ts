import type { GateRuntimePorts } from "../tools/mod.ts";
import type { DecisionGateServices } from "./runtime-types.ts";
/**
 * The engine-owned state of one native turn (specs/01-architecture.md §5.1).
 *
 * - `TurnSession` is what `openSession` fixes for the whole turn: identity,
 *   principal, auth, budget tracker, and the turn's configuration. It never
 *   changes after `openSession` returns.
 * - `TurnState` is what the later stages fill in as the turn runs. The turn's
 *   pipeline is its single writer: exactly one stage runs at a time, and the
 *   finalize step reads whatever the stages reached, so a turn that fails in
 *   `buildContext` still reports the context sources it had loaded.
 * - `TurnAudit` counts best-effort event writes that failed and remembers the
 *   first failed integrity write, so neither is ever silent.
 */
import type { BudgetTracker, SpendBaselines } from "../budget/mod.ts";
import type {
  AdmittedAdditionalRoot,
  AutoApprovals,
  CostBasis,
  TurnStepUsage,
} from "../contract/mod.ts";
import type {
  CommandRegistry,
  CommandSandbox,
  ExecutorDialer,
  RootAnchors,
} from "../tools/mod.ts";
import type {
  DispatchEnginePorts,
  PublishEnginePorts,
} from "./runtime-types.ts";
import type {
  HistoryOmissionReceipt,
  WorkbenchAuthContext,
  WorkbenchRuntimeMode,
} from "../contract/mod.ts";
import type {
  AskContextProfile,
  ContextOverflowRecoverer,
  PackedContextSummary,
  WorkspaceRootIdentity,
} from "../context/mod.ts";
import type {
  WorkbenchCallTimings,
  WorkbenchTurnResult,
} from "../providers/mod.ts";
import type { EventInsert, Store } from "../store/mod.ts";
import type { Clock } from "../kernel/mod.ts";
import type {
  Env,
  ResolvedWorkspaceConfig,
  RuntimePolicy,
  WorkspaceConfigResolver,
} from "../config/mod.ts";
import type { WorkbenchTurnParams } from "../providers/mod.ts";
import { StepBudget } from "./step-budget.ts";
import type { BudgetScopes, SessionGrantScopes } from "./session-owner.ts";
import type { ToolHistoryScopes } from "./tool-history.ts";
import type { WorkbenchValidationSummary } from "./runtime-types.ts";

/** The ports a native turn's stages run against. */
export interface NativeTurnPorts {
  store: Store;
  budgetScopes: BudgetScopes;
  /** The sessions' "allow for the rest of the session" grants; absent, none are offered. */
  sessionGrants?: SessionGrantScopes;
  /** The sessions' in-memory tool history; absent, nothing is recorded. */
  toolHistory?: ToolHistoryScopes;
  clock: Clock;
  env: Env;
  /**
   * The provider transport and credential reader, spread into every provider
   * call. The transport is the injected one, else the platform `fetch`
   * guarded by the runtime policy; the reader is empty unless injected, so
   * adapters otherwise use the process environment.
   */
  providerIo: Pick<WorkbenchTurnParams, "fetchFn" | "getEnv">;
  /** The session and daily spend rollup; the store's when absent. */
  fetchSpendBaselines?: (sessionId: string) => Promise<SpendBaselines>;
  /** The compressor seam for a context overflow; none when absent. */
  recoverContextOverflow?: ContextOverflowRecoverer;
  /** The engine's workspace-root anchors, which the file tools verify against. */
  rootAnchors: RootAnchors;
  /** Dials the executor socket for the `bash` tool; see `ToolCatalogPorts`. */
  dialExecutor?: ExecutorDialer;
  /** The runtime's srt sandbox; see `ToolCatalogPorts`. */
  sandbox?: CommandSandbox;
  /** The publish tools' config and ticket registry (BIT-786); see `ToolCatalogPorts`. */
  publish?: PublishEnginePorts;
  gate?: GateRuntimePorts;
  /**
   * The shadow decision gate and its resolved `[decisions]` config; absent
   * (no section, `mode = "off"`, or no enabled hooks) nothing is evaluated
   * and no `decision_evaluated` event is written.
   */
  decisionGate?: DecisionGateServices;
  /** The coordinator dispatch tools' service (BIT-907); see `ToolCatalogPorts`. */
  dispatch?: DispatchEnginePorts;
  /** The runtime policy memory recall is checked against; the base when absent. */
  policy?: RuntimePolicy;
  /**
   * Which configured section applies to the turn's workspace (BIT-982). Absent
   * leaves the boot-time globals in force, exactly as before profiles existed.
   */
  workspaceConfig?: WorkspaceConfigResolver;
}

/** Write one event row through the store's journal. */
export async function commitEvent(
  store: Store,
  event: EventInsert,
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  await store.journal.commit({ events: [event] }, options);
}

export type AuthnEventFields = Pick<
  EventInsert,
  "authn_status" | "authn_mechanism" | "authn_issuer_ref"
>;

export interface TurnSession {
  mode: WorkbenchRuntimeMode;
  /** The operator's prompt as sent, persisted on `session_start`. */
  prompt: string;
  resumingSession: boolean;
  sessionId: string;
  sessionSlug: string;
  traceId: string;
  /** The session-start span: the root every event of this turn hangs below. */
  turnRootSpanId: string;
  /** Clock reading at turn start; durations are measured from it. */
  startedAt: number;
  principalId: string;
  authContext: WorkbenchAuthContext;
  authnEventFields: AuthnEventFields;
  budgetConfig: {
    sessionLimitUsd: number;
    perCallLimitUsd: number;
    dailyLimitUsd: number;
    turnLimitUsd: number;
    runawayStallUsd: number;
  };
  /** Reads the spend already on the books for a session. */
  fetchBaselines: (sessionId: string) => Promise<SpendBaselines>;
  budget: BudgetTracker;
  isNextWork: boolean;
  /** Ask and next-work turns load repo context instead of the companion's. */
  usesRepoAskContext: boolean;
  workletId: string | undefined;
  /** The configured soft step limit, before any extension. */
  maxToolSteps: number;
  /** The hard safety bound, whatever the turn's progress. */
  maxToolStepsCeiling: number;
  /** Whether a productive turn may step past `maxToolSteps`. */
  stepExtension: boolean;
  /** The root the file tools fall back to when no workspace resolves. */
  fallbackRoot: string;
  /** The transport-gated workspace request, persisted on a new session. */
  honoredWorkspace: string | undefined;
  /** The resumed session's stored workspace could not be read. */
  workspaceLookupFailed: boolean;
  /** Presenter narration; silent unless the caller injects one. */
  log: (...parts: unknown[]) => void;
}

/** Failed event writes this turn: counted when best-effort, kept when not. */
export class TurnAudit {
  #skippedEventWrites = 0;
  #fatalEventError: unknown = null;

  get skippedEventWrites(): number {
    return this.#skippedEventWrites;
  }

  /** The first integrity write that failed, or null. */
  get fatalEventError(): unknown {
    return this.#fatalEventError;
  }

  /** Count a best-effort event write that failed. */
  readonly noteSkippedEventWrite = (): void => {
    this.#skippedEventWrites++;
  };

  /**
   * Run an integrity write. A failure is remembered, so the turn cannot hand
   * back a normal receipt with a missing audit or transcript event, and
   * rethrown.
   */
  async writeIntegrity(operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (err) {
      this.#fatalEventError ??= err;
      throw err;
    }
  }
}

/** The model a turn reports on its receipt and error events. */
export interface ReceiptModel {
  displayName: string;
  slug: string;
  tier: 0 | 1 | 2;
  provider?: string;
  api?: string;
}

/** What the stages have reached so far; finalize reads it whatever happened. */
/** How a turn that reached its tool-step limit left its handoff. */
export type StepLimitHandoff =
  | { source: "model" }
  /** The handoff call failed; `failure` is what the error event records. */
  | { source: "notice"; failure: unknown };

/** One tool call, as the fallback notice names it: no arguments, no result. */
export interface RecentToolCall {
  step: number;
  commandId: string;
  outcome: "ok" | "failed" | "refused";
}

export interface ShadowSpend {
  pricedNanoUsd: number;
  reservedNanoUsd: number;
  skipped: number;
  minimumNanoUsd?: number;
  exceededReserve: boolean;
}

export interface TurnState {
  readonly session: TurnSession;
  readonly audit: TurnAudit;
  // buildContext
  workspaceRoot: string;
  workspaceRootIdentity: WorkspaceRootIdentity | undefined;
  /** A requested workspace failed to resolve; see `buildContext`. */
  workspaceResolutionFailed: boolean;
  /** The extra roots admitted for the file tools; empty when none. */
  additionalRoots: readonly AdmittedAdditionalRoot[];
  /**
   * The configuration resolved for this turn's workspace, once the root is
   * known: which gate, publish, sandbox and dispatch sections apply, and
   * whether the operator elevated this workspace's instructions.
   */
  workspaceConfig: ResolvedWorkspaceConfig | undefined;
  systemPrompt: string;
  /** The text the model receives as the user turn. */
  modelPrompt: string;
  contextSourceLines: string[];
  contextBudget: PackedContextSummary | undefined;
  contextProfile: AskContextProfile | undefined;
  historyOmission: HistoryOmissionReceipt | undefined;
  commandRegistry: CommandRegistry;
  commandTools: ReturnType<CommandRegistry["projectTools"]>;
  // route and budget
  selectedForReceipt: ReceiptModel | null;
  selectedForEvents: { slug: string; provider: string; api: string } | null;
  routingReason: string;
  estimatedCostUsd: number;
  // agent loop accounting, across every provider call this turn makes
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  turnInputTokens: number;
  turnOutputTokens: number;
  turnCostUsd: number;
  shadowSpend: ShadowSpend;
  /** The basis of `turnCostUsd`; null until a call is recorded. */
  turnCostBasis: CostBasis | null;
  providerCallOrder: number;
  /** Each recorded agent-loop call's usage, in call order (`tokens.steps`). */
  stepUsage: TurnStepUsage[];
  callTimings: WorkbenchCallTimings | undefined;
  toolSteps: number;
  toolStepLimitReached: boolean;
  /** The step budget's own state; the agent loop is its only writer. */
  stepBudget: StepBudget;
  /**
   * How a turn that reached its tool-step limit left its handoff: "model"
   * when the handoff call answered, "notice" when it failed and the runtime
   * wrote a notice of the last steps. Undefined below the limit.
   */
  stepLimitHandoff: StepLimitHandoff | undefined;
  /** The turn's latest tool calls, oldest first, for the fallback notice. */
  recentToolCalls: RecentToolCall[];
  /** Tool calls that ran without a prompt, by basis (BIT-707). */
  autoApprovals: AutoApprovals;
  /**
   * The first failed call of the latest tool step, with its operator reason;
   * undefined when that step had none. A turn that then ends with no reply
   * says so (`turnEndNotice`).
   */
  lastStepFailure:
    | {
      commandId: string;
      reason: string;
      /** The call was refused (policy, validation or approval) and never ran. */
      refused: boolean;
    }
    | undefined;
  /** Set when the turn ended with no reply after a failed tool step. */
  turnEndNotice: string | undefined;
  finalText: string;
  finalStopReason: WorkbenchTurnResult["stopReason"];
  validation: WorkbenchValidationSummary | undefined;
  /** An unexpected turn error, rethrown after the receipt is written. */
  turnError: unknown;
}

/** A fresh state for a turn `openSession` has opened. */
export function newTurnState(
  session: TurnSession,
  commandRegistry: CommandRegistry,
): TurnState {
  return {
    session,
    audit: new TurnAudit(),
    workspaceRoot: session.fallbackRoot,
    workspaceRootIdentity: undefined,
    workspaceResolutionFailed: false,
    additionalRoots: [],
    workspaceConfig: undefined,
    systemPrompt: "",
    // Prior conversation rides in the transcript as real messages, so the
    // prompt is just the current message.
    modelPrompt: session.prompt,
    contextSourceLines: [],
    contextBudget: undefined,
    contextProfile: undefined,
    historyOmission: undefined,
    commandRegistry,
    commandTools: [],
    selectedForReceipt: null,
    selectedForEvents: null,
    routingReason: "not_selected",
    estimatedCostUsd: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    turnInputTokens: 0,
    turnOutputTokens: 0,
    turnCostUsd: 0,
    shadowSpend: { pricedNanoUsd: 0, reservedNanoUsd: 0, skipped: 0, exceededReserve: false },
    turnCostBasis: null,
    providerCallOrder: 0,
    stepUsage: [],
    callTimings: undefined,
    toolSteps: 0,
    toolStepLimitReached: false,
    stepBudget: new StepBudget({
      softLimit: session.maxToolSteps,
      ceiling: session.maxToolStepsCeiling,
      extension: session.stepExtension,
    }),
    stepLimitHandoff: undefined,
    recentToolCalls: [],
    autoApprovals: { allowlist: 0, sessionGrant: 0 },
    lastStepFailure: undefined,
    turnEndNotice: undefined,
    finalText: "",
    finalStopReason: "error",
    validation: undefined,
    turnError: null,
  };
}

/**
 * The turn's cost basis after one more recorded provider call. The turn is
 * `provider_billed` only while every call in it was; one estimated call, an
 * agent-loop or a compression call alike, makes the whole total an estimate.
 */
export function foldCostBasis(
  turn: CostBasis | null,
  call: CostBasis | undefined,
): CostBasis {
  const next = call ?? "catalog_estimate";
  return (turn ?? next) === "provider_billed" && next === "provider_billed"
    ? "provider_billed"
    : "catalog_estimate";
}

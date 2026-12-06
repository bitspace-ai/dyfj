// Dispatched child sessions (BIT-907): the runtime service behind the four
// coordinator tools (`dispatch/start`, `dispatch/wait`, `dispatch/read` and
// `dispatch/send`).
//
// This service is the single writer of live child state per coordinator
// session. Child turns run headless (`HeadlessTurns`) under `ParkedApprovals`,
// never under the coordinator's client approver. Width counts children in
// `running`, `awaiting_approval` or `idle`, releasing `idle` slots after 30
// minutes (the same way an idle external-agent handle is released).

import { createHash } from "node:crypto";
import {
  type CodexReasoningEffort,
  type DispatchConfig,
  type Env,
  processEnv,
} from "../config/mod.ts";
import {
  type DispatchRecord,
  DomainError,
  summarizeError,
  type WorkbenchAuthContext,
  type WorkbenchRuntimeEvent,
  type WorkbenchSessionEvent,
} from "../contract/mod.ts";
import type { DispatchEnginePorts } from "../engine/mod.ts";
import {
  type Clock,
  generateSpanId,
  generateULID,
  sanitizeBoundaryText,
  systemClock,
} from "../kernel/mod.ts";
import { loadWorkbenchModels, type WorkbenchModel } from "../providers/mod.ts";
import { dispatchStartedEvent, type Store } from "../store/mod.ts";
import {
  CommandExecutionError,
  DISPATCH_LABEL_PATTERN,
  type DispatchChildState,
  type DispatchReadInput,
  type DispatchReadResult,
  type DispatchSendInput,
  type DispatchSendResult,
  type DispatchSessionPorts,
  type DispatchSettledChild,
  type DispatchStartInput,
  type DispatchStartPlan,
  type DispatchStartResult,
  type DispatchWaitInput,
  type DispatchWaitResult,
  projectChildTurnsForRead,
  renderCoordinatorMessage,
} from "../tools/mod.ts";
import {
  emitChildApprovalParked,
  emitChildSettled,
} from "./dispatch-events.ts";
import {
  buildChildTurnBody,
  classifyTurnFailure,
  classifyTurnReceipt,
  type DispatchedChildSnapshot,
  planDispatchStart,
  projectDispatchedChildren,
  revalidateChildPaths,
} from "./dispatch-plan.ts";
import type { HeadlessTurn, HeadlessTurns } from "./headless-turn.ts";
import type {
  ParkedApprovalChange,
  ParkedApprovals,
} from "./parked-approvals.ts";

/** Idle release horizon for a dispatched child slot: 30 minutes. */
export const DEFAULT_DISPATCH_IDLE_TTL_MS = 30 * 60_000;

export interface DispatchServerOptions {
  config: DispatchConfig;
  clock?: Clock;
  idleTtlMs?: number;
}

export interface DispatchServiceDeps {
  config: DispatchConfig;
  store: () => Store;
  headlessTurns: () => HeadlessTurns;
  parkedApprovals: ParkedApprovals;
  fetchSessionEvents: (
    input: { sessionId: string },
  ) => Promise<WorkbenchSessionEvent[]>;
  loadModels?: () => Promise<WorkbenchModel[]>;
  releaseExternalAgentSession?: (sessionId: string) => Promise<void>;
  notifySessionEvent?: (
    sessionId: string,
    event: WorkbenchRuntimeEvent,
  ) => void;
  env?: Env;
  trustWorkspaceInstructions?: boolean;
  defaultCodexReasoningEffort?: CodexReasoningEffort;
  clock?: Clock;
  idleTtlMs?: number;
}

interface CoordinatorContext {
  parentSessionId: string;
  traceId: string;
  turnRootSpanId: string;
  principalId: string;
  authContext: WorkbenchAuthContext;
  depth: number;
  abortSignal?: AbortSignal;
  /**
   * The dispatch section that applies to this coordinator's workspace: its
   * `[[workspaces]]` profile's, when it declares one, else the global
   * `[dispatch]`. Null means this workspace has no dispatch section, so no
   * child tools are bound; absent keeps the runtime's boot-time config, which
   * is what a runtime with no profiles passes.
   */
  config?: DispatchConfig | null;
}

interface StartingReservation {
  label: string;
  workspace: string;
}

interface ChildEntry {
  readonly sessionId: string;
  readonly parentSessionId: string;
  readonly label: string;
  readonly model: string;
  readonly effort: string | null;
  readonly route: "native" | "acp";
  readonly family: string | null;
  readonly workspace: string;
  readonly roots: readonly string[];
  readonly approvePaid: boolean;
  state: DispatchChildState;
  turnInFlight: boolean;
  released: boolean;
  /** Started, but its `dispatch_started` record could not be written. */
  abandoned: boolean;
  idleSinceMs: number | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

function isLiveChild(entry: ChildEntry): boolean {
  // An abandoned child holds its slot until its turn has actually ended.
  if (entry.abandoned) return entry.turnInFlight;
  if (entry.state === "running" || entry.state === "awaiting_approval") {
    return true;
  }
  return entry.state === "idle" && !entry.released;
}

/** Whether two resolved launch plans pin the same child launch. */
function sameStartPlan(a: DispatchStartPlan, b: DispatchStartPlan): boolean {
  return a.label === b.label && a.model === b.model && a.effort === b.effort &&
    a.route === b.route && a.family === b.family && a.workspace === b.workspace &&
    a.approvePaid === b.approvePaid && a.roots.length === b.roots.length &&
    a.roots.every((root, i) => root === b.roots[i]);
}

export class DispatchService implements DispatchEnginePorts {
  readonly #config: DispatchConfig;
  readonly #store: () => Store;
  readonly #headlessTurns: () => HeadlessTurns;
  readonly #parkedApprovals: ParkedApprovals;
  readonly #fetchSessionEvents: DispatchServiceDeps["fetchSessionEvents"];
  readonly #loadModels?: () => Promise<WorkbenchModel[]>;
  readonly #releaseExternalAgentSession?: (sessionId: string) => Promise<void>;
  readonly #notifySessionEvent?: (
    sessionId: string,
    event: WorkbenchRuntimeEvent,
  ) => void;
  readonly #env: Env;
  readonly #trustWorkspaceInstructions: boolean;
  readonly #defaultCodexReasoningEffort: CodexReasoningEffort;
  readonly #clock: Clock;
  readonly #idleTtlMs: number;
  readonly #unsubscribeParked: () => void;

  readonly #childrenByCoordinator = new Map<string, ChildEntry[]>();
  readonly #byChildSessionId = new Map<string, ChildEntry>();
  readonly #startingByCoordinator = new Map<string, Set<StartingReservation>>();
  readonly #waitersByCoordinator = new Map<string, Set<() => void>>();
  #closed = false;

  constructor(deps: DispatchServiceDeps) {
    this.#config = deps.config;
    this.#store = deps.store;
    this.#headlessTurns = deps.headlessTurns;
    this.#parkedApprovals = deps.parkedApprovals;
    this.#fetchSessionEvents = deps.fetchSessionEvents;
    this.#loadModels = deps.loadModels;
    this.#releaseExternalAgentSession = deps.releaseExternalAgentSession;
    this.#notifySessionEvent = deps.notifySessionEvent;
    this.#env = deps.env ?? processEnv;
    this.#trustWorkspaceInstructions = deps.trustWorkspaceInstructions === true;
    this.#defaultCodexReasoningEffort =
      deps.defaultCodexReasoningEffort ?? "medium";
    this.#clock = deps.clock ?? systemClock;
    this.#idleTtlMs = deps.idleTtlMs ?? DEFAULT_DISPATCH_IDLE_TTL_MS;

    this.#unsubscribeParked = this.#parkedApprovals.subscribe((change) => {
      this.#onParkedApprovalChange(change);
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#unsubscribeParked();
    for (const entry of this.#byChildSessionId.values()) {
      this.#clearIdleTimer(entry);
    }
    this.#waitersByCoordinator.clear();
  }

  /** Read-only snapshot of one coordinator session's dispatched children. */
  listChildren(parentSessionId: string): DispatchedChildSnapshot[] {
    return projectDispatchedChildren(this.#childrenByCoordinator.get(parentSessionId) ?? [], this.#parkedApprovals);
  }

  forSession(
    context: CoordinatorContext,
  ): DispatchSessionPorts | undefined {
    if (this.#closed || context.depth !== 0) return undefined;
    // Null: this workspace's profile declares no dispatch section, so a
    // coordinator here starts no children even though the runtime owns the
    // service and another workspace's profile configured it.
    if (context.config === null) return undefined;
    return {
      config: context.config ?? this.#config,
      depth: context.depth,
      abortSignal: context.abortSignal,
      checkStart: (input) => this.#checkStart(context, input),
      start: (input, approved) => this.#start(context, input, approved),
      wait: (input, signal) => this.#wait(context, input, signal),
      read: (input) => this.#read(context, input),
      checkSend: (child) => this.#checkSend(context, child),
      send: (input) => this.#send(context, input),
    };
  }

  #onParkedApprovalChange(change: ParkedApprovalChange): void {
    if (this.#closed) return;
    const entry = this.#byChildSessionId.get(change.sessionId);
    if (entry === undefined || !entry.turnInFlight) return;
    if (change.hasPending) {
      const changed = entry.state !== "awaiting_approval";
      entry.state = "awaiting_approval";
      if (change.newlyParked) {
        emitChildApprovalParked(this.#notifySessionEvent, this.#closed, entry);
      }
      if (changed || change.newlyParked) {
        this.#wakeWaiters(entry.parentSessionId);
      }
      return;
    }
    if (entry.state === "awaiting_approval") {
      entry.state = "running";
      this.#wakeWaiters(entry.parentSessionId);
    }
  }

  #sweepIdle(parentSessionId?: string): void {
    const now = this.#clock.now();
    const lists = parentSessionId === undefined
      ? this.#childrenByCoordinator.values()
      : [this.#childrenByCoordinator.get(parentSessionId) ?? []];
    for (const entries of lists) {
      for (const entry of entries) {
        if (
          entry.state === "idle" &&
          !entry.released &&
          entry.idleSinceMs !== null &&
          now - entry.idleSinceMs >= this.#idleTtlMs
        ) {
          this.#releaseIdleSlot(entry);
        }
      }
    }
  }

  #releaseIdleSlot(entry: ChildEntry): void {
    if (entry.released) return;
    entry.released = true;
    this.#clearIdleTimer(entry);
    void this.#releaseExternalAgentSession?.(entry.sessionId).catch(() => {});
  }

  #armIdleTimer(entry: ChildEntry): void {
    this.#clearIdleTimer(entry);
    entry.idleSinceMs = this.#clock.now();
    if (this.#idleTtlMs <= 0) {
      this.#releaseIdleSlot(entry);
      return;
    }
    const timer = setTimeout(() => {
      if (this.#closed) return;
      if (entry.state === "idle" && !entry.released) {
        this.#releaseIdleSlot(entry);
      }
    }, this.#idleTtlMs);
    timer.unref?.();
    entry.idleTimer = timer;
  }

  #clearIdleTimer(entry: ChildEntry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  #liveChildren(parentSessionId: string): ChildEntry[] {
    this.#sweepIdle(parentSessionId);
    const entries = this.#childrenByCoordinator.get(parentSessionId) ?? [];
    return entries.filter(isLiveChild);
  }

  #startingReservations(parentSessionId: string): Set<StartingReservation> {
    return this.#startingByCoordinator.get(parentSessionId) ?? new Set();
  }

  #findChildByLabel(
    parentSessionId: string,
    label: string,
  ): ChildEntry | undefined {
    this.#sweepIdle(parentSessionId);
    const entries = this.#childrenByCoordinator.get(parentSessionId);
    if (entries === undefined || entries.length === 0) return undefined;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].label === label && isLiveChild(entries[i])) {
        return entries[i];
      }
    }
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].label === label) {
        return entries[i];
      }
    }
    return undefined;
  }

  #allActiveChildrenForWait(parentSessionId: string): ChildEntry[] {
    this.#sweepIdle(parentSessionId);
    const entries = this.#childrenByCoordinator.get(parentSessionId) ?? [];
    const latestByLabel = new Map<string, ChildEntry>();
    for (const entry of entries) {
      if (entry.released) continue;
      latestByLabel.set(entry.label, entry);
    }
    return [...latestByLabel.values()];
  }

  #wakeWaiters(parentSessionId: string): void {
    const waiters = this.#waitersByCoordinator.get(parentSessionId);
    if (waiters === undefined || waiters.size === 0) return;
    for (const wake of [...waiters]) {
      wake();
    }
  }

  async #resolveCatalog(): Promise<WorkbenchModel[]> {
    if (this.#loadModels !== undefined) {
      return await this.#loadModels();
    }
    return await loadWorkbenchModels(this.#store().models);
  }

  async #checkStart(
    context: CoordinatorContext,
    input: DispatchStartInput,
  ): Promise<{ plan: DispatchStartPlan } | { refusal: string }> {
    if (this.#closed) {
      return { refusal: "the runtime is shutting down" };
    }
    if (context.depth !== 0) {
      return {
        refusal: "child sessions cannot dispatch further child sessions",
      };
    }
    if (!DISPATCH_LABEL_PATTERN.test(input.label)) {
      return { refusal: "label must match ^[a-z0-9][a-z0-9-]{0,31}$" };
    }

    const live = this.#liveChildren(context.parentSessionId);
    const starting = this.#startingReservations(context.parentSessionId);
    const config = context.config ?? this.#config;
    if (live.length + starting.size >= config.maxChildren) {
      return {
        refusal:
          `dispatch width limit reached (${config.maxChildren} live ` +
          "children per coordinator session)",
      };
    }
    if (
      live.some((child) => child.label === input.label) ||
      [...starting].some((item) => item.label === input.label)
    ) {
      return {
        refusal:
          `child label "${sanitizeBoundaryText(input.label, 64)}" is already ` +
          "in use by a live child of this coordinator",
      };
    }

    const occupiedWorkspaces = new Set<string>([
      ...live.map((child) => child.workspace),
      ...[...starting].map((item) => item.workspace),
    ]);

    return await planDispatchStart({
      config,
      env: this.#env,
      input,
      loadCatalog: () => this.#resolveCatalog(),
      occupiedWorkspaces,
      trustWorkspaceInstructions: this.#trustWorkspaceInstructions,
      defaultCodexReasoningEffort: this.#defaultCodexReasoningEffort,
    });
  }

  async #commitDispatchStarted(
    context: CoordinatorContext,
    childSessionId: string,
    plan: DispatchStartPlan,
    dispatchRecord: DispatchRecord,
  ): Promise<void> {
    const coordinatorPayload = JSON.stringify({
      childSessionId,
      ...dispatchRecord,
    });
    await this.#store().journal.commit({
      events: [
        dispatchStartedEvent({
          event_id: generateULID(),
          session_id: context.parentSessionId,
          trace_id: context.traceId,
          span_id: generateSpanId(),
          parent_span_id: context.turnRootSpanId,
          principal_id: context.principalId,
          principal_type: "agent",
          action: "dispatch",
          resource: childSessionId,
          authz_basis: context.authContext.authzBasis,
          authn_status: context.authContext.authnStatus,
          authn_mechanism: context.authContext.authnMechanism,
          authn_issuer_ref: context.authContext.authnIssuerRef,
          lineage_depth: 1,
          lineage_label: plan.label,
          model_id: plan.model,
          reasoning_effort: plan.effort,
          turn_route: plan.route,
          model_family: plan.family,
          tool_arguments: coordinatorPayload,
          content: coordinatorPayload,
        }),
      ],
    });
  }

  async #start(
    context: CoordinatorContext,
    input: DispatchStartInput,
    approved: DispatchStartPlan,
  ): Promise<DispatchStartResult> {
    const checked = await this.#checkStart(context, input);
    if ("refusal" in checked) {
      throw new CommandExecutionError(checked.refusal);
    }
    const { plan } = checked;
    // The operator approved `approved`. A path retargeted (a symlink, say) or
    // a catalog change while the prompt was open would launch something else,
    // so the launch is refused unless the fresh plan is the approved one.
    if (!sameStartPlan(plan, approved)) {
      throw new CommandExecutionError(
        `child "${sanitizeBoundaryText(plan.label, 64)}" was not started: ` +
          "its launch plan changed after approval (workspace, roots, model, " +
          "effort, route or paid posture); start it again to review the new plan",
      );
    }

    let startingSet = this.#startingByCoordinator.get(context.parentSessionId);
    if (startingSet === undefined) {
      startingSet = new Set();
      this.#startingByCoordinator.set(context.parentSessionId, startingSet);
    }
    const reservation: StartingReservation = {
      label: plan.label,
      workspace: plan.workspace,
    };
    startingSet.add(reservation);

    const taskSha256 = createHash("sha256")
      .update(input.task, "utf8")
      .digest("hex");
    const dispatchRecord: DispatchRecord = {
      parentSessionId: context.parentSessionId,
      depth: 1,
      label: plan.label,
      model: plan.model,
      effort: plan.effort,
      route: plan.route,
      family: plan.family,
      workspace: plan.workspace,
      roots: [...plan.roots],
      taskSha256,
    };
    const body = buildChildTurnBody({
      prompt: renderCoordinatorMessage({
        fromSessionId: context.parentSessionId,
        text: input.task,
      }),
      workspace: plan.workspace,
      roots: plan.roots,
      model: plan.model,
      route: plan.route,
      effort: plan.effort,
      approvePaid: plan.approvePaid,
    });

    let registeredEntry: ChildEntry | undefined;
    const registerChild = (childSessionId: string): ChildEntry => {
      if (registeredEntry !== undefined) return registeredEntry;
      const entry: ChildEntry = {
        sessionId: childSessionId,
        parentSessionId: context.parentSessionId,
        label: plan.label,
        model: plan.model,
        effort: plan.effort,
        route: plan.route,
        family: plan.family,
        workspace: plan.workspace,
        roots: [...plan.roots],
        approvePaid: plan.approvePaid,
        state: this.#parkedApprovals.hasPending(childSessionId)
          ? "awaiting_approval"
          : "running",
        turnInFlight: true,
        released: false,
        abandoned: false,
        idleSinceMs: null,
        idleTimer: null,
      };
      registeredEntry = entry;
      this.#byChildSessionId.set(childSessionId, entry);
      let list = this.#childrenByCoordinator.get(context.parentSessionId);
      if (list === undefined) {
        list = [];
        this.#childrenByCoordinator.set(context.parentSessionId, list);
      }
      list.push(entry);
      startingSet.delete(reservation);
      if (startingSet.size === 0) {
        this.#startingByCoordinator.delete(context.parentSessionId);
      }
      return entry;
    };

    try {
      const started = this.#headlessTurns().start(body, {
        dispatchRecord,
        onSessionRecorded: (childSessionId) => {
          registerChild(childSessionId);
        },
      });
      if ("error" in started) {
        throw new CommandExecutionError(started.error);
      }
      const childSessionId = await started.recorded;
      const entry = registerChild(childSessionId);
      this.#attachTurnSettlement(entry, started);
      try {
        await this.#commitDispatchStarted(
          context,
          childSessionId,
          plan,
          dispatchRecord,
        );
      } catch (error) {
        throw this.#abandonUnrecordedChild(entry, started, error);
      }

      return {
        child: { sessionId: childSessionId, label: plan.label },
        model: plan.model,
        effort: plan.effort,
        route: plan.route,
        family: plan.family,
        workspace: plan.workspace,
        state: "running",
      };
    } catch (error) {
      startingSet.delete(reservation);
      if (startingSet.size === 0) {
        this.#startingByCoordinator.delete(context.parentSessionId);
      }
      if (error instanceof CommandExecutionError) throw error;
      if (error instanceof DomainError) {
        throw new CommandExecutionError(error.message);
      }
      throw new CommandExecutionError(
        `failed to start child "${sanitizeBoundaryText(plan.label, 64)}": ${
          summarizeError(error)
        }`,
      );
    }
  }

  /**
   * The child was started but its coordinator-side `dispatch_started` record
   * could not be written. An unrecorded child must not keep running or be
   * reused: request cancellation of its turn, keep its slot only until that
   * turn ends, and return an error that names the child session and says
   * whether the cancellation took effect. A turn that already ended keeps the
   * state it ended in.
   */
  #abandonUnrecordedChild(
    entry: ChildEntry,
    turn: HeadlessTurn,
    error: unknown,
  ): CommandExecutionError {
    entry.abandoned = true;
    entry.released = true;
    this.#clearIdleTimer(entry);
    let outcome: string;
    if (!entry.turnInFlight) {
      // The turn already settled; settlement will not run again to drop the
      // warm external-agent handle.
      void this.#releaseExternalAgentSession?.(entry.sessionId).catch(() => {});
      outcome = `Its turn had already ended (${entry.state}); its slot was released.`;
    } else if (turn.ticket.cancel()) {
      entry.state = "cancelled";
      outcome =
        "Cancellation of its turn was requested; its slot is freed when the " +
        "turn ends.";
    } else {
      outcome =
        "Cancellation of its turn was declined, so it may still finish; its " +
        "slot is freed when the turn ends.";
    }
    this.#wakeWaiters(entry.parentSessionId);
    return new CommandExecutionError(
      `child "${sanitizeBoundaryText(entry.label, 64)}" (session ` +
        `${entry.sessionId}) started, but its dispatch record could not be ` +
        `written: ${summarizeError(error)}. ${outcome} Nothing else was started.`,
    );
  }

  #attachTurnSettlement(entry: ChildEntry, turn: HeadlessTurn): void {
    void turn.result.then(
      (receipt) => {
        entry.turnInFlight = false;
        const next = classifyTurnReceipt(receipt);
        entry.state = entry.state === "cancelled" && entry.abandoned
          ? "cancelled"
          : next;
        if (next === "idle" && !entry.abandoned) {
          this.#armIdleTimer(entry);
        } else {
          this.#clearIdleTimer(entry);
          void this.#releaseExternalAgentSession?.(entry.sessionId).catch(
            () => {},
          );
        }
        this.#wakeWaiters(entry.parentSessionId);
        emitChildSettled(this.#notifySessionEvent, this.#closed, entry);
      },
      (error: unknown) => {
        entry.turnInFlight = false;
        entry.state = classifyTurnFailure(error, turn.ticket.signal.aborted);
        this.#clearIdleTimer(entry);
        void this.#releaseExternalAgentSession?.(entry.sessionId).catch(
          () => {},
        );
        this.#wakeWaiters(entry.parentSessionId);
        emitChildSettled(this.#notifySessionEvent, this.#closed, entry);
      },
    );
  }

  #resolveWaitTargets(
    parentSessionId: string,
    children: DispatchWaitInput["children"],
  ): ChildEntry[] {
    if (children === "all") {
      return this.#allActiveChildrenForWait(parentSessionId);
    }
    const resolved: ChildEntry[] = [];
    const seen = new Set<string>();
    for (const label of children) {
      if (seen.has(label)) continue;
      seen.add(label);
      const entry = this.#findChildByLabel(parentSessionId, label);
      if (entry === undefined) {
        throw new CommandExecutionError(
          `unknown child "${sanitizeBoundaryText(label, 64)}"`,
        );
      }
      resolved.push(entry);
    }
    return resolved;
  }

  #partitionTargets(targets: readonly ChildEntry[]): {
    settled: DispatchSettledChild[];
    pending: string[];
  } {
    const settled: DispatchSettledChild[] = [];
    const pending: string[] = [];
    for (const entry of targets) {
      const effectiveState: DispatchChildState =
        entry.turnInFlight && this.#parkedApprovals.hasPending(entry.sessionId)
          ? "awaiting_approval"
          : entry.state;
      if (effectiveState === "running") {
        pending.push(entry.label);
      } else {
        settled.push({
          label: entry.label,
          sessionId: entry.sessionId,
          state: effectiveState,
        });
      }
    }
    return { settled, pending };
  }

  async #wait(
    context: CoordinatorContext,
    input: DispatchWaitInput,
    signal?: AbortSignal,
  ): Promise<DispatchWaitResult> {
    if (context.depth !== 0) {
      throw new CommandExecutionError(
        "child sessions cannot wait on dispatched children",
      );
    }
    const maxWaitSeconds = (context.config ?? this.#config).maxWaitSeconds;
    if (
      !Number.isInteger(input.timeoutSeconds) ||
      input.timeoutSeconds < 1 ||
      input.timeoutSeconds > maxWaitSeconds
    ) {
      throw new CommandExecutionError(
        `timeoutSeconds must be an integer between 1 and ${maxWaitSeconds}`,
      );
    }

    const effectiveSignal = signal ?? context.abortSignal;
    effectiveSignal?.throwIfAborted();

    const targets = this.#resolveWaitTargets(
      context.parentSessionId,
      input.children,
    );
    const isSatisfied = (partition: {
      settled: DispatchSettledChild[];
      pending: string[];
    }): boolean => {
      if (targets.length === 0) return true;
      return input.mode === "any"
        ? partition.settled.length > 0
        : partition.pending.length === 0;
    };

    const initial = this.#partitionTargets(targets);
    if (isSatisfied(initial)) {
      return { ...initial, timedOut: false };
    }

    return await new Promise<DispatchWaitResult>((resolve, reject) => {
      let finished = false;
      let waiterSet = this.#waitersByCoordinator.get(context.parentSessionId);
      if (waiterSet === undefined) {
        waiterSet = new Set();
        this.#waitersByCoordinator.set(context.parentSessionId, waiterSet);
      }

      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        effectiveSignal?.removeEventListener("abort", onAbort);
        const current = this.#waitersByCoordinator.get(context.parentSessionId);
        if (current !== undefined) {
          current.delete(onStateChange);
          if (current.size === 0) {
            this.#waitersByCoordinator.delete(context.parentSessionId);
          }
        }
      };

      const onStateChange = () => {
        const next = this.#partitionTargets(targets);
        if (!isSatisfied(next)) return;
        cleanup();
        resolve({ ...next, timedOut: false });
      };

      const onAbort = () => {
        cleanup();
        reject(
          effectiveSignal?.reason instanceof Error
            ? effectiveSignal.reason
            : new DOMException("The operation was aborted.", "AbortError"),
        );
      };

      const timer = setTimeout(() => {
        const current = this.#partitionTargets(targets);
        cleanup();
        resolve({
          ...current,
          timedOut: !isSatisfied(current),
        });
      }, input.timeoutSeconds * 1000);

      waiterSet.add(onStateChange);
      effectiveSignal?.addEventListener("abort", onAbort, { once: true });
      if (effectiveSignal?.aborted) {
        onAbort();
        return;
      }
      onStateChange();
    });
  }

  async #read(
    context: CoordinatorContext,
    input: DispatchReadInput,
  ): Promise<DispatchReadResult> {
    if (context.depth !== 0) {
      throw new CommandExecutionError(
        "child sessions cannot read dispatched children",
      );
    }
    const entry = this.#findChildByLabel(context.parentSessionId, input.child);
    if (entry === undefined) {
      throw new CommandExecutionError(
        `unknown child "${sanitizeBoundaryText(input.child, 64)}"`,
      );
    }

    const events = await this.#fetchSessionEvents({ sessionId: entry.sessionId });
    const turns = projectChildTurnsForRead(events, {
      turns: input.turns,
      includeToolEvents: input.toolEvents,
    });
    const effectiveState: DispatchChildState =
      entry.turnInFlight && this.#parkedApprovals.hasPending(entry.sessionId)
        ? "awaiting_approval"
        : entry.state;

    return {
      origin: "child_session",
      child: {
        sessionId: entry.sessionId,
        label: entry.label,
        parentSessionId: entry.parentSessionId,
      },
      model: entry.model,
      effort: entry.effort,
      route: entry.route,
      family: entry.family,
      state: effectiveState,
      turns,
    };
  }

  async #checkSend(
    context: CoordinatorContext,
    childLabel: string,
  ): Promise<string | null> {
    if (this.#closed) return "the runtime is shutting down";
    if (context.depth !== 0) {
      return "child sessions cannot send messages to dispatched children";
    }
    const entry = this.#findChildByLabel(context.parentSessionId, childLabel);
    if (entry === undefined) {
      return `unknown child "${sanitizeBoundaryText(childLabel, 64)}"`;
    }
    const safeLabel = sanitizeBoundaryText(entry.label, 64);
    if (
      entry.state === "awaiting_approval" ||
      this.#parkedApprovals.hasPending(entry.sessionId)
    ) {
      return (
        `child "${safeLabel}" is waiting for operator approval; nothing was ` +
        `sent (answer via dyfj --session ${entry.sessionId})`
      );
    }
    if (entry.abandoned) {
      return (
        `child "${safeLabel}" has no dispatch record (writing it failed at ` +
        "start) and cannot accept a follow-up"
      );
    }
    if (entry.turnInFlight || entry.state === "running") {
      return `child "${safeLabel}" is currently running a turn`;
    }
    if (entry.released) {
      return (
        `child "${safeLabel}" is no longer live (released after 30 minutes ` +
        "idle)"
      );
    }
    if (entry.state !== "idle") {
      return `child "${safeLabel}" is ${entry.state} and cannot accept a follow-up`;
    }
    const pathRefusal = await revalidateChildPaths({
      config: context.config ?? this.#config,
      env: this.#env,
      workspace: entry.workspace,
      roots: entry.roots,
    });
    if (pathRefusal !== null) {
      return `child "${safeLabel}" cannot accept a follow-up: ${pathRefusal}`;
    }
    return null;
  }

  async #send(
    context: CoordinatorContext,
    input: DispatchSendInput,
  ): Promise<DispatchSendResult> {
    const refusal = await this.#checkSend(context, input.child);
    if (refusal !== null) {
      throw new CommandExecutionError(refusal);
    }
    const entry = this.#findChildByLabel(context.parentSessionId, input.child);
    if (entry === undefined) {
      throw new CommandExecutionError(
        `unknown child "${sanitizeBoundaryText(input.child, 64)}"`,
      );
    }

    this.#clearIdleTimer(entry);
    entry.state = "running";
    entry.turnInFlight = true;

    const body = buildChildTurnBody({
      sessionId: entry.sessionId,
      prompt: renderCoordinatorMessage({
        fromSessionId: context.parentSessionId,
        text: input.message,
      }),
      workspace: entry.workspace,
      roots: entry.roots,
      model: entry.model,
      route: entry.route,
      effort: entry.effort,
      approvePaid: entry.approvePaid,
    });

    const started = this.#headlessTurns().start(body);
    if ("error" in started) {
      entry.turnInFlight = false;
      entry.state = "idle";
      this.#armIdleTimer(entry);
      throw new CommandExecutionError(started.error);
    }

    try {
      await started.recorded;
    } catch (error) {
      entry.turnInFlight = false;
      entry.state = classifyTurnFailure(error, started.ticket.signal.aborted);
      // The settlement handler that drops a warm external-agent handle is not
      // attached yet, so drop it here.
      void this.#releaseExternalAgentSession?.(entry.sessionId).catch(() => {});
      this.#wakeWaiters(entry.parentSessionId);
      if (error instanceof DomainError) {
        throw new CommandExecutionError(error.message);
      }
      throw new CommandExecutionError(
        `failed to send follow-up to "${
          sanitizeBoundaryText(entry.label, 64)
        }": ${summarizeError(error)}`,
      );
    }

    if (this.#parkedApprovals.hasPending(entry.sessionId)) {
      entry.state = "awaiting_approval";
    }
    this.#attachTurnSettlement(entry, started);

    return {
      child: entry.label,
      state: "running",
    };
  }
}

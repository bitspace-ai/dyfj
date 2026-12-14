import { systemClock } from "../kernel/mod.ts";
import {
  type AcpRunnerSelection,
  DomainError,
  type ExternalAgentWorkbenchRuntimeResult,
} from "../contract/mod.ts";
import { baseRuntimePolicy, guardedFetch, processEnv } from "../config/mod.ts";
import { createCommandRegistry } from "../tools/mod.ts";
import type { ObservedCallContext } from "./observed-call.ts";
import { resolveRoute } from "./route.ts";
import {
  explainSessionModelFailure,
  withSessionModel,
} from "./session-model.ts";
import type {
  ExternalAgentRunner,
  NativeWorkbenchRuntimeResult,
  WorkbenchRuntimeInput,
  WorkbenchRuntimeResult,
  WorkbenchRuntimeServices,
} from "./runtime-types.ts";
import { openSession, recordNewSession } from "./open-session.ts";
import { buildContext } from "./build-context.ts";
import {
  commitEvent,
  type NativeTurnPorts,
  newTurnState,
} from "./turn-state.ts";
import { budgetGate } from "./budget-gate.ts";
import type { RoutedTurn } from "./routed-turn.ts";
import { loadTranscript } from "./load-transcript.ts";
import { agentLoop } from "./agent-loop.ts";
import { completeTurn, failTurn, finalize } from "./finalize.ts";
import { resolveWorkspaceTrust } from "./workspace-trust.ts";
import {
  decisionHookEnabled,
  runPreTurnShadow,
} from "./decision-gate.ts";

function requireExternalAgentRunner(
  services: WorkbenchRuntimeServices | undefined,
): ExternalAgentRunner {
  const runner = services?.externalAgentRunner;
  if (runner === undefined) {
    throw new DomainError("No external-agent runner is configured");
  }
  return runner;
}

export function runWorkbenchRuntime(
  runtimeInput: WorkbenchRuntimeInput & { runner: AcpRunnerSelection },
  services: WorkbenchRuntimeServices & {
    externalAgentRunner: ExternalAgentRunner;
  },
): Promise<ExternalAgentWorkbenchRuntimeResult>;
export function runWorkbenchRuntime(
  runtimeInput: WorkbenchRuntimeInput & { runner?: undefined },
  services: WorkbenchRuntimeServices,
): Promise<NativeWorkbenchRuntimeResult>;
export function runWorkbenchRuntime(
  runtimeInput: WorkbenchRuntimeInput,
  services: WorkbenchRuntimeServices,
): Promise<WorkbenchRuntimeResult>;
export async function runWorkbenchRuntime(
  requested: WorkbenchRuntimeInput,
  services: WorkbenchRuntimeServices,
): Promise<WorkbenchRuntimeResult> {
  const runtimeInput = await withSessionModel(requested, services.store.events);
  // A workspace profile may elevate or decline this workspace's instructions
  // even where the operator's global setting says otherwise, and the ACP route
  // is decided before any session or context exists. So the same decision the
  // context stage makes is resolved here, once, and both the route's trust
  // check and the ACP runner read it: a profile cannot be bypassed by picking
  // a route, in either direction.
  const workspaceTrust = await resolveWorkspaceTrust(runtimeInput, services);
  const route = await resolveRoute({
    ...runtimeInput,
    trustWorkspaceInstructions: workspaceTrust.trusted,
  }, services.store.models).catch(
    (error) => explainSessionModelFailure(runtimeInput, error),
  );
  if (route.runner === "acp") {
    return await requireExternalAgentRunner(services).run({
      ...runtimeInput,
      trustWorkspaceInstructions: workspaceTrust.trusted,
      // The runner re-checks this against the workspace it finally resolves:
      // the path can change between here and the launch (a symlink swapped
      // while the paid preflight was on screen), and a decision made about one
      // directory must never stand for another.
      ...(workspaceTrust.workspace === undefined
        ? {}
        : {
          workspaceTrust: {
            trusted: workspaceTrust.trusted,
            workspace: workspaceTrust.workspace,
          },
        }),
      routingOptions: route.routingOptions,
      runner: route.selection,
      ...(route.catalogModelSlug === undefined
        ? {}
        : { catalogModelSlug: route.catalogModelSlug }),
    });
  }

  const policy = services.policy ?? baseRuntimePolicy();
  return await runNativeWorkbenchRuntime(runtimeInput, {
    store: services.store,
    budgetScopes: services.budgetScopes,
    ...(services.sessionGrants === undefined
      ? {}
      : { sessionGrants: services.sessionGrants }),
    ...(services.toolHistory === undefined
      ? {}
      : { toolHistory: services.toolHistory }),
    rootAnchors: services.rootAnchors,
    ...(services.dialExecutor === undefined
      ? {}
      : { dialExecutor: services.dialExecutor }),
    ...(services.sandbox === undefined ? {} : { sandbox: services.sandbox }),
    ...(services.gate === undefined ? {} : { gate: services.gate }),
    ...(services.decisionGate === undefined
      ? {}
      : { decisionGate: services.decisionGate }),
    ...(services.publish === undefined ? {} : { publish: services.publish }),
    ...(services.dispatch === undefined ? {} : { dispatch: services.dispatch }),
    ...(services.workspaceConfig === undefined
      ? {}
      : { workspaceConfig: services.workspaceConfig }),
    clock: services.clock ?? systemClock,
    env: services.env ?? processEnv,
    policy,
    providerIo: {
      fetchFn: services.http ?? guardedFetch(policy),
      ...(services.env === undefined
        ? {}
        : { getEnv: (name: string) => services.env?.get(name) }),
    },
    fetchSpendBaselines: services.fetchSpendBaselines,
    recoverContextOverflow: services.recoverContextOverflow,
  });
}

async function runNativeWorkbenchRuntime(
  runtimeInput: WorkbenchRuntimeInput,
  ports: NativeTurnPorts,
): Promise<NativeWorkbenchRuntimeResult> {
  const session = await openSession(runtimeInput, ports);
  const state = newTurnState(session, createCommandRegistry());
  // Shared by every provider call this turn makes (agent loop and
  // compression): observedProviderCall writes each call's provider_call event
  // under the turn root span and records its usage with this turn's tracker.
  const observed: ObservedCallContext = {
    writeEvent: (event) => commitEvent(ports.store, event),
    budget: session.budget,
    clock: ports.clock,
    sessionId: session.sessionId,
    traceId: session.traceId,
    principalId: session.principalId,
    turnRootSpanId: session.turnRootSpanId,
    authnEventFields: session.authnEventFields,
    onSkippedEventWrite: state.audit.noteSkippedEventWrite,
  };

  try {
    await buildContext(state, runtimeInput, ports);
    await recordNewSession(state, ports);
    await runtimeInput.onSessionRecorded?.(session.sessionId);
    const route = await budgetGate(state, runtimeInput, ports);
    const routed: RoutedTurn = {
      state,
      input: runtimeInput,
      ports,
      route,
      observed,
    };
    session.log(
      `Model:  ${route.selected.displayName} (tier ${route.selected.tier})`,
    );
    session.log(`Route:  ${state.routingReason}\n`);
    const messages = await loadTranscript(routed);
    // The pre_turn shadow hook: companion turns only, never a worklet, and
    // never when the turn is already cancelled. Shadow mode records the
    // gate's answers and changes nothing the loop below reads.
    if (
      !session.isNextWork && !state.session.usesRepoAskContext &&
      decisionHookEnabled(ports.decisionGate, "pre_turn")
    ) {
      await runPreTurnShadow({
        services: ports.decisionGate,
        state,
        store: ports.store,
        conversation: messages,
        contextWindow: route.selected.contextWindow,
        aborted: runtimeInput.abortSignal?.aborted === true,
      });
    }
    const outcome = await agentLoop(routed, messages);
    await completeTurn(state, runtimeInput, ports, outcome);
  } catch (err: unknown) {
    // An error raised while reporting the failure is dropped, as it always
    // has been: finalize still closes the session and surfaces the turn's
    // own error or a failed integrity write.
    await failTurn(state, runtimeInput, ports, err).catch(() => {});
  }
  return await finalize(state, ports);
}

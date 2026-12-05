/**
 * contract/ — layer L1: the runtime contract shared by the engine, its
 * runners, the server, and every client.
 *
 * Responsibility: turn request and result types, the stream-frame union,
 * receipt types, history-omission notices, runtime input/event/auth types, the
 * persisted session-event read shape, `DomainError`, the `Runner` interface,
 * the provider-neutral decision-gate seam (`DecisionGate` and the typed
 * question/answer shapes it exchanges), and the trust-boundary policy that
 * decides what crosses the wire (`summarizeError`, `workspaceRootForTransport`).
 * No I/O. Wire types stay plain data (JSON-serializable, no functions or class
 * instances), so a client in any language can speak them.
 *
 * Allowed dependencies: kernel/ and the platform. Nothing from any other
 * runtime layer (specs/01-architecture.md §3); the arch.imports lane enforces
 * the direction.
 */
export type {
  AcpPermissionPrompt,
  AcpPermissionSelection,
  Runner,
} from "./runner.ts";
export {
  DECISION_HOOK_POINTS,
  type DecisionAnswer,
  type DecisionEvaluation,
  type DecisionGate,
  type DecisionHookPoint,
  type DecisionQuestion,
  type DecisionQuestionType,
  type DecisionRequest,
  type DecisionUsage,
  isDecisionHookPoint,
} from "./decision.ts";
export { CODEX_WORKSPACE_TRUST_REQUIRED } from "./runner.ts";
export * from "./policy-decision.ts";
export * from "./runtime.ts";
export {
  MAX_PERSISTED_THINKING_BYTES,
  THINKING_TRUNCATION_SUFFIX,
} from "./thinking.ts";
export type { WorkbenchSessionEvent } from "./session-event.ts";
export * from "./turn.ts";

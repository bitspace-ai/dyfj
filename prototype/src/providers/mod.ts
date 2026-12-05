/**
 * providers/ (L2): model providers behind one `ProviderAdapter` interface
 * (`specs/01-architecture.md` section 5.2).
 *
 * Responsibility: the model catalog (parsed from the store's model reader),
 * routing and the built-in local defaults (`registry/`), the header-deadline
 * request over the `HttpTransport` port (`http.ts`), code the adapters share
 * (`shared/`: SSE reading, text tool-call extraction, token estimates, wire
 * tool names, base-URL rules), and one directory per API family:
 * `openai-compatible/`, `anthropic/`, `gemini/`. Its `decisions/` holds the
 * TypeSafe Jev `DecisionGate` backend for the provider-neutral decision
 * contract (`contract/decision.ts`), which answers typed questions rather than
 * running a model turn. `runWorkbenchTurn` selects a model and dispatches to
 * the adapter that serves its provider.
 *
 * Allowed dependencies: `kernel/`, `contract/`, `config/`. The catalog is
 * read through a structurally typed reader, so this directory does not import
 * `store/`. Every `ProviderAdapter` passes the provider conformance kit
 * (`testing/conformance/provider-adapter.ts`); adding one follows
 * `specs/recipes/add-provider.md`. The decision gate is not a `ProviderAdapter`
 * and the kit does not cover it: it answers typed questions rather than running
 * a turn, and its own tests hold it to the decision contract.
 */

export type {
  FetchLike,
  ModelAccessModality,
  ProviderReplay,
  WorkbenchCallTimings,
  WorkbenchMessage,
  WorkbenchModel,
  WorkbenchRoutingOptions,
  WorkbenchSelection,
  WorkbenchToolCall,
  WorkbenchToolDefinition,
  WorkbenchTurnParams,
  WorkbenchTurnResult,
} from "./types.ts";
export {
  HostedInferenceRequiresProviderError,
  HostedProviderCredentialMissingError,
  ProviderAuthenticationError,
  ProviderContextExceededError,
  ProviderEgressRefusedError,
  ProviderFailureError,
  type ProviderFailureKind,
  ProviderModelNotFoundError,
  type ProviderPriceCap,
  ProviderPriceCapRefusedError,
  ProviderRateLimitedError,
  type ProviderRateLimitReason,
  ProviderRedirectedError,
  ProviderRequestFailedError,
  ProviderRequestTooLargeError,
  type ProviderTarget,
  ProviderUnreachableError,
  type ProviderUnreachableReason,
  WorkbenchHostedProviderBaseUrlError,
  WorkbenchLocalProviderBaseUrlError,
  WorkbenchModelFastSpeedUnsupportedError,
  WorkbenchModelNotFoundError,
  WorkbenchModelNotRoutableError,
} from "./errors.ts";
export type {
  BaseUrlCheck,
  MonotonicClock,
  ProviderAdapter,
  ProviderFrame,
  ProviderIO,
  ProviderTurnRequest,
} from "./adapter.ts";
export {
  fetchWithHeaderTimeout,
  type HttpTransport,
  PROVIDER_BUFFERED_HEADER_TIMEOUT_MS,
  PROVIDER_HEADER_TIMEOUT_MS,
} from "./http.ts";
export {
  getModelAccessModality,
  loadWorkbenchModels,
  modelHasCatalogPricing,
  parseModelRegistryRows,
} from "./registry/catalog.ts";
export {
  defaultLocalWorkbenchModels,
  loadWorkbenchModelsWithLocalDefaults,
  withDefaultLocalWorkbenchModels,
} from "./registry/local-defaults.ts";
export {
  isLocalWorkbenchModel,
  modelSupportsFastSpeed,
  selectWorkbenchModel,
} from "./registry/routing.ts";
export {
  createProviderRegistry,
  modelRequestCarriesTranscript,
  modelRequestedOutputCap,
  modelStreamsToolCalls,
  modelSupportsTranscriptRetry,
  modelTransmittedOutputCap,
  PROVIDER_ADAPTERS,
  type ProviderRegistry,
  runWorkbenchTurn,
} from "./registry/registry.ts";
export { estimateTextTokens, messageEstimateText } from "./shared/tokens.ts";
export {
  DEFAULT_REASONING_EFFORT,
  isReasoningEffort,
  modelReasoningEffort,
  type ReasoningEffort,
  REASONING_EFFORTS,
  reasoningEffortRefusal,
  reasoningEffortSupport,
  type SentReasoningEffort,
  supportsReasoningEffort,
  unsupportedReasoningEffort,
} from "./shared/reasoning-effort.ts";
export {
  classifyContextExceeded,
  type ContextExceededReport,
} from "./shared/context-exceeded.ts";
export {
  type ErrorBody,
  MAX_ERROR_BODY_BYTES,
  readBoundedErrorBody,
} from "./shared/error-body.ts";
export {
  classifyFetchFailure,
  classifyProviderResponse,
  type FetchFailureReason,
  type ProviderResponseVerdict,
} from "./shared/failure.ts";
export {
  createTypeSafeJevGate,
  DecisionGateRequestInvalidError,
  DecisionGateResponseInvalidError,
  JEV_ENDPOINT,
  JEV_MAX_RESPONSE_BYTES,
  JEV_REQUEST_INVALID,
  JEV_RESPONSE_INVALID,
  TYPESAFE_JEV_KEY_ENV_VAR,
  TYPESAFE_JEV_PROVIDER,
  type TypeSafeJevGateConfig,
  type TypeSafeJevGateIO,
} from "./decisions/jev-adapter.ts";
export {
  JEV_INPUT_USD_PER_MILLION_TOKENS,
  JEV_MAX_MODEL_IDENTIFIER_LENGTH,
  JEV_MAX_REPORTED_TOKENS,
  JEV_OUTPUT_USD_PER_MILLION_TOKENS,
  type JevWireEvaluation,
  type JevWireQuestion,
  type JevWireRequest,
  jevUsageCost,
  jevWireRequest,
  readJevEvaluation,
} from "./decisions/jev-wire.ts";

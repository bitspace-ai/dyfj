/**
 * config/ (L1): the declared configuration surface.
 *
 * Responsibility: the env-key schema (every `DYFJ_*` key declared), the `Env`
 * port and its process adapter, the shared `.env` parser, TOML loading, and
 * secrets/MCP/budget/agent config parsing, secret-pointer resolution
 * into the environment (`secrets.ts`), the launch-resolved
 * nameserver net grants, and the runtime's egress, spawn and env policy with
 * the guards that enforce it at the product's seams (`runtime-policy.ts`,
 * `egress.ts`, `spawn-guard.ts`), the effective policy built from that same
 * composition, with its digest, session-within-run check and pure Kubernetes
 * and Linux compilers (`effective-policy*.ts`; nothing enforces it yet), and the code fingerprint the runtime records
 * and its clients compare (`code-fingerprint.ts`). Nothing else in the runtime
 * reads the process environment directly.
 *
 * Allowed dependencies: none outside this directory (and `smol-toml`, loaded
 * lazily).
 */

export { type Env, type MutableEnv, processEnv } from "./env.ts";
export {
  type CodeFingerprint,
  codeFingerprint,
  compareFreshness,
  FINGERPRINT_UNKNOWN,
  type Freshness,
  prototypeSourceDir,
  sourceTreeHash,
} from "./code-fingerprint.ts";
export { readTextFile } from "./read-text-file.ts";
export {
  envFileVar,
  readLauncherEnv,
  readLauncherEnvVar,
} from "./env-file.ts";
export {
  type DoltConnectionConfig,
  type DoltEndpoint,
  resolveDoltConnection,
  resolveDoltEndpoint,
} from "./dolt.ts";
export {
  nameserverNetGrants,
  readNameserverNetGrants,
  RESOLV_CONF_PATH,
} from "./nameservers.ts";
export {
  CONFIG_SCHEMA,
  type ConfigDomain,
  type ConfigKeySpec,
  type ConfigKind,
  type ConfigValueType,
  declaredEnvVars,
  declaredSecretEnvVars,
  type CodexReasoningEffort,
  CODEX_REASONING_EFFORTS,
  codexReasoningEffortRefusal,
  isCodexReasoningEffort,
  type PermissionLevel,
} from "./schema.ts";
export {
  configErrorText,
  configFilePath,
  type LoadConfigDeps,
  type TomlParser,
} from "./toml.ts";
export {
  CONFIG_DEFAULTS,
  DEFAULT_CODEX_INTERACTIVE_IDLE_SECONDS,
  loadConfig,
  MAX_CODEX_INTERACTIVE_IDLE_SECONDS,
  MAX_COMPRESSION_TRIGGER_TOKENS,
  MAX_OPERATOR_INSTRUCTIONS_PATH_BYTES,
  MIN_CODEX_INTERACTIVE_IDLE_SECONDS,
  MIN_COMPRESSION_TRIGGER_TOKENS,
  type WorkbenchConfig,
} from "./workbench.ts";
export {
  MAX_OPENROUTER_UPSTREAM_ORDER,
  type OpenRouterConfig,
  type OpenRouterRoutingPolicy,
  parseOpenRouterConfig,
  resolveOpenRouterPolicyForModel,
} from "./openrouter-config.ts";
export {
  DEFAULT_DECISIONS_HOOKS,
  DEFAULT_DECISIONS_MODE,
  DEFAULT_DECISIONS_PROVIDER,
  DEFAULT_DECISION_MAX_STATE_BYTES,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  DECISION_HOOK_NAMES,
  type DecisionHookName,
  type DecisionsConfig,
  DECISIONS_MODES,
  DECISIONS_PROVIDERS,
  type DecisionsMode,
  type DecisionsProvider,
  isDecisionHookName,
  loadDecisionsConfig,
  MAX_DECISION_MAX_STATE_BYTES,
  MAX_DECISION_TIMEOUT_MS,
  MIN_DECISION_MAX_STATE_BYTES,
  MIN_DECISION_TIMEOUT_MS,
  parseDecisionsConfig,
} from "./decisions-config.ts";
export {
  DEFAULT_SECRET_TIMEOUT_MS,
  loadSecretsConfig,
  parseSecretsConfig,
  type SecretsConfig,
} from "./secrets-config.ts";
export {
  type LinearIssueCreationBinding,
  loadMcpServersConfig,
  type McpConfiguredTool,
  type McpConfiguredToolApproval,
  type McpConfiguredToolEffect,
  type McpHttpServerConfig,
  type McpMinimumClearance,
  type McpServerCapabilities,
  parseMcpServersConfig,
} from "./mcp-servers.ts";
export {
  AGENT_DEFAULTS,
  type AgentDefaults,
  BUDGET_DEFAULTS,
  type BudgetDefaults,
  type BudgetTallyMode,
  parseBudgetTallyMode,
  resolveAgentDefaultsFromEnv,
  resolveBudgetDefaultsFromEnv,
  resolvePrincipalId,
  resolveRuntimeEnvDefaults,
  resolveTrustWorkspaceInstructionsFromEnv,
  type RuntimeEnvDefaults,
} from "./defaults.ts";
export {
  buildDoltAllowNetGrant,
  mcpServerNetGrants,
  validateDoltPort,
} from "./mcp-net-grants.ts";
export { assertSecureMemoryUrl, memoryMcpNetGrant } from "./memory-url.ts";
export { loadNetworkAllow, parseNetworkAllow } from "./network-config.ts";
export {
  loadSandboxConfig,
  parseSandboxConfig,
  type SandboxConfig,
} from "./sandbox-config.ts";
export {
  loadWorkspacesConfig,
  parseWorkspacesConfig,
  type WorkspaceProfile,
  type WorkspaceSandboxConfig,
  type WorkspacesConfig,
  workspaceProfilePrograms,
} from "./workspaces-config.ts";
export {
  MAX_REMOTE_GIT_SOCKET_PATH_BYTES,
  parseRemoteGitConfig,
  REMOTE_GIT_SSH_AUTH_SOCK_ENV,
  type RemoteGitConfig,
  validateRemoteGitSshAuthSock,
} from "./remote-git-config.ts";
export {
  type ResolvedWorkspaceConfig,
  type WorkspaceConfigResolver,
  type WorkspaceGlobals,
  dispatchSectionFor,
  gateSectionFor,
  publishSectionFor,
  WorkspaceProfiles,
} from "./workspace-policy.ts";
export {
  DEFAULT_DISPATCH_MAX_CHILDREN,
  DEFAULT_DISPATCH_MAX_WAIT_SECONDS,
  type DispatchConfig,
  loadDispatchConfig,
  MAX_DISPATCH_CONFIG_ROOTS,
  MAX_DISPATCH_MAX_CHILDREN,
  MAX_DISPATCH_MAX_WAIT_SECONDS,
  MIN_DISPATCH_MAX_CHILDREN,
  MIN_DISPATCH_MAX_WAIT_SECONDS,
  parseDispatchConfig,
} from "./dispatch-config.ts";
export {
  DEFAULT_GATE_TIMEOUT_MS,
  DEFAULT_TICKET_TTL_MS,
  defaultPublishReportPath,
  fillPublishArgv,
  loadPublishConfig,
  MAX_ARGV_BYTES,
  MAX_ARGV_ELEMENTS,
  MAX_ELEMENT_BYTES,
  MAX_GATE_TIMEOUT_MS,
  MAX_TICKET_TTL_MS,
  MIN_GATE_TIMEOUT_MS,
  MIN_TICKET_TTL_MS,
  parsePublishArgv,
  DEFAULT_PUBLISH_BASE_REF,
  parsePublishConfig,
  publishUsesImplementer,
  type PublishArgv,
  type PublishConfig,
  PUBLISH_PLACEHOLDERS,
  type PublishPlaceholder,
  type PublishValues,
  publishReportPathFor,
  REFUSED_PROGRAMS,
} from "./publish-config.ts";
export {
  baseRuntimePolicy,
  CLI_NODE_PERMISSION_FLAGS,
  cliRuntimePolicy,
  type ComposedRuntimeGrants,
  composeRuntimeGrants,
  composeRuntimePolicy,
  isAddressLiteral,
  isLoopbackHost,
  type NetGrantSource,
  nodePermissionArgs,
  RUNTIME_ENV_GRANTS,
  RUNTIME_NET_GRANT_TABLE,
  RUNTIME_NET_GRANTS,
  RUNTIME_NODE_PERMISSION_FLAGS,
  RUNTIME_PLATFORM_ENV,
  RUNTIME_RUN_GRANT_TABLE,
  RUNTIME_RUN_GRANTS,
  type RunGrantSource,
  runtimeChildEnv,
  type RuntimePolicy,
  type RuntimePolicyInputs,
} from "./runtime-policy.ts";
export {
  composeEffectivePolicy,
  EFFECTIVE_POLICY_VERSION,
  type EffectivePolicy,
  type EffectivePolicyEnvelope,
  parseEffectivePolicy,
  projectRuntimePolicy,
} from "./effective-policy.ts";
export {
  canonicalPolicyJson,
  policyDigest,
  verifyDigest,
} from "./effective-policy-digest.ts";
export {
  assertSessionWithinRun,
  checkSessionWithinRun,
  PolicyEnvelopeError,
  type PolicyViolation,
} from "./effective-policy-subset.ts";
export {
  compileKubernetes,
  compileLinux,
  type KubernetesTarget,
  type LinuxTarget,
  type PlatformCapabilities,
  UnsupportedRightError,
} from "./effective-policy-compile.ts";
export {
  assertConnectAllowed,
  assertEgressAllowed,
  EgressRefusedError,
  egressTarget,
  type FetchTransport,
  findEgressRefusal,
  guardedFetch,
} from "./egress.ts";
export {
  assertSpawnAllowed,
  guardedSpawn,
  SpawnRefusedError,
} from "./spawn-guard.ts";
export {
  type ResolvedSecrets,
  resolveSecrets,
  type RunSecretCommand,
  secretsRunGrant,
  unavailableSecretPointers,
} from "./secrets.ts";

export { codexPathSyntax, codexEnvironmentNameAllowed } from "./codex-environment.ts";

export { loadGateConfig, parseGateConfig, type GateConfig, type GateMode } from "./gate-config.ts";

export { loadApprovalsConfig, parseApprovalsConfig, type ApprovalsConfig } from "./approvals-config.ts";

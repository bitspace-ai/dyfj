/**
 * The provider errors that cross the wire as trusted `DomainError`s, and the
 * field bounding every one of them applies to registry-sourced values.
 */
import { sanitizeBoundaryText } from "../kernel/mod.ts";
import { DomainError, summarizeError } from "../contract/mod.ts";

// DomainError messages are trusted up to MAX_ERROR_SUMMARY_BYTES by
// summarizeError, so every nonliteral field interpolated into one must be
// bounded and inert at construction. Model slugs, env-var names, and base
// URLs all originate in registry/config data — operator-authored in the
// normal case, but "operator-authored" is not "safe to relay": a registry
// row can carry an oversized identifier, control characters, or a
// credential-bearing URL, and none of that may ride a trusted message onto
// the wire, into runtime events, or into durable error rows.
const MAX_ERROR_FIELD_BYTES = 120;

// A summarized cause quoted inside another message (a store failure behind a
// missing model): room for one DomainError sentence, under the summary cap.
const MAX_CAUSE_FIELD_BYTES = 280;

function errorField(raw: string): string {
  return sanitizeBoundaryText(raw, MAX_ERROR_FIELD_BYTES);
}

/**
 * Describe a URL for an error message without relaying its sensitive parts:
 * scheme + host only — userinfo (credentials), path, query, and fragment are
 * all dropped structurally rather than pattern-matched. An unparseable value
 * yields a fixed placeholder, never the raw string.
 */
function errorUrlField(raw: string): string {
  try {
    const url = new URL(raw);
    return errorField(`${url.protocol}//${url.host}`);
  } catch {
    return "<unparseable url>";
  }
}

/**
 * No catalog row matched the requested slug (or tier). `catalogFailure` is
 * the summarized error of a catalog load that failed, when selection ran over
 * the built-in local rows instead: the missing model is then a symptom, and
 * the message leads with the cause.
 */
export class WorkbenchModelNotFoundError extends DomainError {
  public readonly slug: string;
  constructor(slug: string, options: { catalogFailure?: string } = {}) {
    super(
      options.catalogFailure === undefined
        ? `Model not found: ${errorField(slug)}. Run \`dyfj models\` to ` +
          "list the catalog, then choose a listed model with --model (or " +
          "/model in the REPL), or set DYFJ_WORKBENCH_MODEL to one"
        : `Model ${errorField(slug)} is unavailable because the model ` +
          "catalog could not be loaded (only the built-in local models " +
          `were): ${
            sanitizeBoundaryText(options.catalogFailure, MAX_CAUSE_FIELD_BYTES)
          }`,
    );
    this.slug = slug;
    this.name = "WorkbenchModelNotFoundError";
  }
}

export class WorkbenchModelFastSpeedUnsupportedError extends DomainError {
  public readonly slug: string;
  constructor(slug: string) {
    super(
      `Model "${errorField(slug)}" does not support fast speed tier. Drop ` +
        "--fast (or turn it off with /fast off in the REPL), or choose a " +
        "model that supports it",
    );
    this.slug = slug;
    this.name = "WorkbenchModelFastSpeedUnsupportedError";
  }
}

export class HostedInferenceRequiresProviderError extends DomainError {
  public readonly slug: string;
  constructor(slug: string) {
    super(`Unsupported hosted inference provider: ${errorField(slug)}`);
    this.slug = slug;
    this.name = "HostedInferenceRequiresProviderError";
  }
}

export class HostedProviderCredentialMissingError extends DomainError {
  public readonly slug: string;
  public readonly envVar: string;
  constructor(slug: string, envVar: string) {
    super(
      `Hosted provider credential missing for ${errorField(slug)}: ` +
        `${errorField(envVar)} is not in the runtime's environment. ` +
        `Secrets resolve only at start: fix what \`dyfj status\` reports ` +
        `for it, or set it or declare it under [secrets], then restart the ` +
        `runtime (\`dyfj stop\`, then start it).`,
    );
    this.slug = slug;
    this.envVar = envVar;
    this.name = "HostedProviderCredentialMissingError";
  }
}

export class WorkbenchHostedProviderBaseUrlError extends DomainError {
  public readonly slug: string;
  public readonly baseUrl: string;
  constructor(slug: string, baseUrl: string) {
    super(
      `Hosted provider baseUrl is not the provider's https endpoint for ` +
        `${errorField(slug)}: ${errorUrlField(baseUrl)}`,
    );
    this.slug = slug;
    this.baseUrl = baseUrl;
    this.name = "WorkbenchHostedProviderBaseUrlError";
  }
}

export class WorkbenchLocalProviderBaseUrlError extends DomainError {
  public readonly slug: string;
  public readonly baseUrl: string;
  constructor(
    slug: string,
    baseUrl: string,
    detail = "is not loopback-only",
  ) {
    super(
      `Local provider baseUrl ${detail} for ${errorField(slug)}`,
    );
    this.slug = slug;
    this.baseUrl = baseUrl;
    this.name = "WorkbenchLocalProviderBaseUrlError";
  }
}

export class WorkbenchModelNotRoutableError extends DomainError {
  public readonly ref: string;
  constructor(ref: string) {
    super(
      `Model not routable [${errorField(ref)}]: no catalog pricing row. ` +
        `Paid spend cannot be estimated, recorded, or bounded without prices; ` +
        `set cost_input and cost_output on the models row to route it.`,
    );
    this.ref = ref;
    this.name = "WorkbenchModelNotRoutableError";
  }
}

/** The provider and model a request was addressed to. */
export interface ProviderTarget {
  provider: string;
  slug: string;
}

/** The classes the adapters sort a provider's failures into. */
export type ProviderFailureKind =
  | "context_exceeded"
  | "authentication"
  | "rate_limited"
  | "model_not_found"
  | "unreachable"
  | "redirected"
  | "egress_refused"
  | "request_too_large"
  | "price_cap_refused"
  | "unclassified";

/**
 * A provider request that failed, classified at the adapter. Every subclass
 * writes its own message from fixed literals, the bounded target and the
 * HTTP status: provider text is foreign input and never rides one. The
 * message ends with the recovery hint, so the operator line, the
 * `turnFailed` frame and the durable `error` event all say what to do next.
 */
export abstract class ProviderFailureError extends DomainError {
  // Declared ahead of `provider` and `slug`, the own-property order the
  // former constructor parameter properties gave.
  readonly kind: ProviderFailureKind;
  /** The HTTP status the provider answered with; none when it never did. */
  readonly status: number | undefined;
  readonly provider: string;
  readonly slug: string;
  constructor(
    kind: ProviderFailureKind,
    target: ProviderTarget,
    status: number | undefined,
    message: string,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.provider = target.provider;
    this.slug = target.slug;
  }
}

/** `provider/slug`, each bounded, for a message. */
function targetField(target: ProviderTarget): string {
  return `${errorField(target.provider)}/${errorField(target.slug)}`;
}

/**
 * The provider rejected the request as larger than the model's context
 * window (llama-server's HTTP 400 "exceeds the available context size",
 * OpenAI's `context_length_exceeded`, Anthropic's "prompt is too long",
 * Gemini's "input token count … exceeds"). The engine treats it as context
 * overflow and refits the request; a generic provider error would end the
 * turn. The message carries only the counts the provider stated, never its
 * body.
 */
export class ProviderContextExceededError extends ProviderFailureError {
  public readonly report: { requestedTokens?: number; limitTokens?: number };
  constructor(
    target: ProviderTarget,
    status: number,
    report: { requestedTokens?: number; limitTokens?: number },
  ) {
    const counts = report.requestedTokens !== undefined &&
        report.limitTokens !== undefined
      ? `; the request was ${report.requestedTokens} tokens against a ` +
        `${report.limitTokens}-token window`
      : report.limitTokens !== undefined
      ? `; the window is ${report.limitTokens} tokens`
      : report.requestedTokens !== undefined
      ? `; the request was ${report.requestedTokens} tokens`
      : "";
    super(
      "context_exceeded",
      target,
      status,
      `Context exceeded for ${targetField(target)}: the provider rejected ` +
        `the request as larger than its context window (HTTP ${status}` +
        `${counts}). Use a model with a larger context window, or start a ` +
        `new session.`,
    );
    this.report = report;
    this.name = "ProviderContextExceededError";
  }
}

/**
 * The provider refused the request's credential, or (HTTP 403) accepted it
 * but denied access to the model or operation. The two have different ways
 * out: a rejected key is fixed in the runtime's environment, denied access
 * at the provider's account or by choosing another model.
 */
export class ProviderAuthenticationError extends ProviderFailureError {
  constructor(target: ProviderTarget, status: number) {
    super(
      "authentication",
      target,
      status,
      status === 403
        ? `Access denied by ${errorField(target.provider)} for ` +
          `${errorField(target.slug)} (HTTP 403): the credential was ` +
          `accepted but is not allowed to use this model or operation. ` +
          `Check the account's access at the provider, or pick another ` +
          `model with /model.`
        : `Authentication failed for ${targetField(target)}: the provider ` +
          `rejected the request's credential (HTTP ${status}). Check the ` +
          `key the runtime holds for this provider (\`dyfj status\` names ` +
          `it), then restart the runtime (\`dyfj stop\`, then start it).`,
    );
    this.name = "ProviderAuthenticationError";
  }
}

/** Why the provider is refusing to serve the request right now. */
export type ProviderRateLimitReason = "rate_limit" | "quota" | "overloaded";

/** The provider is throttling, out of quota, or overloaded. */
export class ProviderRateLimitedError extends ProviderFailureError {
  public readonly reason: ProviderRateLimitReason;
  constructor(
    target: ProviderTarget,
    status: number,
    reason: ProviderRateLimitReason,
  ) {
    // A body that says "quota" may be a per-minute allowance that resets on
    // its own (Gemini's free tier) or an account out of credit; it does not
    // say which, so the hint covers both rather than sending the operator
    // to billing for a limit that resets.
    const condition = reason === "quota"
      ? `Quota exhausted at ${errorField(target.provider)} for ` +
        `${errorField(target.slug)} (HTTP ${status}): the provider reports ` +
        `the quota for this key is used up. Quotas reset on the provider's ` +
        `schedule and paid tiers raise them: wait for the reset or add ` +
        `credit at the provider`
      : reason === "overloaded"
      ? `${errorField(target.provider)} is overloaded for ` +
        `${errorField(target.slug)} (HTTP ${status}). Wait a moment and ` +
        `send the turn again`
      : `Rate limited by ${errorField(target.provider)} for ` +
        `${errorField(target.slug)} (HTTP ${status}). Wait a moment and ` +
        `send the turn again`;
    super(
      "rate_limited",
      target,
      status,
      `${condition}, or switch to another model with /model.`,
    );
    this.reason = reason;
    this.name = "ProviderRateLimitedError";
  }
}

/**
 * The provider does not serve the model the registry row names, or this
 * account has no access to it: OpenAI's 404 says "does not exist or you do
 * not have access", and the body does not say which, so the message keeps
 * both and the hint covers both.
 */
export class ProviderModelNotFoundError extends ProviderFailureError {
  constructor(target: ProviderTarget, status: number) {
    super(
      "model_not_found",
      target,
      status,
      `Model not found at ${errorField(target.provider)}: it does not ` +
        `serve ${errorField(target.slug)}, or this account has no access ` +
        `to it (HTTP ${status}). Check the model id on its registry row, ` +
        `the provider's base URL and the account's access to the model, ` +
        `or pick another model with /model.`,
    );
    this.name = "ProviderModelNotFoundError";
  }
}

/** How the connection to the provider failed. */
export type ProviderUnreachableReason =
  | "refused"
  | "dns"
  | "network"
  | "timeout";

/**
 * No response arrived: the connection was refused, the host did not
 * resolve, the network failed, or the header deadline passed in silence.
 */
export class ProviderUnreachableError extends ProviderFailureError {
  public readonly reason: ProviderUnreachableReason;
  constructor(
    target: ProviderTarget,
    reason: ProviderUnreachableReason,
    budget?: { timeoutMs: number; mode: "streaming" | "buffered" },
  ) {
    const field = targetField(target);
    super(
      "unreachable",
      target,
      undefined,
      reason === "refused"
        ? `Provider unreachable: ${errorField(target.provider)} refused the ` +
          `connection for ${errorField(target.slug)}. Check that the server ` +
          `is running at the registry's base URL.`
        : reason === "dns"
        ? `Provider unreachable: the host for ${field} could not be ` +
          `resolved. Check the registry's base URL and the network.`
        : reason === "timeout"
        ? `Provider unreachable or stalled: ${field} sent no response ` +
          `headers within ${budget?.timeoutMs ?? 0}ms (${
            budget?.mode ?? "streaming"
          } request exceeded its budget). Check that the server is running ` +
          `and responsive at the registry's base URL.`
        : `Provider unreachable: the connection to ${field} failed. Check ` +
          `the network and the registry's base URL.`,
    );
    this.reason = reason;
    this.name = "ProviderUnreachableError";
  }
}

/**
 * The provider answered with a redirect, which no adapter follows: only
 * the validated base URL may receive the request body.
 */
export class ProviderRedirectedError extends ProviderFailureError {
  constructor(target: ProviderTarget) {
    super(
      "redirected",
      target,
      undefined,
      `Provider request refused for ${targetField(target)}: the provider ` +
        `answered with a redirect, which Workbench does not follow (the ` +
        `request goes only to the validated base URL). Check the ` +
        `registry's base URL.`,
    );
    this.name = "ProviderRedirectedError";
  }
}

/**
 * The runtime's network policy refused the request before it was sent: the
 * provider's `host:port` is not a policy entry. The message is the policy
 * guard's own, which names only the `host:port` and where the policy is
 * configured.
 */
export class ProviderEgressRefusedError extends ProviderFailureError {
  constructor(target: ProviderTarget, refusal: string) {
    super(
      "egress_refused",
      target,
      undefined,
      `Provider request refused for ${targetField(target)}: ${refusal}`,
    );
    this.name = "ProviderEgressRefusedError";
  }
}

/** The provider refused the request by its byte size, not its token count. */
export class ProviderRequestTooLargeError extends ProviderFailureError {
  constructor(target: ProviderTarget, status: number) {
    super(
      "request_too_large",
      target,
      status,
      `Request too large for ${targetField(target)}: the provider refused ` +
        `the request by its size (HTTP ${status}), not by token count. ` +
        `Shorten the prompt or the tool results it carries, or start a new ` +
        `session.`,
    );
    this.name = "ProviderRequestTooLargeError";
  }
}

/** The per-million input and output prices a request was capped at. */
export interface ProviderPriceCap {
  prompt: number;
  completion: number;
}

/**
 * OpenRouter found no upstream at or below the request's `max_price`, so the
 * request never ran. The cap is the model's catalog row, so this is the
 * "runs at the expected price or fails" outcome, not a fault: a model served
 * by one upstream at the row's price fails here while that upstream is down.
 */
export class ProviderPriceCapRefusedError extends ProviderFailureError {
  public readonly cap: ProviderPriceCap | undefined;
  constructor(
    target: ProviderTarget,
    status: number,
    cap: ProviderPriceCap | undefined,
  ) {
    const price = cap === undefined
      ? "the catalog price"
      : `$${cap.prompt} / $${cap.completion} per M`;
    super(
      "price_cap_refused",
      target,
      status,
      `${errorField(target.provider)}: no upstream at or below ${price} for ` +
        `${errorField(target.slug)} (HTTP ${status}). The request did not ` +
        `run. Retry later, or pick another model with /model; the cap is ` +
        `the model's catalog price.`,
    );
    this.cap = cap;
    this.name = "ProviderPriceCapRefusedError";
  }
}

/**
 * A failure the classifier does not recognise. The message keeps today's
 * opaque treatment of the foreign part (a byte count for a response body,
 * the `summarizeError` label for a transport throw) and adds what is not
 * foreign: the provider, the model and the HTTP status.
 */
export class ProviderRequestFailedError extends ProviderFailureError {
  constructor(
    target: ProviderTarget,
    failure:
      | { status: number; bodyBytes: number; truncated?: boolean }
      | { cause: unknown },
  ) {
    const field = targetField(target);
    super(
      "unclassified",
      target,
      "status" in failure ? failure.status : undefined,
      "status" in failure
        ? `Provider request failed for ${field}: HTTP ${failure.status} ` +
          `(response body withheld, ${
            failure.truncated ? "at least " : ""
          }${failure.bodyBytes} bytes). The provider's own log has the body.`
        : `Provider request failed for ${field}: no response ` +
          `(${summarizeError(failure.cause)}). The provider's own log may ` +
          `say why.`,
    );
    this.name = "ProviderRequestFailedError";
  }
}

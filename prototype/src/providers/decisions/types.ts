/**
 * The TypeSafe Jev adapter's own types: what the gate is configured with, and
 * what it touches outside its own code.
 *
 * The request, answer and evaluation types are not restated here - they are the
 * provider-neutral contract's (`contract/decision.ts`), and a second spelling
 * of them is how two definitions start to drift. The failures are not
 * restated either: an absent credential reuses the shared hosted-provider
 * error every other adapter throws, and a response the adapter cannot trust is
 * the one failure class this backend adds.
 */

import { DomainError } from "../../contract/mod.ts";
import type { Env } from "../../config/mod.ts";
import type { Clock } from "../../kernel/mod.ts";
import type { HttpTransport } from "../http.ts";

/** The environment variable the bearer credential is read from. */
export const TYPESAFE_JEV_KEY_ENV_VAR = "TYPESAFE_API_KEY";

/**
 * The prefix every response-shape failure's message carries. Callers and tests
 * key on it to tell "the backend answered something this adapter cannot trust"
 * from "the request never got an answer".
 */
export const JEV_RESPONSE_INVALID = "TypeSafe Jev response invalid";

/**
 * A response this adapter refuses: not JSON, not the documented shape, not
 * within the range the question asked for, or too large to be a decision.
 *
 * The message states the condition and carries no part of the body. That
 * matters because a `DomainError`'s message is treated as safe by construction
 * wherever it crosses the wire - into a runtime event, a console presenter or a
 * CLI printer - so a hostile response must not be able to put its own text
 * there.
 */
export class DecisionGateResponseInvalidError extends DomainError {
  constructor(detail: string) {
    super(`${JEV_RESPONSE_INVALID}: ${detail}`);
    this.name = "DecisionGateResponseInvalidError";
  }
}

/** What the adapter needs and the caller supplies. */
export interface TypeSafeJevGateConfig {
  /** The model identifier sent with each request, as configured. */
  readonly model: string;
  /** Per-call deadline in milliseconds, covering the response body too. */
  readonly timeoutMs: number;
}

/** Everything this adapter touches outside its own code. */
export interface TypeSafeJevGateIO {
  fetch: HttpTransport;
  env: Env;
  clock: Clock;
}

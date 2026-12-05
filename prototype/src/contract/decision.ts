/**
 * The provider-neutral decision-gate contract: a bounded state packet goes to a
 * non-generative decision model, intended to answer typed questions with
 * calibrated numbers. Request and evaluation types describe JSON payloads for
 * the Rust JSON-RPC boundary (`specs/01-architecture.md` §10). `DecisionGate`
 * is an in-process behavioral interface, not a wire type. This module performs
 * no I/O or runtime validation of payload values.
 *
 * The gate answers; it does not act. What a caller does with an answer (route a
 * turn, ask the operator, stop) is the caller's decision. Callers must redact
 * and bound `DecisionRequest.state` before evaluation; these types do not
 * enforce that precondition.
 *
 * This file is policy-free by design and stays separate from
 * `contract/policy-decision.ts`, which describes the permission decision the
 * runtime makes over a tool call. Neither re-exports the other.
 */

/** Where in a turn the gate is asked. */
export type DecisionHookPoint = "pre_turn" | "post_tool";

/** The hook points this contract defines, in evaluation order. */
export const DECISION_HOOK_POINTS: readonly DecisionHookPoint[] = Object.freeze([
  "pre_turn",
  "post_tool",
]);

/** Whether `value` names a hook point. */
export function isDecisionHookPoint(
  value: unknown,
): value is DecisionHookPoint {
  return value === "pre_turn" || value === "post_tool";
}

/**
 * One question asked of the decision model. The three shapes cover the
 * model's closed output schemas: a calibrated probability, a choice among
 * named alternatives, or a position on a rubric.
 *
 * `criteria` is the model's rubric. A predicate may omit it; the choice and
 * score shapes require it, because their answers are named or ordered by it.
 * Both are also required to name at least one alternative or level - an empty
 * rubric asks the model to choose from nothing or score on no scale - which
 * these types cannot express, since `{}` and `[]` are valid values of them. The
 * adapter that sends a question refuses such a one before the request exists
 * (`createTypeSafeJevGate`); a different adapter must refuse it too, because
 * the request is the caller's input and the backend should never be asked it.
 */
export type DecisionQuestion =
  | {
    readonly type: "predicate";
    readonly instructions: string;
    /** Optional named criteria the model weighs, keyed by criterion name. */
    readonly criteria?: Readonly<Record<string, string>>;
  }
  | {
    readonly type: "choice";
    readonly instructions: string;
    /** The alternatives, keyed by the value the answer reports as `choice`. */
    readonly criteria: Readonly<Record<string, string>>;
  }
  | {
    readonly type: "score";
    readonly instructions: string;
    /**
     * The rubric levels, lowest first; an answer scores positionally. Levels
     * must be distinct: a per-level probability is keyed by the level's index,
     * so a caller that maps those indices back to labels would get a collision.
     */
    readonly criteria: readonly string[];
  };

/** The question types this contract defines. */
export type DecisionQuestionType = DecisionQuestion["type"];

/**
 * The model's answer to one question. Intended payloads contain criteria keys
 * and numbers rather than free-form prose. Adapters must validate criteria
 * membership and numeric ranges; these types alone do not.
 */
export type DecisionAnswer =
  | {
    readonly type: "predicate";
    /** Calibrated probability in [0, 1] that the statement holds. */
    readonly probability: number;
  }
  | {
    readonly type: "choice";
    /** The chosen key, one of the question's criteria keys. */
    readonly choice: string;
    /** Probability per criteria key, in [0, 1] each. */
    readonly probabilities: Readonly<Record<string, number>>;
    /**
     * The model's self-reported confidence. Observability only: callers must
     * not use it to gate a decision.
     */
    readonly confidence?: number;
  }
  | {
    readonly type: "score";
    /** Position on the rubric, from 0 through `criteria.length - 1`, fractional allowed. */
    readonly score: number;
    /**
     * Probability per rubric level, in [0, 1] each. Keyed by the level's
     * 0-based index in the question's `criteria`, as a decimal string (`"0"`
     * through `String(criteria.length - 1)`), and reporting every level
     * including those at zero probability. The same keying an adapter's wire
     * uses, so an index key carries through unchanged.
     */
    readonly probabilities?: Readonly<Record<string, number>>;
    /**
     * The model's self-reported confidence. Observability only: callers must
     * not use it to gate a decision.
     */
    readonly confidence?: number;
  };

/** One evaluation: what was asked, and the state packet that was sent with it. */
export interface DecisionRequest {
  readonly hookPoint: DecisionHookPoint;
  /**
   * Caller-prepared plain text or canonical JSON. Callers must redact and
   * truncate it to the configured ceiling before evaluation; this type does
   * not enforce either condition. Do not pass raw transcripts or tool arguments.
   */
  readonly state: string;
  /** The questions to answer in one forward pass, keyed by a caller-chosen name. */
  readonly questions: Readonly<Record<string, DecisionQuestion>>;
}

/** What one answer cost, as the provider reported it. */
export interface DecisionUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

/** One completed evaluation. */
export interface DecisionEvaluation {
  /** The backend that answered, e.g. "typesafe-jev". */
  readonly provider: string;
  /** The model the backend ran, as it reports it. */
  readonly model: string;
  readonly hookPoint: DecisionHookPoint;
  /** One answer per requested question, keyed as the request keyed them. */
  readonly answers: Readonly<Record<string, DecisionAnswer>>;
  readonly usage: DecisionUsage;
  readonly durationMs: number;
}

/**
 * A decision backend. Implementations hold their own endpoint, credential
 * pointer and timeout; the caller supplies the request, the state packet and
 * the cancellation signal, and nothing else.
 */
export interface DecisionGate {
  /** The backend name, matching `DecisionEvaluation.provider`. */
  readonly provider: string;
  /** The configured model identifier. */
  readonly model: string;
  /**
   * Implementations must answer every question in `request` in one call and
   * reject when the backend is unreachable, refuses the request, times out, or
   * the signal aborts. Shadow callers must treat a rejection as "no answer".
   */
  evaluate(
    request: DecisionRequest,
    signal?: AbortSignal,
  ): Promise<DecisionEvaluation>;
}

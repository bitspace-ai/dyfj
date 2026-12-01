/**
 * The provider-neutral decision-gate contract: a bounded state packet goes to a
 * non-generative decision model, which answers typed questions with calibrated
 * numbers. Plain JSON-serializable data only - no I/O, no class instances - so
 * the seam survives the Rust JSON-RPC boundary (`specs/01-architecture.md` §10)
 * and any provider can sit behind it.
 *
 * The gate answers; it does not act. What a caller does with an answer (route a
 * turn, ask the operator, stop) is the caller's decision. A gate never sees raw
 * tool history: `DecisionRequest.state` arrives already redacted and truncated.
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
    /** The rubric levels, lowest first; an answer scores positionally. */
    readonly criteria: readonly string[];
  };

/** The question types this contract defines. */
export type DecisionQuestionType = DecisionQuestion["type"];

/**
 * The model's answer to one question. Every variant carries a calibrated
 * probability distribution or position; none carries free text.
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
     * The model's self-reported confidence. Observability only: it carries no
     * correctness signal, so it must never gate a decision.
     */
    readonly confidence?: number;
  }
  | {
    readonly type: "score";
    /** Position on the rubric, from 0 through `criteria.length - 1`, fractional allowed. */
    readonly score: number;
    /** Probability per rubric level, in [0, 1] each. */
    readonly probabilities?: Readonly<Record<string, number>>;
    /**
     * The model's self-reported confidence. Observability only: it carries no
     * correctness signal, so it must never gate a decision.
     */
    readonly confidence?: number;
  };

/** One evaluation: what was asked, and the state packet that was sent with it. */
export interface DecisionRequest {
  readonly hookPoint: DecisionHookPoint;
  /**
   * The bounded state packet: plain text or canonical JSON, already redacted
   * and truncated to the configured ceiling. Never raw transcript or tool
   * arguments.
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
   * Answer every question in `request` in one call. Rejects when the backend
   * is unreachable, refuses the request, or the signal aborts; a caller
   * running in shadow mode treats any rejection as "no answer".
   */
  evaluate(
    request: DecisionRequest,
    signal?: AbortSignal,
  ): Promise<DecisionEvaluation>;
}

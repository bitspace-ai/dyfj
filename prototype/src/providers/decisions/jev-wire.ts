/**
 * The TypeSafe System One wire format: the request body built from a
 * `DecisionRequest`, and the strict reading of the response body back into
 * `DecisionAnswer`s.
 *
 * Pure mapping only: no I/O, no transport, no clock. Every value that leaves
 * here is built from this module's own literals plus numbers and strings
 * already validated against the caller's request, so a malformed or hostile
 * response cannot ride a decision into an event row or a turn.
 *
 * The published wire shape: a request carries `state`, `model` and a
 * `questions` map; a response carries the answers under the same keys, each
 * tagged with its `type` (`noul`, `choice` or `score`), plus a `usage` object.
 *
 * The one place this adapter has to translate rather than rename is the
 * predicate: the contract calls it `predicate`, the wire calls it `noul`, and
 * the wire's answer field is also `noul`.
 */

import type {
  DecisionAnswer,
  DecisionQuestion,
  DecisionRequest,
  DecisionUsage,
} from "../../contract/mod.ts";
import { DecisionGateResponseInvalidError } from "./types.ts";

/** The published price per million input tokens, in US dollars. */
export const JEV_INPUT_USD_PER_MILLION_TOKENS = 0.042;

/**
 * Output tokens are billed at $0.00, so the price times zero. Stated rather
 * than implied, because `DecisionUsage.costUsd` bills both directions.
 */
export const JEV_OUTPUT_USD_PER_MILLION_TOKENS = 0;

/** One question as the wire states it. */
export type JevWireQuestion =
  | {
    readonly type: "noul";
    readonly instructions: string;
    readonly criteria?: Readonly<Record<string, string>>;
  }
  | {
    readonly type: "choice";
    readonly instructions: string;
    readonly criteria: Readonly<Record<string, string>>;
  }
  | {
    readonly type: "score";
    readonly instructions: string;
    readonly criteria: readonly string[];
  };

/** The request body. */
export interface JevWireRequest {
  readonly state: string;
  readonly model: string;
  readonly questions: Readonly<Record<string, JevWireQuestion>>;
}

/**
 * Map one contract question to its wire form. A predicate's `criteria` is
 * optional on both sides; the choice and score shapes require it, which the
 * contract's own types enforce.
 */
export function jevWireQuestion(question: DecisionQuestion): JevWireQuestion {
  switch (question.type) {
    case "predicate":
      return question.criteria === undefined
        ? { type: "noul", instructions: question.instructions }
        : {
          type: "noul",
          instructions: question.instructions,
          criteria: question.criteria,
        };
    case "choice":
      return {
        type: "choice",
        instructions: question.instructions,
        criteria: question.criteria,
      };
    case "score":
      return {
        type: "score",
        instructions: question.instructions,
        criteria: question.criteria,
      };
  }
}

/** Build the request body for one evaluation. */
export function jevWireRequest(
  request: DecisionRequest,
  model: string,
): JevWireRequest {
  const questions: Record<string, JevWireQuestion> = {};
  for (const [key, question] of Object.entries(request.questions)) {
    questions[key] = jevWireQuestion(question);
  }
  return { state: request.state, model, questions };
}

function invalid(detail: string): DecisionGateResponseInvalidError {
  return new DecisionGateResponseInvalidError(detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * A probability, which must be a finite number in [0, 1]. Out of range is
 * refused rather than clamped: a backend answering 1.4 has told us its scale
 * differs from ours, and a clamped number would hide that.
 */
function probabilityField(value: unknown, where: string): number {
  const probability = finiteNumber(value);
  if (probability === undefined || probability < 0 || probability > 1) {
    throw invalid(`${where} is not a probability in [0, 1]`);
  }
  return probability;
}

/** A confidence value: same shape and range as a probability. */
function confidenceField(
  value: unknown,
  where: string,
): number | undefined {
  return value === undefined ? undefined : probabilityField(value, where);
}

function mapNoul(answer: Record<string, unknown>): DecisionAnswer {
  return {
    type: "predicate",
    probability: probabilityField(answer["noul"], "noul"),
  };
}

function mapChoice(
  answer: Record<string, unknown>,
  criteriaKeys: readonly string[],
): DecisionAnswer {
  const choice = answer["choice"];
  if (typeof choice !== "string" || !criteriaKeys.includes(choice)) {
    throw invalid("choice is not one of the question's criteria keys");
  }
  const raw = answer["probabilities"];
  if (!isRecord(raw)) throw invalid("choice answer has no probabilities map");
  // Every requested alternative must be reported, and nothing else: a missing
  // key would leave a caller reading an undefined probability as zero.
  const reported = Object.keys(raw);
  if (reported.length !== criteriaKeys.length) {
    throw invalid("choice probabilities do not cover the criteria keys");
  }
  const probabilities: Record<string, number> = {};
  for (const key of criteriaKeys) {
    probabilities[key] = probabilityField(
      raw[key],
      `probabilities.${key}`,
    );
  }
  const confidence = confidenceField(answer["confidence"], "confidence");
  return confidence === undefined
    ? { type: "choice", choice, probabilities }
    : { type: "choice", choice, probabilities, confidence };
}

function mapScore(
  answer: Record<string, unknown>,
  levelCount: number,
): DecisionAnswer {
  const score = finiteNumber(answer["score"]);
  // 0-indexed over the rubric, fractional allowed: a probability-weighted
  // position between two levels is the model's answer, not a rounding error.
  const max = levelCount - 1;
  if (score === undefined || score < 0 || score > max) {
    throw invalid(`score is not within 0..${max}`);
  }
  const confidence = confidenceField(answer["confidence"], "confidence");
  // The wire's per-level `probabilities` are keyed by level index and `legend`
  // by that same index; the contract's `score.probabilities` is keyed by name.
  // Mapping index keys onto rubric labels is a decision the contract has not
  // made, so this adapter reports the score and the confidence and leaves that
  // optional field absent rather than guessing.
  return confidence === undefined
    ? { type: "score", score }
    : { type: "score", score, confidence };
}

/**
 * Read one answer for one requested question, refusing anything that is not
 * exactly the shape and range the question asked for.
 */
export function jevAnswerFor(
  question: DecisionQuestion,
  raw: unknown,
): DecisionAnswer {
  if (!isRecord(raw)) throw invalid("answer is not an object");
  const wireType = raw["type"];
  if (question.type === "predicate") {
    if (wireType !== "noul") {
      throw invalid("predicate question was answered as another type");
    }
    return mapNoul(raw);
  }
  if (question.type === "choice") {
    if (wireType !== "choice") {
      throw invalid("choice question was answered as another type");
    }
    return mapChoice(raw, Object.keys(question.criteria));
  }
  if (wireType !== "score") {
    throw invalid("score question was answered as another type");
  }
  return mapScore(raw, question.criteria.length);
}

/** The `usage` the backend reported, defaulted rather than refused. */
export function jevWireUsage(raw: unknown): {
  inputTokens: number;
  outputTokens: number;
} {
  if (!isRecord(raw)) return { inputTokens: 0, outputTokens: 0 };
  const input = finiteNumber(raw["input_tokens"]);
  const output = finiteNumber(raw["output_tokens"]);
  return {
    inputTokens: input === undefined || input < 0 ? 0 : input,
    outputTokens: output === undefined || output < 0 ? 0 : output,
  };
}

/**
 * What the backend billed: input tokens at the published rate, output tokens
 * at $0.00. Reported alongside the token counts, never instead of them.
 */
export function jevUsageCost(
  inputTokens: number,
  outputTokens: number,
): DecisionUsage {
  const costUsd = (inputTokens / 1_000_000) *
      JEV_INPUT_USD_PER_MILLION_TOKENS +
    (outputTokens / 1_000_000) * JEV_OUTPUT_USD_PER_MILLION_TOKENS;
  return { inputTokens, outputTokens, costUsd };
}

/**
 * The model the response says it ran, when it names one. A response that
 * names none leaves the caller's configured identifier in place.
 */
export function jevWireModel(raw: unknown, configured: string): string {
  return typeof raw === "string" && raw.trim() !== "" ? raw : configured;
}

/** One parsed response: the per-key answers and what the call billed. */
export interface JevWireEvaluation {
  readonly model: string;
  readonly answers: Readonly<Record<string, DecisionAnswer>>;
  readonly usage: DecisionUsage;
}

/**
 * Read a whole response body for a request. Every requested key must be
 * answered in the shape its question asked for; an extra answer for a
 * question that was not asked is ignored, because it cannot mislead a caller
 * that only reads its own keys.
 */
export function readJevEvaluation(
  body: unknown,
  request: DecisionRequest,
  configuredModel: string,
): JevWireEvaluation {
  if (!isRecord(body)) throw invalid("body is not a JSON object");
  const rawAnswers = body["answers"];
  if (!isRecord(rawAnswers)) throw invalid("body has no answers object");
  const answers: Record<string, DecisionAnswer> = {};
  for (const [key, question] of Object.entries(request.questions)) {
    if (!Object.hasOwn(rawAnswers, key)) {
      throw invalid("an answer is missing for a requested question");
    }
    answers[key] = jevAnswerFor(question, rawAnswers[key]);
  }
  const reported = jevWireUsage(body["usage"]);
  return {
    model: jevWireModel(body["model"], configuredModel),
    answers,
    usage: jevUsageCost(reported.inputTokens, reported.outputTokens),
  };
}

/**
 * The TypeSafe System One wire format: the request body built from a
 * `DecisionRequest`, and the strict reading of the response body back into
 * `DecisionAnswer`s.
 *
 * Pure mapping only: no I/O, no transport, no clock. A value that leaves here
 * is built from this module's own literals plus a number or string already
 * validated against the caller's request: answer values, probabilities, token
 * counts and the response's model identifier each pass a check below before it
 * travels. Numbers are range-checked and identifiers length- and
 * character-checked, so a malformed or hostile response cannot ride a decision
 * into an event row or a turn.
 *
 * The published wire shape: a request carries `state`, `model` and a
 * `questions` map; a response carries the answers under the same keys, each
 * tagged with its `type` (`noul`, `choice` or `score`), plus a `usage` object.
 * The state packet's size is the caller's to bound (`[decisions].max_state_bytes`
 * in the configuration); this module does not check it.
 *
 * The one place this adapter has to translate rather than rename is the
 * predicate: the contract calls it `predicate`, the wire calls it `noul`, and
 * the wire's answer field is also `noul`. A score answer's per-level
 * `probabilities` need no translation either: the wire keys them by rubric
 * index and the contract now keys them the same way.
 */

import type {
  DecisionAnswer,
  DecisionQuestion,
  DecisionRequest,
  DecisionUsage,
} from "../../contract/mod.ts";
import {
  DecisionGateRequestInvalidError,
  DecisionGateResponseInvalidError,
} from "./types.ts";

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
 *
 * Not exported: it maps a question without checking it, so it is reachable only
 * through `jevWireRequest`, which refuses an unsendable question first. An
 * exported mapper would be a way to build a body that skips every refusal.
 */
function jevWireQuestion(question: DecisionQuestion): JevWireQuestion {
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

/**
 * Build the request body for one evaluation.
 *
 * Every refusal here is caller input, and each happens before the body exists
 * so a request that cannot be sent is never paid for. The questions map is
 * built with `Object.fromEntries` rather than by assigning into `{}`: a
 * caller's question key is arbitrary text, and `questions["__proto__"] = …`
 * would set the object's prototype instead of adding an entry, so the key
 * would vanish from the wire body and the answer for it would then be
 * reported missing as though the backend were at fault.
 */
export function jevWireRequest(
  request: DecisionRequest,
  model: string,
): JevWireRequest {
  const entries = Object.entries(request.questions);
  if (entries.length === 0) {
    throw new DecisionGateRequestInvalidError(
      "a request must ask at least one question",
    );
  }
  const questions = Object.fromEntries(entries.map(([key, question]) => {
    // Refused here, before the request body exists, so a question the adapter
    // could not state or read back never reaches the network.
    assertSendable(question);
    return [key, jevWireQuestion(question)] as const;
  }));
  return { state: request.state, model, questions };
}

function invalid(detail: string): DecisionGateResponseInvalidError {
  return new DecisionGateResponseInvalidError(detail);
}

/**
 * Refuse a question the wire cannot carry. Every condition here is caller
 * input, not a backend answer, so each fails as the request error rather than
 * the response one, and each message names the condition only: a question's
 * key, its instructions and its criteria keys and levels are all
 * caller-supplied strings, and the thrown error is not a place for them to
 * travel.
 */
function assertSendable(question: DecisionQuestion): void {
  switch (question.type) {
    case "predicate":
      return;
    case "choice":
      assertNonEmptyCriteria(question.criteria);
      return;
    case "score":
      assertNonEmptyLevels(question.criteria);
      assertDistinctLevels(question.criteria);
      return;
  }
}

/**
 * Refuse a choice whose criteria map names no alternative. The answer reports
 * `choice` as one of those keys and a probability for each, so an empty map
 * leaves the question unanswerable while still costing a request: the wire
 * accepts it and the backend would be asked to choose from nothing. The choice
 * shape requires the field, so there is no shorter way to say "no named
 * alternatives" that this adapter has to honour.
 */
function assertNonEmptyCriteria(
  criteria: Readonly<Record<string, string>>,
): void {
  if (Object.keys(criteria).length === 0) {
    throw new DecisionGateRequestInvalidError(
      "a choice question's criteria must name at least one alternative",
    );
  }
}

/**
 * Refuse a score whose rubric has no levels. A score is a position from 0
 * through `criteria.length - 1`, so an empty rubric leaves no position to
 * report: a backend answering one could only answer out of range, and the
 * adapter would report its own impossible range as though the answer were at
 * fault.
 */
function assertNonEmptyLevels(levels: readonly string[]): void {
  if (levels.length === 0) {
    throw new DecisionGateRequestInvalidError(
      "a score question's rubric must name at least one level",
    );
  }
}

/**
 * Refuse a score rubric that names a level twice. The wire keys per-level
 * probabilities by rubric index, so a repeated label would make two indices
 * read as the same level and a caller unable to say which one a reported
 * probability belongs to.
 */
function assertDistinctLevels(levels: readonly string[]): void {
  if (new Set(levels).size !== levels.length) {
    throw new DecisionGateRequestInvalidError(
      "a score question's rubric levels must be distinct",
    );
  }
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
  // Named by position, never by the criteria key: a key is caller-supplied
  // text and a DomainError's message is treated as safe by construction
  // wherever it crosses the wire.
  const probabilities = Object.fromEntries(criteriaKeys.map((key, index) => [
    key,
    probabilityField(raw[key], `a choice probability at position ${index}`),
  ]));
  const confidence = confidenceField(answer["confidence"], "confidence");
  return confidence === undefined
    ? { type: "choice", choice, probabilities }
    : { type: "choice", choice, probabilities, confidence };
}

/**
 * A score's per-level probabilities, keyed by the rubric level's 0-based index
 * as a decimal string - the wire's own keying, which `legend` echoes. Every
 * level must be reported, zero-probability ones included: a missing key would
 * leave a caller reading an undefined weight as zero. Absent is allowed, and
 * an absent map is not the same answer as a map of zeros.
 */
function scoreProbabilities(
  value: unknown,
  levelCount: number,
): Readonly<Record<string, number>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalid("score probabilities are not a map");
  const reported = Object.keys(value);
  if (reported.length !== levelCount) {
    throw invalid("score probabilities do not cover every rubric level");
  }
  const probabilities: Record<string, number> = {};
  for (let index = 0; index < levelCount; index += 1) {
    const key = String(index);
    probabilities[key] = probabilityField(
      value[key],
      `probabilities.${key}`,
    );
  }
  return probabilities;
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
  const probabilities = scoreProbabilities(answer["probabilities"], levelCount);
  const confidence = confidenceField(answer["confidence"], "confidence");
  return {
    type: "score",
    score,
    ...(probabilities === undefined ? {} : { probabilities }),
    ...(confidence === undefined ? {} : { confidence }),
  };
}

/**
 * Read one answer for one requested question, refusing anything that is not
 * exactly the shape and range the question asked for.
 *
 * Not exported: it reads an answer against a question it does not validate, so
 * a rubric the adapter would refuse to send could still be read back here and
 * its refusal reported as a response failure - the misattribution the request
 * errors exist to prevent. `readJevEvaluation` is the one entry point.
 */
function jevAnswerFor(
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

/**
 * The most tokens one decision call may report. A decision response is a small
 * map of numbers over a state packet bounded in bytes, so a count past this is
 * not a measurement of anything this adapter sent: `tokens_input` and
 * `tokens_output` are `INT UNSIGNED` in the canonical schema, and a count the
 * store cannot hold would turn a recorded evaluation into a failed write.
 * 2^32 - 1, the ceiling those columns carry.
 */
export const JEV_MAX_REPORTED_TOKENS = 4_294_967_295;

/**
 * A reported token count, or zero when the backend did not report a usable one.
 * A count has to be a non-negative safe integer within
 * `JEV_MAX_REPORTED_TOKENS`: a fraction counts nobody, and an unbounded number
 * such as `1e300` would carry into `costUsd` and a spend row as a figure no
 * arithmetic on it can be trusted for. A count outside that shape reads as
 * absent, which is how this adapter already treats a missing or negative one -
 * the answer itself is what the caller asked for, and a broken accounting
 * field does not make the answer unusable.
 */
function reportedTokenCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
      value >= 0 && value <= JEV_MAX_REPORTED_TOKENS
    ? value
    : 0;
}

/**
 * The `usage` the backend reported, defaulted rather than refused. Not
 * exported: `readJevEvaluation` is the one entry point, so a caller cannot take
 * a token count out of a response body it did not also validate.
 */
function jevWireUsage(raw: unknown): {
  inputTokens: number;
  outputTokens: number;
} {
  if (!isRecord(raw)) return { inputTokens: 0, outputTokens: 0 };
  return {
    inputTokens: reportedTokenCount(raw["input_tokens"]),
    outputTokens: reportedTokenCount(raw["output_tokens"]),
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
 * The longest model identifier this adapter will carry. The identifier reaches
 * `DecisionEvaluation.model` and, once an evaluation is recorded, an event row,
 * so it is held to something a model name can be: a configured identifier is
 * already capped at 256 characters (`config/decisions-config.ts`), and this
 * matches it rather than inventing a second limit.
 */
export const JEV_MAX_MODEL_IDENTIFIER_LENGTH = 256;

/**
 * What a model identifier may look like: a letter or digit first, then letters,
 * digits and the separators model names actually use (`-`, `_`, `.`, `:`, `/`,
 * `+`). Deliberately closed: no whitespace, no control characters, no markup,
 * and no quotes or angle brackets, so a backend cannot put a line break, a
 * terminal escape or a fragment of HTML into a field the operator reads.
 */
const MODEL_IDENTIFIER_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/;

/**
 * The model the response says it ran, when it names one this adapter will
 * carry. A response that names none, or names something that is not a model
 * identifier - too long, or carrying characters a model name does not - leaves
 * the caller's configured identifier in place. The configured identifier is
 * the caller's own value, already validated at config load, so falling back
 * cannot introduce anything the backend chose.
 */
export function jevWireModel(raw: unknown, configured: string): string {
  if (typeof raw !== "string") return configured;
  if (raw.length > JEV_MAX_MODEL_IDENTIFIER_LENGTH) return configured;
  return MODEL_IDENTIFIER_SHAPE.test(raw) ? raw : configured;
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
  // Built with `Object.fromEntries` for the same reason the request body is: a
  // question key is arbitrary caller text, and bracket assignment into `{}`
  // would set the prototype for `"__proto__"` and drop the entry.
  const answers = Object.fromEntries(
    Object.entries(request.questions).map(([key, question]) => {
      // A question this adapter would not send cannot be answered either, and
      // reading one back would report the caller's own bad rubric as a
      // response failure. Read from any entry point, the answer for such a
      // question is a request error.
      assertSendable(question);
      if (!Object.hasOwn(rawAnswers, key)) {
        throw invalid("an answer is missing for a requested question");
      }
      return [key, jevAnswerFor(question, rawAnswers[key])] as const;
    }),
  );
  const reported = jevWireUsage(body["usage"]);
  return {
    model: jevWireModel(body["model"], configuredModel),
    answers,
    usage: jevUsageCost(reported.inputTokens, reported.outputTokens),
  };
}

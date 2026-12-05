// The TypeSafe Jev `DecisionGate` adapter over the scripted `HttpTransport`.
// Nothing here reaches the network: every exchange is scripted, the credential
// comes from `MapEnv`, and time comes from `ManualClock`.
//
// The response fixtures are pinned to one observed response: a live call with
// synthetic text against TypeSafe's System One endpoint, made by the operator,
// returning model `jev-1.14.0`. Every field name below is one that response
// carried. The synthetic state and questions are the ones the canary sent, so
// the whole body is reproducible from this file.

import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, it } from "node:test";
import { ManualClock } from "../../../testing/fakes/manual-clock.ts";
import { MapEnv } from "../../../testing/fakes/map-env.ts";
import {
  type RecordedRequest,
  ScriptedHttpTransport,
} from "../../../testing/fakes/scripted-http-transport.ts";
import {
  type DecisionQuestion,
  type DecisionRequest,
  DomainError,
} from "../../contract/mod.ts";
import {
  HostedProviderCredentialMissingError,
  ProviderAuthenticationError,
  ProviderRedirectedError,
  ProviderRequestFailedError,
  ProviderUnreachableError,
} from "../errors.ts";
import { ProviderRequestAbortedError } from "../shared/abort.ts";
import {
  createTypeSafeJevGate,
  DecisionGateRequestInvalidError,
  DecisionGateResponseInvalidError,
  JEV_ENDPOINT,
  JEV_MAX_MODEL_IDENTIFIER_LENGTH,
  JEV_MAX_REPORTED_TOKENS,
  JEV_MAX_RESPONSE_BYTES,
  JEV_REQUEST_INVALID,
  JEV_RESPONSE_INVALID,
  TYPESAFE_JEV_PROVIDER,
} from "./jev-adapter.ts";

// --- fixtures ---------------------------------------------------------------

/** Synthetic state: no Workbench session, prompt or tool output is involved. */
const SYNTHETIC_STATE =
  "A support ticket reads: my payouts have been failing since Tuesday.";

const QUESTIONS: Readonly<Record<string, DecisionQuestion>> = {
  is_urgent: {
    type: "predicate",
    instructions: "Does this message express urgency?",
  },
  department: {
    type: "choice",
    instructions: "Which team owns this?",
    criteria: {
      billing: "Money in or out, invoices, payouts",
      technical: "Product defects and integration errors",
    },
  },
  frustration: {
    type: "score",
    instructions: "How frustrated is the customer?",
    criteria: ["calm", "annoyed", "upset", "angry", "furious"],
  },
};

const request: DecisionRequest = Object.freeze({
  hookPoint: "pre_turn",
  state: SYNTHETIC_STATE,
  questions: QUESTIONS,
});

const FRUSTRATION_LEVELS = ["calm", "annoyed", "upset", "angry", "furious"];

/**
 * The observed canary response, verbatim. One answer of each wire type, the
 * model version the backend reported, and input and output token counts.
 *
 * The score answer carries both `legend` (level index to rubric label) and
 * per-level `probabilities` keyed by the same index. The contract's optional
 * `score.probabilities` is keyed that way too, so the map carries through as
 * the wire sent it - every level present, the zero-probability ones included -
 * and `legend` is the label lookup the contract does not need.
 */
const CANARY_BODY =
  '{"model":"jev-1.14.0","answers":{"is_urgent":{"type":"noul","noul":0.6},' +
  '"department":{"type":"choice","choice":"billing","confidence":1,' +
  '"probabilities":{"billing":1,"technical":0}},"frustration":{"type":"score",' +
  '"score":0.82,"confidence":0.64,"legend":{"0":"calm","1":"annoyed",' +
  '"2":"upset","3":"angry","4":"furious"},"probabilities":{"0":0.31,' +
  '"1":0.57,"2":0.12,"3":0,"4":0}}},"usage":{"input_tokens":397,' +
  '"output_tokens":66}}';

const OK_BODY = JSON.stringify({
  model: "jev-1.14.0",
  answers: {
    is_urgent: { type: "noul", noul: 0.95 },
    department: {
      type: "choice",
      choice: "billing",
      probabilities: { billing: 0.88, technical: 0.12 },
      confidence: 0.76,
    },
    frustration: {
      type: "score",
      score: 2.67,
      legend: {
        "0": "calm",
        "1": "annoyed",
        "2": "upset",
        "3": "angry",
        "4": "furious",
      },
      confidence: 0.61,
    },
  },
  usage: { input_tokens: 250_000, output_tokens: 42 },
});

function gateOver(
  script: ConstructorParameters<typeof ScriptedHttpTransport>[0],
  options: {
    env?: Record<string, string>;
    readings?: readonly number[];
    timeoutMs?: number;
  } = {},
) {
  const transport = new ScriptedHttpTransport(script);
  const env = new MapEnv(options.env ?? { TYPESAFE_API_KEY: "ts-test-key" });
  const clock = new ManualClock({ readings: options.readings });
  const gate = createTypeSafeJevGate(
    { model: "jev-latest", timeoutMs: options.timeoutMs ?? 3_000 },
    { fetch: transport.fetch, env, clock },
  );
  return { gate, transport, env, clock };
}

/** One-question request, so a fixture needs only the answer under test. */
function singleQuestion(
  question: DecisionQuestion,
  hookPoint: "pre_turn" | "post_tool" = "pre_turn",
): DecisionRequest {
  return {
    hookPoint,
    state: "synthetic",
    questions: { q: question },
  };
}

function singleAnswer(scriptBody: string) {
  return gateOver([{ respond: { body: scriptBody } }]);
}

function singleAnswerBody(answer: unknown, usage: unknown): string {
  return JSON.stringify({ answers: { q: answer }, usage });
}

function expectPinnedRequest(recorded: RecordedRequest): void {
  assert.equal(recorded.url, JEV_ENDPOINT);
  assert.equal(recorded.method, "POST");
  assert.equal(recorded.headers["authorization"], "Bearer ts-test-key");
  assert.equal(recorded.headers["content-type"], "application/json");
  assert.equal(recorded.redirect, "error");
}

function isInvalidResponse(error: unknown): boolean {
  return error instanceof DomainError &&
    error.message.startsWith(JEV_RESPONSE_INVALID);
}

/** The canary body padded to an exact byte length, as a single JSON document. */
function canaryPaddedTo(bytes: number): string {
  const head = JSON.stringify({
    ...JSON.parse(CANARY_BODY) as Record<string, unknown>,
    pad: "",
  });
  return JSON.stringify({
    ...JSON.parse(CANARY_BODY) as Record<string, unknown>,
    pad: "x".repeat(bytes - Buffer.byteLength(head)),
  });
}

/**
 * How many listeners a signal currently holds, read through Node's own
 * `getEventListeners` rather than a test double, so the assertion is about the
 * real object the caller passes in.
 */
function abortListenerCount(signal: AbortSignal): number {
  return getEventListeners(signal, "abort").length;
}

// --- request mapping --------------------------------------------------------

describe("TypeSafe Jev gate: request mapping", () => {
  it("posts to the pinned endpoint with the pinned headers", async () => {
    const { gate, transport } = gateOver([{ respond: { body: OK_BODY } }]);
    await gate.evaluate(request);
    expectPinnedRequest(transport.requests[0]!);
    transport.assertDone();
  });

  it("maps the three question shapes and the state packet into the wire body", async () => {
    const { gate, transport } = gateOver([{ respond: { body: OK_BODY } }]);
    await gate.evaluate(request);
    const body = JSON.parse(transport.requests[0]!.body);
    assert.equal(body.state, SYNTHETIC_STATE);
    assert.equal(body.model, "jev-latest");
    assert.deepEqual(body.questions.is_urgent, {
      type: "noul",
      instructions: "Does this message express urgency?",
    });
    assert.deepEqual(body.questions.department, {
      type: "choice",
      instructions: "Which team owns this?",
      criteria: {
        billing: "Money in or out, invoices, payouts",
        technical: "Product defects and integration errors",
      },
    });
    assert.deepEqual(body.questions.frustration, {
      type: "score",
      instructions: "How frustrated is the customer?",
      criteria: FRUSTRATION_LEVELS,
    });
    transport.assertDone();
  });

  it("sends a predicate's criteria when the question carries them", async () => {
    const question: DecisionQuestion = {
      type: "predicate",
      instructions: "Does this express urgency?",
      criteria: { urgency: "Needs action today" },
    };
    const { gate, transport } = singleAnswer(
      singleAnswerBody({ type: "noul", noul: 0.4 }, {
        input_tokens: 10,
        output_tokens: 0,
      }),
    );
    await gate.evaluate(singleQuestion(question));
    const body = JSON.parse(transport.requests[0]!.body);
    assert.deepEqual(body.questions.q.criteria, {
      urgency: "Needs action today",
    });
    transport.assertDone();
  });

  it("names itself with the provider and the configured model", () => {
    const { gate } = gateOver([]);
    assert.equal(gate.provider, TYPESAFE_JEV_PROVIDER);
    assert.equal(gate.provider, "typesafe-jev");
    assert.equal(gate.model, "jev-latest");
  });
});

// --- response mapping -------------------------------------------------------

describe("TypeSafe Jev gate: response mapping", () => {
  it("reads the observed canary response into one evaluation", async () => {
    const { gate, transport } = gateOver([{ respond: { body: CANARY_BODY } }]);
    const evaluation = await gate.evaluate(request);
    assert.deepEqual(evaluation, {
      provider: TYPESAFE_JEV_PROVIDER,
      model: "jev-1.14.0",
      hookPoint: "pre_turn",
      answers: {
        is_urgent: { type: "predicate", probability: 0.6 },
        department: {
          type: "choice",
          choice: "billing",
          probabilities: { billing: 1, technical: 0 },
          confidence: 1,
        },
        // Fractional on a five-level rubric, carrying the wire's per-level
        // probabilities keyed by rubric index.
        frustration: {
          type: "score",
          score: 0.82,
          probabilities: { "0": 0.31, "1": 0.57, "2": 0.12, "3": 0, "4": 0 },
          confidence: 0.64,
        },
      },
      usage: {
        inputTokens: 397,
        outputTokens: 66,
        costUsd: (397 / 1_000_000) * 0.042,
      },
      durationMs: evaluation.durationMs,
    });
    assert.equal(typeof evaluation.durationMs, "number");
    transport.assertDone();
  });

  it("maps noul to a predicate probability and choice to its key and distribution", async () => {
    const { gate } = gateOver([{ respond: { body: OK_BODY } }]);
    const evaluation = await gate.evaluate(request);
    assert.deepEqual(evaluation.answers.is_urgent, {
      type: "predicate",
      probability: 0.95,
    });
    assert.deepEqual(evaluation.answers.department, {
      type: "choice",
      choice: "billing",
      probabilities: { billing: 0.88, technical: 0.12 },
      confidence: 0.76,
    });
    assert.equal(evaluation.hookPoint, "pre_turn");
    assert.equal(evaluation.provider, "typesafe-jev");
  });

  it("carries a score's per-level probabilities through, keyed by rubric index", async () => {
    const { gate } = gateOver([{ respond: { body: CANARY_BODY } }]);
    const evaluation = await gate.evaluate(request);
    assert.deepEqual(evaluation.answers.frustration, {
      type: "score",
      score: 0.82,
      probabilities: { "0": 0.31, "1": 0.57, "2": 0.12, "3": 0, "4": 0 },
      confidence: 0.64,
    });
  });

  it("accepts a fractional score with no per-level probabilities", async () => {
    const { gate } = gateOver([{ respond: { body: OK_BODY } }]);
    const evaluation = await gate.evaluate(request);
    assert.deepEqual(evaluation.answers.frustration, {
      type: "score",
      score: 2.67,
      confidence: 0.61,
    });
  });

  it("accepts both rubric endpoints and a probability-weighted value", async () => {
    for (const score of [0, 1.43, 4]) {
      const { gate } = singleAnswer(
        singleAnswerBody({ type: "score", score }, {
          input_tokens: 10,
          output_tokens: 0,
        }),
      );
      const evaluation = await gate.evaluate(
        singleQuestion({
          type: "score",
          instructions: "How bad?",
          criteria: FRUSTRATION_LEVELS,
        }),
      );
      assert.deepEqual(evaluation.answers.q, { type: "score", score });
    }
  });

  it("reports the model the backend ran", async () => {
    const { gate } = gateOver([{ respond: { body: OK_BODY } }]);
    const evaluation = await gate.evaluate(request);
    assert.equal(evaluation.model, "jev-1.14.0");
  });

  it("keeps a model identifier that is a plausible model name", async () => {
    for (
      const model of [
        "jev-1.14.0",
        "meta-llama/Llama-3.1-8B",
        "system-one:v2",
        "vendor_model+int8",
      ]
    ) {
      const { gate } = singleAnswer(
        JSON.stringify({
          model,
          answers: { q: { type: "noul", noul: 0.2 } },
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      );
      const evaluation = await gate.evaluate(
        singleQuestion({ type: "predicate", instructions: "Is it urgent?" }),
      );
      assert.equal(evaluation.model, model);
    }
  });

  it("falls back to the configured model when the response names an unusable one", async () => {
    // The identifier reaches an evaluation and, once one is recorded, an event
    // row. Anything a model name cannot be falls back to the caller's own
    // configured identifier rather than travelling.
    for (
      const model of [
        "",
        "   ",
        "jev 1.14.0",
        "jev-1.14.0\u0007",
        "jev\n-1.14.0",
        "<script>alert(1)</script>",
        "\u001b[31mjev\u001b[0m",
        "x".repeat(JEV_MAX_MODEL_IDENTIFIER_LENGTH + 1),
      ]
    ) {
      const { gate } = singleAnswer(
        JSON.stringify({
          model,
          answers: { q: { type: "noul", noul: 0.2 } },
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      );
      const evaluation = await gate.evaluate(
        singleQuestion({ type: "predicate", instructions: "Is it urgent?" }),
      );
      assert.equal(
        evaluation.model,
        "jev-latest",
        `model ${JSON.stringify(model.slice(0, 20))} must fall back`,
      );
    }
  });

  it("accepts a model identifier exactly at the length bound, and not one char past", async () => {
    const atBound = "j".repeat(JEV_MAX_MODEL_IDENTIFIER_LENGTH);
    const pastBound = "j".repeat(JEV_MAX_MODEL_IDENTIFIER_LENGTH + 1);
    for (const [model, expected] of [
      [atBound, atBound],
      [pastBound, "jev-latest"],
    ] as const) {
      const { gate } = singleAnswer(
        JSON.stringify({
          model,
          answers: { q: { type: "noul", noul: 0.2 } },
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      );
      const evaluation = await gate.evaluate(
        singleQuestion({ type: "predicate", instructions: "Is it urgent?" }),
      );
      assert.equal(evaluation.model, expected);
    }
  });

  it("falls back to the configured model when the response names none", async () => {
    const { gate } = singleAnswer(
      JSON.stringify({
        answers: { q: { type: "noul", noul: 0.2 } },
        usage: { input_tokens: 10, output_tokens: 0 },
      }),
    );
    const evaluation = await gate.evaluate(
      singleQuestion({ type: "predicate", instructions: "Is it urgent?" }),
    );
    assert.equal(evaluation.model, "jev-latest");
  });

  it("preserves reported output tokens and bills input only, at $0.042 per million", async () => {
    const { gate } = gateOver([{ respond: { body: OK_BODY } }]);
    const evaluation = await gate.evaluate(request);
    assert.equal(evaluation.usage.inputTokens, 250_000);
    assert.equal(evaluation.usage.outputTokens, 42);
    assert.ok(
      Math.abs(evaluation.usage.costUsd - 0.0105) < 1e-12,
      `costUsd ${evaluation.usage.costUsd} != 0.0105`,
    );
  });

  it("reads an unusable reported token count as zero rather than carrying it", async () => {
    // A count the store cannot hold, or one that is not a count at all, is
    // defaulted rather than fed into `costUsd` and a spend row. The ceiling is
    // the schema's `INT UNSIGNED`, and anything past it - or fractional, or
    // negative, or not finite - reads as absent, which this adapter already
    // does for a missing count.
    const cases: readonly [unknown, unknown, number, number][] = [
      [1e300, 1e300, 0, 0],
      [Number.MAX_SAFE_INTEGER, 0, 0, 0],
      [JEV_MAX_REPORTED_TOKENS + 1, 0, 0, 0],
      [1.5, 2.5, 0, 0],
      [-1, -1, 0, 0],
      ["10", null, 0, 0],
      [JEV_MAX_REPORTED_TOKENS, 0, JEV_MAX_REPORTED_TOKENS, 0],
      [397, 66, 397, 66],
    ];
    for (const [input, output, inputTokens, outputTokens] of cases) {
      const { gate } = singleAnswer(
        JSON.stringify({
          answers: { q: { type: "noul", noul: 0.2 } },
          usage: { input_tokens: input, output_tokens: output },
        }),
      );
      const evaluation = await gate.evaluate(
        singleQuestion({ type: "predicate", instructions: "Is it urgent?" }),
      );
      assert.equal(evaluation.usage.inputTokens, inputTokens);
      assert.equal(evaluation.usage.outputTokens, outputTokens);
      assert.equal(
        evaluation.usage.costUsd,
        (inputTokens / 1_000_000) * 0.042,
        `cost for input ${String(input)} must stay finite and in range`,
      );
      assert.ok(Number.isFinite(evaluation.usage.costUsd));
    }
  });

  it("treats absent output tokens as zero and reports elapsed time", async () => {
    const withClock = gateOver(
      [{
        respond: {
          body: JSON.stringify({
            answers: { q: { type: "noul", noul: 0.2 } },
            usage: { input_tokens: 1_000_000 },
          }),
        },
      }],
      { readings: [1_000, 1_750] },
    );
    const evaluation = await withClock.gate.evaluate(
      singleQuestion({ type: "predicate", instructions: "Is it urgent?" }),
    );
    assert.equal(evaluation.usage.outputTokens, 0);
    assert.equal(evaluation.usage.costUsd, 0.042);
    assert.equal(evaluation.durationMs, 750);
  });
});

// --- credential -------------------------------------------------------------

describe("TypeSafe Jev gate: credential", () => {
  it("fails with a typed error naming TYPESAFE_API_KEY, and sends nothing", async () => {
    const { gate, transport } = gateOver([], { env: {} });
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof HostedProviderCredentialMissingError);
        assert.equal(error.envVar, "TYPESAFE_API_KEY");
        assert.match(error.message, /TYPESAFE_API_KEY/);
        return true;
      },
    );
    assert.equal(
      transport.requests.length,
      0,
      "an unauthenticated request must not be sent",
    );
  });
});

// --- rejections -------------------------------------------------------------

describe("TypeSafe Jev gate: rejections", () => {
  it("sends the trimmed key, so a stray newline cannot become an invalid header", async () => {
    // A resolver or `.env` file that leaves a trailing newline passes a trimmed
    // check; sending the untrimmed value would produce `Bearer key\n`, which
    // the platform rejects as an opaque `TypeError` no classification can read
    // as a credential problem.
    const { gate, transport } = gateOver([{ respond: { body: OK_BODY } }], {
      env: { TYPESAFE_API_KEY: "  ts-test-key\n" },
    });
    await gate.evaluate(request);
    assert.equal(
      transport.requests[0]!.headers["authorization"],
      "Bearer ts-test-key",
    );
    transport.assertDone();
  });

  it("classifies a refused credential as a provider authentication failure", async () => {
    const { gate } = gateOver([{ respond: { status: 401, body: "denied" } }]);
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => error instanceof ProviderAuthenticationError,
    );
  });

  it("reports an unclassified non-2xx by status, withholding the body", async () => {
    const { gate } = gateOver([{
      respond: { status: 500, body: '{"error":"internal detail"}' },
    }]);
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.match(error.message, /HTTP 500/);
        assert.ok(!error.message.includes("internal detail"));
        return true;
      },
    );
  });

  it("refuses a redirect response", async () => {
    const { gate } = gateOver([{ respond: { status: 307, body: "" } }]);
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => error instanceof ProviderRedirectedError,
    );
  });

  it("rejects a body that is not JSON", async () => {
    const { gate } = gateOver([{ respond: { body: "<html>nope</html>" } }]);
    await assert.rejects(() => gate.evaluate(request), isInvalidResponse);
  });

  it("rejects a response with no answers object", async () => {
    const { gate } = gateOver([{
      respond: { body: JSON.stringify({ usage: { input_tokens: 5 } }) },
    }]);
    await assert.rejects(() => gate.evaluate(request), isInvalidResponse);
  });

  it("rejects a response missing a requested question", async () => {
    const { gate } = gateOver([{
      respond: {
        body: JSON.stringify({
          answers: {
            is_urgent: { type: "noul", noul: 0.9 },
            department: {
              type: "choice",
              choice: "billing",
              probabilities: { billing: 0.9, technical: 0.1 },
            },
          },
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      },
    }]);
    await assert.rejects(() => gate.evaluate(request), isInvalidResponse);
  });

  it("rejects an answer whose shape does not match the question", async () => {
    const { gate } = gateOver([{
      respond: {
        body: JSON.stringify({
          answers: {
            is_urgent: { type: "noul", noul: 0.9 },
            department: {
              type: "choice",
              choice: "billing",
              probabilities: { billing: 0.9, technical: 0.1 },
            },
            frustration: { type: "noul", noul: 0.3 },
          },
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      },
    }]);
    await assert.rejects(() => gate.evaluate(request), isInvalidResponse);
  });

  it("rejects a probability outside 0..1", async () => {
    const { gate } = singleAnswer(
      singleAnswerBody({ type: "noul", noul: 1.4 }, {
        input_tokens: 10,
        output_tokens: 0,
      }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "predicate",
        instructions: "Is it urgent?",
      })),
      isInvalidResponse,
    );
  });

  it("rejects a choice that is not one of the requested keys", async () => {
    const question: DecisionQuestion = {
      type: "choice",
      instructions: "Which team?",
      criteria: { billing: "money", technical: "defects" },
    };
    const { gate } = singleAnswer(
      singleAnswerBody({
        type: "choice",
        choice: "sales",
        probabilities: { billing: 0.9, technical: 0.1 },
      }, { input_tokens: 10, output_tokens: 0 }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion(question)),
      isInvalidResponse,
    );
  });

  it("refuses a bad choice probability without quoting the caller's criteria key", async () => {
    // A criteria key is caller-supplied text, and a DomainError's message is
    // treated as safe by construction wherever it crosses the wire. The refusal
    // names the position, not the key.
    const key = "acct-4421-jane@corp";
    const { gate } = singleAnswer(
      singleAnswerBody({
        type: "choice",
        choice: key,
        probabilities: { [key]: 1.4, technical: 0.1 },
      }, { input_tokens: 10, output_tokens: 0 }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "choice",
        instructions: "Which team?",
        criteria: { [key]: "money", technical: "defects" },
      })),
      (error: unknown) => {
        assert.ok(error instanceof DecisionGateResponseInvalidError);
        assert.ok(!error.message.includes(key));
        assert.match(error.message, /a choice probability at position 0/);
        return true;
      },
    );
  });

  it("rejects a choice whose probabilities do not cover the criteria keys", async () => {
    const question: DecisionQuestion = {
      type: "choice",
      instructions: "Which team?",
      criteria: { billing: "money", technical: "defects" },
    };
    const { gate } = singleAnswer(
      singleAnswerBody({
        type: "choice",
        choice: "billing",
        probabilities: { billing: 1 },
      }, { input_tokens: 10, output_tokens: 0 }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion(question)),
      isInvalidResponse,
    );
  });

  it("rejects a score below 0 or above criteria.length-1", async () => {
    for (const score of [-0.1, 4.1]) {
      const question: DecisionQuestion = {
        type: "score",
        instructions: "How bad?",
        criteria: FRUSTRATION_LEVELS,
      };
      const { gate } = singleAnswer(
        singleAnswerBody({ type: "score", score }, {
          input_tokens: 10,
          output_tokens: 0,
        }),
      );
      await assert.rejects(
        () => gate.evaluate(singleQuestion(question)),
        isInvalidResponse,
        `score ${score} should be rejected`,
      );
    }
  });

  it("rejects a score answer that does not carry every rubric level", async () => {
    const { gate } = singleAnswer(
      singleAnswerBody({
        type: "score",
        score: 1.5,
        probabilities: { "0": 0.4, "1": 0.6 },
      }, { input_tokens: 10, output_tokens: 0 }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "score",
        instructions: "How bad?",
        criteria: FRUSTRATION_LEVELS,
      })),
      isInvalidResponse,
    );
  });

  it("rejects a score answer whose probabilities are not keyed by rubric index", async () => {
    const { gate } = singleAnswer(
      singleAnswerBody({
        type: "score",
        score: 1.5,
        probabilities: {
          calm: 0.4,
          annoyed: 0.6,
          upset: 0,
          angry: 0,
          furious: 0,
        },
      }, { input_tokens: 10, output_tokens: 0 }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "score",
        instructions: "How bad?",
        criteria: FRUSTRATION_LEVELS,
      })),
      isInvalidResponse,
    );
  });

  it("rejects a score probability outside 0..1", async () => {
    const { gate } = singleAnswer(
      singleAnswerBody({
        type: "score",
        score: 1.5,
        probabilities: { "0": 1.4, "1": 0.6, "2": 0, "3": 0, "4": 0 },
      }, { input_tokens: 10, output_tokens: 0 }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "score",
        instructions: "How bad?",
        criteria: FRUSTRATION_LEVELS,
      })),
      isInvalidResponse,
    );
  });

  it("rejects a score question whose rubric repeats a level, before sending", async () => {
    const { gate, transport } = singleAnswer(
      singleAnswerBody({ type: "score", score: 0.5 }, {
        input_tokens: 10,
        output_tokens: 0,
      }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "score",
        instructions: "How bad?",
        criteria: ["calm", "upset", "calm"],
      })),
      (error: unknown) => {
        // Caller input, not a backend answer: the request error class, never
        // the response one.
        assert.ok(error instanceof DecisionGateRequestInvalidError);
        assert.ok(!(error instanceof DecisionGateResponseInvalidError));
        // The message names the condition and quotes nothing the caller sent -
        // not the question key, not the instructions, not a level. It is the
        // fixed text, so there is nothing else in it to leak.
        assert.equal(
          error.message,
          `${JEV_REQUEST_INVALID}: ` +
            "a score question's rubric levels must be distinct",
        );
        return true;
      },
    );
    assert.equal(
      transport.requests.length,
      0,
      "a duplicate rubric level must be refused before the request is sent",
    );
  });

  it("rejects a response body one byte past the 256 KiB bound", async () => {
    // An otherwise-valid canary response padded to exactly one byte over the
    // cap. The body parses and validates if it is read, so the cap is the only
    // thing that can refuse it: remove the bound and this call succeeds, which
    // is what makes it a regression test for the bound rather than for JSON
    // parsing. One byte past, not far past, so a check that tolerated a slack
    // of a few KB would fail here.
    const body = canaryPaddedTo(JEV_MAX_RESPONSE_BYTES + 1);
    assert.equal(Buffer.byteLength(body), JEV_MAX_RESPONSE_BYTES + 1);
    const { gate, transport } = gateOver([{ respond: { body } }]);
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof DecisionGateResponseInvalidError);
        // The refusal names the cap it applied, so an unrelated shape failure
        // cannot stand in for it.
        assert.equal(error.message, `${JEV_RESPONSE_INVALID}: body exceeds ${
          JEV_MAX_RESPONSE_BYTES
        } bytes`);
        return true;
      },
    );
    assert.equal(
      transport.requests.length,
      1,
      "the cap is enforced while reading the body, not before the request",
    );
    transport.assertDone();
  });

  it("accepts a response body exactly at the bound", async () => {
    // The sibling of the test above: the same padded shape, exactly at the
    // cap, is read and evaluated. Together they pin the boundary at one byte,
    // rather than "large bodies fail".
    const body = canaryPaddedTo(JEV_MAX_RESPONSE_BYTES);
    assert.equal(Buffer.byteLength(body), JEV_MAX_RESPONSE_BYTES);
    const { gate } = gateOver([{ respond: { body } }]);
    const evaluation = await gate.evaluate(request);
    assert.equal(evaluation.answers.is_urgent?.type, "predicate");
  });

  it("refuses an empty choice criteria map before sending", async () => {
    const { gate, transport } = singleAnswer(
      singleAnswerBody({ type: "choice", choice: "a", probabilities: { a: 1 } }, {
        input_tokens: 10,
        output_tokens: 0,
      }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "choice",
        instructions: "Which team?",
        criteria: {},
      })),
      (error: unknown) => {
        assert.ok(error instanceof DecisionGateRequestInvalidError);
        assert.ok(!(error instanceof DecisionGateResponseInvalidError));
        assert.equal(
          error.message,
          `${JEV_REQUEST_INVALID}: ` +
            "a choice question's criteria must name at least one alternative",
        );
        return true;
      },
    );
    assert.equal(
      transport.requests.length,
      0,
      "an empty criteria map must be refused before the request is sent",
    );
  });

  it("refuses an empty score rubric before sending", async () => {
    const { gate, transport } = singleAnswer(
      singleAnswerBody({ type: "score", score: 0 }, {
        input_tokens: 10,
        output_tokens: 0,
      }),
    );
    await assert.rejects(
      () => gate.evaluate(singleQuestion({
        type: "score",
        instructions: "How bad?",
        criteria: [],
      })),
      (error: unknown) => {
        assert.ok(error instanceof DecisionGateRequestInvalidError);
        assert.ok(!(error instanceof DecisionGateResponseInvalidError));
        assert.equal(
          error.message,
          `${JEV_REQUEST_INVALID}: ` +
            "a score question's rubric must name at least one level",
        );
        return true;
      },
    );
    assert.equal(
      transport.requests.length,
      0,
      "an empty rubric must be refused before the request is sent",
    );
  });

  it("refuses an empty rubric or criteria map on a mixed request, before sending", async () => {
    // The refusal happens while the body is built, so one bad question
    // refuses the whole request - the well-formed questions beside it are not
    // sent on their own. Both bad shapes are covered, because a regression
    // that let either one through would pay for the call.
    for (const bad of [
      {
        type: "score",
        instructions: "How frustrated is the customer?",
        criteria: [],
      },
      {
        type: "choice",
        instructions: "Which team owns this?",
        criteria: {},
      },
    ] satisfies readonly DecisionQuestion[]) {
      const { gate, transport } = gateOver([{ respond: { body: OK_BODY } }]);
      await assert.rejects(
        () => gate.evaluate({
          hookPoint: "pre_turn",
          state: SYNTHETIC_STATE,
          questions: { is_urgent: QUESTIONS.is_urgent!, bad },
        }),
        (error: unknown) => error instanceof DecisionGateRequestInvalidError,
      );
      assert.equal(
        transport.requests.length,
        0,
        `an empty ${bad.type} rubric must refuse the whole request`,
      );
    }
  });

  it("refuses a request that asks no questions, before sending", async () => {
    // A paid call that asks nothing buys nothing: the questions map is the
    // content of the request, and an empty one is the caller's mistake.
    const { gate, transport } = gateOver([{ respond: { body: OK_BODY } }]);
    await assert.rejects(
      () => gate.evaluate({
        hookPoint: "pre_turn",
        state: SYNTHETIC_STATE,
        questions: {},
      }),
      (error: unknown) => {
        assert.ok(error instanceof DecisionGateRequestInvalidError);
        assert.ok(!(error instanceof DecisionGateResponseInvalidError));
        assert.equal(
          error.message,
          `${JEV_REQUEST_INVALID}: a request must ask at least one question`,
        );
        return true;
      },
    );
    assert.equal(transport.requests.length, 0);
  });

  it("carries a question keyed __proto__ as an own key, and reads its answer back", async () => {
    // `"__proto__"` is an own key of a `JSON.parse` result, and bracket
    // assignment into `{}` would set the prototype instead of adding an entry -
    // the key would vanish from the wire body and the answer for it would then
    // be reported missing as though the backend were at fault.
    const { gate, transport } = gateOver([{
      respond: {
        body: JSON.stringify({
          answers: JSON.parse('{"__proto__":{"type":"noul","noul":0.7}}'),
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      },
    }]);
    const questions = JSON.parse(
      '{"__proto__":{"type":"predicate","instructions":"Is it urgent?"}}',
    ) as Record<string, DecisionQuestion>;
    const evaluation = await gate.evaluate({
      hookPoint: "pre_turn",
      state: SYNTHETIC_STATE,
      questions,
    });
    const sent = JSON.parse(transport.requests[0]!.body);
    assert.deepEqual(Object.keys(sent.questions), ["__proto__"]);
    assert.deepEqual(
      Object.getOwnPropertyDescriptor(evaluation.answers, "__proto__")?.value,
      { type: "predicate", probability: 0.7 },
    );
    assert.equal(
      Object.getPrototypeOf(evaluation.answers),
      Object.prototype,
      "an answer map must not have had its prototype replaced",
    );
    transport.assertDone();
  });

  it("still accepts a one-level rubric and a one-alternative choice", async () => {
    // The floor is one, not two: the smallest rubric and the smallest criteria
    // map are valid input and must still be sent.
    const { gate, transport } = gateOver([{
      respond: {
        body: JSON.stringify({
          answers: {
            verdict: { type: "noul", noul: 0.8 },
            level: { type: "score", score: 0 },
            pick: { type: "choice", choice: "a", probabilities: { a: 1 } },
          },
          usage: { input_tokens: 10, output_tokens: 0 },
        }),
      },
    }]);
    const evaluation = await gate.evaluate({
      hookPoint: "pre_turn",
      state: SYNTHETIC_STATE,
      questions: {
        verdict: { type: "predicate", instructions: "Is it urgent?" },
        level: {
          type: "score",
          instructions: "How bad?",
          criteria: ["only"],
        },
        pick: {
          type: "choice",
          instructions: "Which?",
          criteria: { a: "the only one" },
        },
      },
    });
    assert.deepEqual(evaluation.answers, {
      verdict: { type: "predicate", probability: 0.8 },
      level: { type: "score", score: 0 },
      pick: { type: "choice", choice: "a", probabilities: { a: 1 } },
    });
    const body = JSON.parse(transport.requests[0]!.body);
    assert.deepEqual(body.questions.level.criteria, ["only"]);
    assert.deepEqual(body.questions.pick.criteria, { a: "the only one" });
    transport.assertDone();
  });
});

// --- timeout and cancellation ----------------------------------------------

describe("TypeSafe Jev gate: timeout and cancellation", () => {
  it("fails as an unreachable provider when the deadline elapses first", async () => {
    const { gate } = gateOver([{ respond: { withholdHeaders: true } }], {
      timeoutMs: 20,
    });
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof ProviderUnreachableError);
        assert.equal(error.reason, "timeout");
        assert.match(error.message, /20ms/);
        return true;
      },
    );
  });

  it("rejects an already-aborted call as the typed cancellation, sending nothing", async () => {
    const { gate, transport } = gateOver([{ respond: { body: OK_BODY } }]);
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    controller.abort(reason);
    await assert.rejects(
      () => gate.evaluate(request, controller.signal),
      (error: unknown) => {
        // The same class every other adapter reports cancellation with, not the
        // caller's raw reason: the raw reason is an arbitrary object, and a
        // caller reading a class would otherwise see two shapes for one cause.
        assert.ok(error instanceof ProviderRequestAbortedError);
        assert.equal(error.cause, reason);
        assert.equal(error.elapsedMs, 0);
        return true;
      },
    );
    assert.equal(transport.requests.length, 0);
  });

  it("rejects when the caller aborts mid-flight, as the typed cancellation", async () => {
    const { gate } = gateOver([{ respond: { withholdHeaders: true } }], {
      timeoutMs: 5_000,
    });
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const pending = gate.evaluate(request, controller.signal);
    const rejection = assert.rejects(pending, (error: unknown) => {
      assert.ok(error instanceof ProviderRequestAbortedError);
      assert.equal(error.cause, reason);
      return true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(reason);
    await rejection;
  });

  it("rejects a caller abort during the body read as the typed cancellation", async () => {
    // Headers arrive, then the body stalls: the abort lands inside the success
    // path's read, not on the wait for headers, and must still be the same
    // class.
    const { gate } = gateOver([{
      respond: { body: "{\"answers\":", holdOpen: true },
    }], { timeoutMs: 5_000 });
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const rejection = assert.rejects(
      gate.evaluate(request, controller.signal),
      (error: unknown) => {
        assert.ok(error instanceof ProviderRequestAbortedError);
        assert.equal(error.cause, reason);
        return true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(reason);
    await rejection;
  });

  it("reports the timeout when the deadline fired before the caller aborted", async () => {
    // The deadline fired first and the call had already settled as the timeout
    // by the time the caller aborted, so this pins the timeout report on that
    // ordering. It does not reach the branch where both flags are true inside
    // one classification: the rejection happens before the late abort lands.
    // The pinned pair of flags is covered in "reports the timeout when the
    // deadline and the caller abort are both set at once" below.
    const { gate } = gateOver([{ respond: { withholdHeaders: true } }], {
      timeoutMs: 10,
    });
    const controller = new AbortController();
    const rejection = assert.rejects(
      gate.evaluate(request, controller.signal),
      (error: unknown) => {
        assert.ok(error instanceof ProviderUnreachableError);
        assert.equal(error.reason, "timeout");
        return true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    controller.abort(new Error("caller cancelled"));
    await rejection;
  });

  it("reports the timeout when the deadline and the caller abort are both set at once", async () => {
    // The one classification that sees both flags true. The body is a stream the
    // test settles by hand, so it can hold the read open until the deadline has
    // fired and the caller has aborted, then fail it: by then
    // `deadline.elapsed()` and `signal.aborted` are both true, and the deadline
    // is what decides.
    let fail: ((error: unknown) => void) | undefined;
    const stalledBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"answers":'));
        fail = (error: unknown) => controller.error(error);
      },
    });
    const { gate } = gateOver([{
      respond: () => new Response(stalledBody, { status: 200 }),
    }], { timeoutMs: 10 });
    const controller = new AbortController();
    const rejection = assert.rejects(
      gate.evaluate(request, controller.signal),
      (error: unknown) => {
        assert.ok(error instanceof ProviderUnreachableError);
        assert.equal(error.reason, "timeout");
        return true;
      },
    );
    // Both conditions, set before the read settles: the deadline elapses, then
    // the caller aborts, and only then does the body fail.
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort(new Error("caller cancelled"));
    assert.equal(controller.signal.aborted, true);
    fail!(new Error("body failed after both"));
    await rejection;
  });

  it("classifies a body read that resets mid-stream as a transport failure", async () => {
    // A body that dies part-way is not this backend's shape failure: it is the
    // provider or the network going away, and the shared classifier names it.
    const resetting = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"answers":'));
        controller.error(new Error("connection reset by peer"));
      },
    });
    const { gate } = gateOver([{
      respond: () => new Response(resetting, { status: 200 }),
    }]);
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof ProviderUnreachableError);
        assert.equal(error.reason, "network");
        return true;
      },
    );
  });

  it("classifies an unrecognised body read failure as an unclassified request failure", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("no idea what happened"));
      },
    });
    const { gate } = gateOver([{
      respond: () => new Response(broken, { status: 200 }),
    }]);
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        // Not the response-shape class: the body never arrived intact, so it was
        // never read as a document.
        assert.ok(error instanceof ProviderRequestFailedError);
        assert.ok(!(error instanceof DecisionGateResponseInvalidError));
        assert.ok(error.message.includes("typesafe-jev"));
        assert.ok(!error.message.includes("no idea what happened"));
        return true;
      },
    );
  });

  it("fails as an unreachable timeout when the body stalls after headers on a 2xx", async () => {
    // The case the whole-call deadline exists for. Every other deadline test
    // withholds the headers; if the body read stopped being bound to the
    // deadline, only this one would fail.
    const { gate } = gateOver([{
      respond: { body: "{\"answers\":", holdOpen: true },
    }], { timeoutMs: 20 });
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof ProviderUnreachableError);
        assert.equal(error.reason, "timeout");
        return true;
      },
    );
  });

  it("rejects a caller abort during a non-2xx body read as the typed cancellation", async () => {
    // The same check as the timeout above, for the caller's side: the error-body
    // reader swallows the abort, so the signal is consulted after the read and
    // the cancellation is not reported as an unclassified 500.
    const { gate } = gateOver([{
      respond: { status: 500, body: "partial", holdOpen: true },
    }], { timeoutMs: 5_000 });
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const rejection = assert.rejects(
      gate.evaluate(request, controller.signal),
      (error: unknown) => {
        assert.ok(error instanceof ProviderRequestAbortedError);
        assert.equal(error.cause, reason);
        return true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(reason);
    await rejection;
  });

  it("fails as an unreachable timeout when a non-2xx body stalls after headers", async () => {
    // `readBoundedErrorBody` reports a cut read as truncation rather than
    // rethrowing the abort, so without a check after the read this would
    // classify as an unclassified 500 instead of the timeout it was.
    const { gate } = gateOver([{
      respond: { status: 500, body: "partial", holdOpen: true },
    }], { timeoutMs: 20 });
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) => {
        assert.ok(error instanceof ProviderUnreachableError);
        assert.equal(error.reason, "timeout");
        return true;
      },
    );
  });

  it("removes the listener it put on the caller's signal after a success", async () => {
    const { gate } = gateOver([{ respond: { body: OK_BODY } }]);
    const controller = new AbortController();
    // Before the call, so this listener is the one already registered: the
    // gate's own must be gone again by the time the call settles.
    controller.signal.addEventListener("abort", () => {});
    const before = abortListenerCount(controller.signal);
    await gate.evaluate(request, controller.signal);
    assert.equal(
      abortListenerCount(controller.signal),
      before,
      "a completed call must not leave a listener on the caller's signal",
    );
  });

  it("removes the listener it put on the caller's signal after a response failure", async () => {
    const { gate } = gateOver([{ respond: { body: "<html>nope</html>" } }]);
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => {});
    const before = abortListenerCount(controller.signal);
    await assert.rejects(
      () => gate.evaluate(request, controller.signal),
      isInvalidResponse,
    );
    assert.equal(
      abortListenerCount(controller.signal),
      before,
      "a failed call must not leave a listener on the caller's signal",
    );
  });

  it("removes the listener it put on the caller's signal after a transport failure", async () => {
    const { gate } = gateOver([{
      respond: { status: 401, body: "denied" },
    }]);
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => {});
    const before = abortListenerCount(controller.signal);
    await assert.rejects(
      () => gate.evaluate(request, controller.signal),
      (error: unknown) => error instanceof ProviderAuthenticationError,
    );
    assert.equal(abortListenerCount(controller.signal), before);
  });

  it("does not accumulate a listener per evaluation on a reused caller signal", async () => {
    const { gate } = gateOver([
      { respond: { body: OK_BODY } },
      { respond: { body: OK_BODY } },
      { respond: { body: "<html>nope</html>" } },
    ]);
    // One signal for a whole turn, as a caller holds it: repeated shadow calls
    // must not grow the listener list.
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => {});
    const before = abortListenerCount(controller.signal);
    await gate.evaluate(request, controller.signal);
    await gate.evaluate(request, controller.signal);
    await assert.rejects(() => gate.evaluate(request, controller.signal));
    assert.equal(abortListenerCount(controller.signal), before);
  });

  it("still cancels when the caller aborts after a completed call", async () => {
    // The listener is removed, not the join: an abort that arrives while a
    // call is in flight still settles it, as the caller's abort rather than as
    // this call's deadline.
    const { gate } = gateOver([
      { respond: { body: OK_BODY } },
      { respond: { withholdHeaders: true } },
    ]);
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    await gate.evaluate(request, controller.signal);
    const pending = gate.evaluate(request, controller.signal);
    const rejection = assert.rejects(pending, (error: unknown) => {
      assert.ok(error instanceof ProviderRequestAbortedError);
      // The caller's own abort reason, carried through unchanged.
      assert.equal(error.cause, reason);
      return true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(reason);
    await rejection;
  });

  it("keeps the deadline when the caller supplies no signal", async () => {
    const { gate } = gateOver([{ respond: { withholdHeaders: true } }], {
      timeoutMs: 20,
    });
    await assert.rejects(
      () => gate.evaluate(request),
      (error: unknown) =>
        error instanceof ProviderUnreachableError &&
        error.reason === "timeout",
    );
  });
});

/**
 * Turn receipts and the budget tally: the operator-facing summary lines a
 * native turn prints and persists. Pure formatting, no I/O.
 */

import type { ShadowSpend } from "./turn-state.ts";
import type { WorkbenchCallTimings } from "../providers/mod.ts";
import type {
  AskContextProfile,
  PackedContextSummary,
} from "../context/mod.ts";
import type { BudgetTallyMode } from "../config/mod.ts";
import {
  type CostBasis,
  formatHistoryOmissionSummary,
  type HistoryOmissionReceipt,
} from "../contract/mod.ts";
import type { AutoApprovals } from "../contract/mod.ts";
import { formatMoney } from "./route.ts";
import type { StepStopReason } from "./step-budget.ts";
import type { WorkbenchValidationSummary } from "./runtime-types.ts";

export interface WorkbenchReceiptInput {
  sessionId: string;
  traceId: string;
  modelName: string;
  modelSlug: string;
  provider?: string;
  api?: string;
  tier: 0 | 1 | 2;
  routingReason: string;
  /** This turn's actual spend. */
  totalCostUsd: number;
  shadowSpend?: ShadowSpend;
  /**
   * The session's actual spend including this turn, as the session envelope
   * counts it. Absent where no session figure applies.
   */
  sessionCostUsd?: number;
  /** Where `totalCostUsd` came from; a priced estimate is marked `~`. */
  costBasis?: CostBasis;
  totalTokensInput: number;
  totalTokensOutput: number;
  totalCacheReadTokens?: number;
  totalCacheWriteTokens?: number;
  /** Reported or abort-estimated reasoning/thinking tokens (else 0). */
  totalReasoningTokens?: number;
  totalCalls: number;
  /**
   * How the turn ended. A `length` stop renders a `Stop:` line naming the
   * output limit; any other reason renders nothing.
   */
  stopReason?: "stop" | "length" | "tool_use" | "error" | "aborted";
  contextBudget?: PackedContextSummary;
  contextProfile?: AskContextProfile;
  timings?: WorkbenchCallTimings;
  contextSources?: string[];
  paidInferenceUsed?: boolean;
  estimatedCostUsd?: number;
  workletId?: string;
  totalElapsedMs?: number;
  validation?: WorkbenchValidationSummary;
  agent: {
    toolStepsUsed: number;
    maxToolSteps: number;
    limitReached: boolean;
    handoff?: "model" | "notice";
    /** The configured soft limit, before any extension. */
    softToolSteps?: number;
    /** Why the step budget stopped tool use. */
    stepStopReason?: StepStopReason;
    autoApprovals?: AutoApprovals;
  };
  /**
   * Best-effort event writes that failed this session. Zero renders nothing;
   * any other value renders a warning line — an audit-log gap must be
   * visible on the receipt, not discoverable only by inspecting the event
   * log.
   */
  skippedEventWrites?: number;
  historyOmission?: HistoryOmissionReceipt;
  /**
   * Set when the turn ended with no reply after a failed tool step; renders
   * as a `WARNING:` line, which every client shows beside the answer.
   */
  turnEndNotice?: string;
}

export interface BudgetTallyInput {
  turn: {
    tokensInput: number;
    tokensOutput: number;
    costUsd: number;
    tier: 0 | 1 | 2;
  };
  session: {
    /** The session's spend including this turn (`BudgetTracker.sessionSpentUsd`). */
    totalCostUsd: number;
    paidCalls: number;
    sessionLimitUsd: number;
  };
}

/**
 * The actual cost, labelled by where it came from once it is above zero: a
 * catalog estimate gets `~` and says so, a billed amount says so. A free turn
 * costs exactly nothing either way.
 */
function actualCost(usd: number, basis: CostBasis | undefined): string {
  if (!(usd > 0) || basis === undefined) return formatMoney(usd);
  return basis === "provider_billed"
    ? `${formatMoney(usd)} (billed)`
    : `~${formatMoney(usd)} (catalog estimate)`;
}

/**
 * The effective step policy, in parentheses: the soft limit the turn was
 * configured for, and - when the budget stopped it rather than the model -
 * why. Empty for a turn inside its soft limit, so a short turn's receipt is
 * what it always was.
 *
 * A turn the budget stopped never reads "limit reached": a stall two steps
 * past a soft limit of 32 reached no limit, and a receipt that said it did
 * would be wrong. The handoff marker folds into the same parenthetical, so
 * the line stays one clause.
 */
export function stepPolicySegment(agent: {
  softToolSteps?: number;
  maxToolSteps: number;
  stepStopReason?: StepStopReason;
  limitReached: boolean;
  handoff?: "model" | "notice";
}): string {
  const parts: string[] = [];
  // A turn inside its soft limit reports nothing extra: its receipt is the
  // one it always was. Past it, the soft limit is named, because the reported
  // limit is then the extended one.
  if (
    agent.softToolSteps !== undefined &&
    (agent.softToolSteps !== agent.maxToolSteps ||
      agent.stepStopReason !== undefined)
  ) {
    parts.push(`soft ${agent.softToolSteps}`);
  }
  if (agent.stepStopReason !== undefined) {
    parts.push(`stopped: ${agent.stepStopReason}`);
    if (agent.limitReached) parts.push(handoffText(agent.handoff));
  }
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

/** How a turn that reached its limit left the handoff, for the receipt. */
function handoffText(handoff: "model" | "notice" | undefined): string {
  return handoff === "model" ? "handoff" : "handoff failed";
}

/**
 * The marker a fixed-limit turn carries once it reaches its limit, which is
 * the text it always printed. A turn the budget stopped carries the same
 * information inside its policy parenthetical instead.
 */
function limitReachedText(agent: {
  handoff?: "model" | "notice";
}): string {
  return agent.handoff === "model"
    ? " (limit reached; handoff)"
    : agent.handoff === "notice"
    ? " (limit reached; handoff failed, notice)"
    : " (limit reached)";
}

export function buildWorkbenchReceipt(input: WorkbenchReceiptInput): string {
  const lines = [
    "Workbench receipt",
    `Session: ${input.sessionId}`,
    `Trace:   ${input.traceId}`,
  ];
  if (input.workletId) {
    lines.push(`Worklet: ${input.workletId}`);
  }
  if (input.provider || input.api) {
    lines.push(
      `Provider: ${input.provider ?? "unknown"} / ${input.api ?? "unknown"}`,
    );
  }
  lines.push(
    `Model:   ${input.modelName} (${input.modelSlug}, tier ${input.tier})`,
    `Route:   ${input.routingReason}`,
    `Paid inference used: ${input.paidInferenceUsed ? "yes" : "no"}`,
    `Estimated cost: ${formatMoney(input.estimatedCostUsd ?? 0)}`,
    `Actual cost:    ${actualCost(input.totalCostUsd, input.costBasis)}`,
    ...(input.shadowSpend && (input.shadowSpend.pricedNanoUsd || input.shadowSpend.reservedNanoUsd)
      ? [`Shadow cost:    ~$${(input.shadowSpend.pricedNanoUsd / 1e9).toFixed(9)} (separate)` +
        (input.shadowSpend.reservedNanoUsd
          ? `, unknown usage reserved $${(input.shadowSpend.reservedNanoUsd / 1e9).toFixed(9)}`
          : "")]
      : []),
    ...(input.shadowSpend?.exceededReserve
      ? ["Shadow warning: a charge exceeded the request reservation."]
      : []),
    ...(input.shadowSpend?.skipped
      ? [`Shadow hooks skipped: ${input.shadowSpend.skipped} (turn limit)`]
      : []),
    ...(input.shadowSpend?.minimumNanoUsd
      ? [`Shadow warning: turn_limit_usd is below one request ($${(input.shadowSpend.minimumNanoUsd / 1e9).toFixed(9)}).`]
      : []),
    ...(input.sessionCostUsd === undefined
      ? []
      : [`Session cost:   ${formatMoney(input.sessionCostUsd)}`]),
    `Tokens:  ${input.totalTokensInput} in, ${input.totalTokensOutput} out` +
      ((input.totalReasoningTokens ?? 0) > 0
        ? `, ${input.totalReasoningTokens} reasoning`
        : ""),
    `Cache:   ${input.totalCacheReadTokens ?? 0} read, ${
      input.totalCacheWriteTokens ?? 0
    } written`,
    `Calls:   ${input.totalCalls}`,
    `Tool steps: ${input.agent.toolStepsUsed}/${input.agent.maxToolSteps}` +
      stepPolicySegment(input.agent) +
      // A turn the budget stopped says so in the policy segment above; only a
      // turn that reached a limit it could not pass carries this marker.
      (input.agent.limitReached && input.agent.stepStopReason === undefined
        ? limitReachedText(input.agent)
        : ""),
  );
  const auto = input.agent.autoApprovals;
  if (auto !== undefined && auto.allowlist + auto.sessionGrant > 0) {
    lines.push(
      `Auto-approved: ${auto.allowlist + auto.sessionGrant} (allowlist ${auto.allowlist}, ` +
        `session grant ${auto.sessionGrant})`,
    );
  }
  const stopLine = formatStopLine(
    input.stopReason,
    input.totalTokensOutput,
    input.totalReasoningTokens ?? 0,
  );
  if (stopLine !== undefined) lines.push(stopLine);
  if ((input.skippedEventWrites ?? 0) > 0) {
    lines.push(
      `WARNING: ${input.skippedEventWrites} event write(s) failed — ` +
        `the session's audit log has gaps`,
    );
  }
  if (input.turnEndNotice !== undefined) {
    lines.push(`WARNING: ${input.turnEndNotice}`);
  }
  if (input.historyOmission !== undefined) {
    lines.push(formatHistoryOmissionSummary(input.historyOmission));
  }
  if (input.totalElapsedMs !== undefined) {
    lines.push(`Total elapsed: ${input.totalElapsedMs}ms`);
  }
  if (input.validation) {
    lines.push(`Validation: ${input.validation.ok ? "passed" : "failed"}`);
    for (const error of input.validation.errors) {
      lines.push(`- ${error}`);
    }
  }
  if (input.timings) {
    lines.push(formatTimingLine(input.timings));
  }
  if (input.contextBudget) {
    if (input.contextProfile) {
      lines.push(`Context profile: ${input.contextProfile}`);
    }
    lines.push(formatContextBudgetLine(input.contextBudget));
  }
  if (input.contextSources && input.contextSources.length > 0) {
    lines.push("Context sources:");
    for (const source of input.contextSources) {
      lines.push(`- ${source}`);
    }
  }
  return lines.join("\n");
}

export function formatTimingLine(timings: WorkbenchCallTimings): string {
  const parts = [
    `headers ${timings.responseHeadersMs}ms`,
  ];
  if (timings.timeToFirstTokenMs !== undefined) {
    parts.push(`TTFT ${timings.timeToFirstTokenMs}ms`);
  }
  if (timings.generationMs !== undefined) {
    parts.push(`generation ${timings.generationMs}ms`);
  }
  if (timings.timePerOutputTokenMs !== undefined) {
    parts.push(`TPOT ${timings.timePerOutputTokenMs}ms/token`);
  }
  parts.push(`total ${timings.totalMs}ms`);
  return `Timings: ${parts.join(", ")}`;
}

/**
 * The `Stop:` line for a turn that reported a `length` stop. It names the
 * output limit with the turn's total output tokens, plus its total reasoning
 * tokens when there are any. Any other reason renders nothing.
 */
function formatStopLine(
  stopReason: WorkbenchReceiptInput["stopReason"],
  outputTokens: number,
  reasoningTokens: number,
): string | undefined {
  if (stopReason !== "length") return undefined;
  const reasoning = reasoningTokens > 0
    ? `, ${reasoningTokens} reasoning`
    : "";
  return `Stop:    output limit reached (${outputTokens} out${reasoning})`;
}

export function formatContextBudgetLine(budget: PackedContextSummary): string {
  return "Context budget: " +
    `${budget.usedTokens}/${budget.totalTokens} tokens; ` +
    `system ${budget.byBucket.system.usedTokens}/${budget.byBucket.system.limitTokens}, ` +
    `active ${budget.byBucket.active_repo.usedTokens}/${budget.byBucket.active_repo.limitTokens}, ` +
    `memory ${budget.byBucket.derived_memory.usedTokens}/${budget.byBucket.derived_memory.limitTokens}, ` +
    `headroom ${budget.headroomTokens}`;
}

export function shouldPrintBudgetTally(
  mode: BudgetTallyMode,
  session: { paidCalls: number },
): boolean {
  if (mode === "off") return false;
  if (mode === "on") return true;
  return session.paidCalls > 0;
}

export function buildBudgetTallyLine(input: BudgetTallyInput): string {
  const percentUsed = input.session.sessionLimitUsd > 0
    ? (input.session.totalCostUsd / input.session.sessionLimitUsd) * 100
    : 0;
  return [
    "Budget tally:",
    `${
      formatMoney(input.turn.costUsd)
    } this turn (${input.turn.tokensInput} in, ${input.turn.tokensOutput} out)`,
    "·",
    `${formatMoney(input.session.totalCostUsd)} session ` +
    `(${percentUsed.toFixed(1)}% of ${
      formatMoney(input.session.sessionLimitUsd)
    })`,
  ].join(" ");
}

import type {
  AuditReport,
  FeedbackProfile,
  QualityGateReport,
  RefinementPlan,
  RevisionComparison,
  TaskBrief,
  VoiceProfile,
} from "./types.js";
import { auditDraft } from "./audit.js";
import { buildRefinementPlan, compareRevisions, evaluateQualityGate } from "./workflow.js";
import { round } from "./stats.js";

/**
 * A UTF-16 span-addressed patch proposed by a generator or user script.
 * Fails closed unless `draft.slice(start, end) === expectedPriorText`.
 */
export interface SpanPatch {
  start: number;
  end: number;
  expectedPriorText: string;
  replacementText: string;
  reason?: string;
}

export interface PatchApplicationResult {
  ok: boolean;
  patchedText: string;
  appliedCount: number;
  error?: string;
}

export interface RefinementStepContext {
  iteration: number;
  currentDraft: string;
  audit: AuditReport;
  qualityGate: QualityGateReport;
  plan: RefinementPlan;
  brief: TaskBrief;
}

/**
 * Strictly separated generator interface so stylometric auditing and
 * quality-gate verification remain independent of any model or script.
 * Live external adapters must be opted into explicitly outside the Studio
 * and labeled with their verification status.
 */
export interface DraftPatchGenerator {
  name: string;
  verificationStatus: "verified-mock" | "unverified-external";
  proposePatches(context: RefinementStepContext): Promise<SpanPatch[]> | SpanPatch[];
}

export type IterationDecision =
  | "accepted"
  | "reverted-invalid-patch"
  | "reverted-substance-loss"
  | "reverted-no-improvement"
  | "stopped-empty-patches";

export interface RefinementHistoryEntry {
  iteration: number;
  decision: IterationDecision;
  proposedPatchCount: number;
  appliedPatchCount: number;
  beforeAlignment: number | null;
  afterAlignment: number | null;
  beforeComparableDistance: number | null;
  afterComparableDistance: number | null;
  distanceDelta: number | null;
  beforeFactsPassed: number;
  afterFactsPassed: number;
  qualityGatePassed: boolean;
  note: string;
}

export interface BoundedRefinementOptions {
  maxIterations?: number;
  maxPatchesPerIteration?: number;
  minDistanceImprovement?: number;
  feedbackProfile?: FeedbackProfile | null;
}

export interface BoundedRefinementResult {
  generatorName: string;
  generatorVerificationStatus: "verified-mock" | "unverified-external";
  initialDraft: string;
  finalDraft: string;
  acceptedIterations: number;
  totalIterations: number;
  stoppedReason: string;
  initialAudit: AuditReport;
  finalAudit: AuditReport;
  initialQualityGate: QualityGateReport;
  finalQualityGate: QualityGateReport;
  history: RefinementHistoryEntry[];
}

const HARD_MAX_ITERATIONS = 6;
const HARD_MAX_PATCHES_PER_ITER = 12;

/**
 * Validates and applies UTF-16 span-addressed patches deterministically.
 * Fails closed on out-of-bounds indices, overlapping spans, or mismatched prior text.
 */
export function applySpanPatches(draft: string, patches: SpanPatch[]): PatchApplicationResult {
  if (!Array.isArray(patches) || patches.length === 0) {
    return { ok: true, patchedText: draft, appliedCount: 0 };
  }

  for (let i = 0; i < patches.length; i++) {
    const p = patches[i]!;
    if (
      !Number.isInteger(p.start) ||
      !Number.isInteger(p.end) ||
      p.start < 0 ||
      p.end < p.start ||
      p.end > draft.length
    ) {
      return {
        ok: false,
        patchedText: draft,
        appliedCount: 0,
        error: `Patch #${i + 1} has out-of-bounds span [${p.start}, ${p.end}) for draft length ${draft.length}.`,
      };
    }
    const actualSlice = draft.slice(p.start, p.end);
    if (actualSlice !== p.expectedPriorText) {
      return {
        ok: false,
        patchedText: draft,
        appliedCount: 0,
        error: `Patch #${i + 1} prior text mismatch at [${p.start}, ${p.end}): expected "${p.expectedPriorText.slice(0, 60)}", found "${actualSlice.slice(0, 60)}".`,
      };
    }
  }

  // Check for overlapping spans in ascending order
  const sortedAsc = [...patches].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sortedAsc.length; i++) {
    const prev = sortedAsc[i - 1]!;
    const curr = sortedAsc[i]!;
    if (curr.start < prev.end) {
      return {
        ok: false,
        patchedText: draft,
        appliedCount: 0,
        error: `Overlapping patch spans detected: [${prev.start}, ${prev.end}) overlaps [${curr.start}, ${curr.end}).`,
      };
    }
  }

  // Apply from highest offset to lowest so earlier UTF-16 offsets remain exact
  let result = draft;
  const sortedDesc = [...sortedAsc].reverse();
  for (const p of sortedDesc) {
    result = result.slice(0, p.start) + p.replacementText + result.slice(p.end);
  }

  return {
    ok: true,
    patchedText: result,
    appliedCount: patches.length,
  };
}

/**
 * Bounded `draft -> audit -> targeted patch -> verify -> accept/revert` runner.
 * Enforces hard iteration/patch caps, fails closed on invalid spans, and reverts
 * any candidate that regresses substantive facts/metrics or fails to improve alignment.
 */
export async function runBoundedRefinement(
  initialDraft: string,
  profile: VoiceProfile,
  brief: TaskBrief,
  generator: DraftPatchGenerator,
  options: BoundedRefinementOptions = {}
): Promise<BoundedRefinementResult> {
  const maxIterations = Math.max(1, Math.min(HARD_MAX_ITERATIONS, options.maxIterations ?? 3));
  const maxPatchesPerIteration = Math.max(
    1,
    Math.min(HARD_MAX_PATCHES_PER_ITER, options.maxPatchesPerIteration ?? 6)
  );
  const minDistanceImprovement = Math.max(0.01, options.minDistanceImprovement ?? 0.04);

  let currentDraft = initialDraft;
  const initialAudit = auditDraft(initialDraft, profile, {
    feedbackProfile: options.feedbackProfile,
  });
  const initialQualityGate = evaluateQualityGate(initialDraft, brief);
  let currentAudit = initialAudit;
  let currentQualityGate = initialQualityGate;

  const history: RefinementHistoryEntry[] = [];
  let acceptedIterations = 0;
  let stoppedReason = "max-iterations-reached";

  for (let iter = 1; iter <= maxIterations; iter++) {
    const plan = buildRefinementPlan(currentDraft, profile, brief);
    const beforeFactsPassed = currentQualityGate.preservedFactsCount;

    const proposed = await generator.proposePatches({
      iteration: iter,
      currentDraft,
      audit: currentAudit,
      qualityGate: currentQualityGate,
      plan,
      brief,
    });

    if (!proposed || proposed.length === 0) {
      history.push({
        iteration: iter,
        decision: "stopped-empty-patches",
        proposedPatchCount: 0,
        appliedPatchCount: 0,
        beforeAlignment: currentAudit.alignmentIndex,
        afterAlignment: currentAudit.alignmentIndex,
        beforeComparableDistance: currentAudit.rawCompositeDistance,
        afterComparableDistance: currentAudit.rawCompositeDistance,
        distanceDelta: 0,
        beforeFactsPassed,
        afterFactsPassed: beforeFactsPassed,
        qualityGatePassed: currentQualityGate.automatedStatus === "pass",
        note: "Generator proposed zero patches; stopping cleanly.",
      });
      stoppedReason = "no-patches-proposed";
      break;
    }

    if (proposed.length > maxPatchesPerIteration) {
      history.push({
        iteration: iter,
        decision: "reverted-invalid-patch",
        proposedPatchCount: proposed.length,
        appliedPatchCount: 0,
        beforeAlignment: currentAudit.alignmentIndex,
        afterAlignment: currentAudit.alignmentIndex,
        beforeComparableDistance: currentAudit.rawCompositeDistance,
        afterComparableDistance: currentAudit.rawCompositeDistance,
        distanceDelta: 0,
        beforeFactsPassed,
        afterFactsPassed: beforeFactsPassed,
        qualityGatePassed: currentQualityGate.automatedStatus === "pass",
        note: `Proposed ${proposed.length} patches exceeding cap (${maxPatchesPerIteration}); failed closed and retained prior draft.`,
      });
      stoppedReason = "patch-cap-exceeded";
      break;
    }

    const applied = applySpanPatches(currentDraft, proposed);
    if (!applied.ok) {
      history.push({
        iteration: iter,
        decision: "reverted-invalid-patch",
        proposedPatchCount: proposed.length,
        appliedPatchCount: 0,
        beforeAlignment: currentAudit.alignmentIndex,
        afterAlignment: currentAudit.alignmentIndex,
        beforeComparableDistance: currentAudit.rawCompositeDistance,
        afterComparableDistance: currentAudit.rawCompositeDistance,
        distanceDelta: 0,
        beforeFactsPassed,
        afterFactsPassed: beforeFactsPassed,
        qualityGatePassed: currentQualityGate.automatedStatus === "pass",
        note: `Failed closed: ${applied.error}`,
      });
      stoppedReason = "invalid-span-patch";
      break;
    }

    const comparison: RevisionComparison = compareRevisions(
      currentDraft,
      applied.patchedText,
      profile,
      brief
    );
    const afterQuality = comparison.afterQuality ?? evaluateQualityGate(applied.patchedText, brief);
    const afterFactsPassed = afterQuality.preservedFactsCount;

    if (comparison.recommendation === "reject-substance-loss") {
      history.push({
        iteration: iter,
        decision: "reverted-substance-loss",
        proposedPatchCount: proposed.length,
        appliedPatchCount: applied.appliedCount,
        beforeAlignment: comparison.beforeAudit.alignmentIndex,
        afterAlignment: comparison.afterAudit.alignmentIndex,
        beforeComparableDistance: comparison.comparableDistanceBefore,
        afterComparableDistance: comparison.comparableDistanceAfter,
        distanceDelta: comparison.comparableDistanceDelta,
        beforeFactsPassed,
        afterFactsPassed,
        qualityGatePassed: afterQuality.automatedStatus === "pass",
        note: comparison.rationale,
      });
      stoppedReason = "reverted-substance-loss";
      break;
    }

    const improvedEnough =
      comparison.comparableDistanceDelta !== null &&
      comparison.comparableDistanceDelta <= -minDistanceImprovement;
    const clichesReduced =
      comparison.afterAudit.clicheFlags.length < comparison.beforeAudit.clicheFlags.length;

    if (comparison.recommendation !== "accept" || (!improvedEnough && !clichesReduced)) {
      history.push({
        iteration: iter,
        decision: "reverted-no-improvement",
        proposedPatchCount: proposed.length,
        appliedPatchCount: applied.appliedCount,
        beforeAlignment: comparison.beforeAudit.alignmentIndex,
        afterAlignment: comparison.afterAudit.alignmentIndex,
        beforeComparableDistance: comparison.comparableDistanceBefore,
        afterComparableDistance: comparison.comparableDistanceAfter,
        distanceDelta: comparison.comparableDistanceDelta,
        beforeFactsPassed,
        afterFactsPassed,
        qualityGatePassed: afterQuality.automatedStatus === "pass",
        note: `Reverted: insufficient material improvement (Δ distance = ${comparison.comparableDistanceDelta !== null ? round(comparison.comparableDistanceDelta, 4) : "n/a"}).`,
      });
      stoppedReason = "no-material-improvement";
      break;
    }

    // Accept candidate and advance state
    currentDraft = applied.patchedText;
    currentAudit = comparison.afterAudit;
    currentQualityGate = afterQuality;
    acceptedIterations++;

    history.push({
      iteration: iter,
      decision: "accepted",
      proposedPatchCount: proposed.length,
      appliedPatchCount: applied.appliedCount,
      beforeAlignment: comparison.beforeAudit.alignmentIndex,
      afterAlignment: comparison.afterAudit.alignmentIndex,
      beforeComparableDistance: comparison.comparableDistanceBefore,
      afterComparableDistance: comparison.comparableDistanceAfter,
      distanceDelta: comparison.comparableDistanceDelta,
      beforeFactsPassed,
      afterFactsPassed,
      qualityGatePassed: afterQuality.automatedStatus === "pass",
      note: comparison.rationale,
    });

    const remainingHighDrift = currentAudit.sentences.filter(
      (s) => s.severity === "strong" || s.severity === "moderate"
    ).length;
    if (remainingHighDrift === 0 && currentAudit.clicheFlags.length === 0) {
      stoppedReason = "converged-zero-material-drift";
      break;
    }
  }

  return {
    generatorName: generator.name,
    generatorVerificationStatus: generator.verificationStatus,
    initialDraft,
    finalDraft: currentDraft,
    acceptedIterations,
    totalIterations: history.length,
    stoppedReason,
    initialAudit,
    finalAudit: currentAudit,
    initialQualityGate,
    finalQualityGate: currentQualityGate,
    history,
  };
}

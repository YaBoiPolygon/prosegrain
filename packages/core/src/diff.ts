import type {
  DiffBlock,
  EditDiffReport,
  FeedbackProfile,
  StyleShiftSummary,
} from "./types.js";
import { PROSEGRAIN_VERSION, SCHEMA_VERSION } from "./types.js";
import { segmentDocument } from "./segmenter.js";
import { scanEditorialCliches } from "./cliches.js";
import { computeCadenceStats, computePunctuationRatesPer1k, hashTextDjb2 } from "./profile.js";
import { clamp, median, round } from "./stats.js";

const MAX_DIFF_SENTENCES = 600;

function normalizeSentenceKey(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Deterministic LCS sentence alignment producing equal, replace, delete, and insert blocks.
 */
function alignSentences(before: readonly string[], after: readonly string[]): DiffBlock[] {
  const a = before.slice(0, MAX_DIFF_SENTENCES);
  const b = after.slice(0, MAX_DIFF_SENTENCES);
  const m = a.length;
  const n = b.length;

  const aKeys = a.map(normalizeSentenceKey);
  const bKeys = b.map(normalizeSentenceKey);

  // LCS DP table
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (aKeys[i] === bKeys[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  // Reconstruct raw operations
  type Op = { type: "equal" | "delete" | "insert"; before?: string; after?: string };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aKeys[i] === bKeys[j]) {
      ops.push({ type: "equal", before: a[i], after: b[j] });
      i++;
      j++;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      ops.push({ type: "delete", before: a[i] });
      i++;
    } else {
      ops.push({ type: "insert", after: b[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "delete", before: a[i++] });
  }
  while (j < n) {
    ops.push({ type: "insert", after: b[j++] });
  }

  // Group contiguous equal / changed regions; delete+insert together become "replace"
  const blocks: DiffBlock[] = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx]!.type === "equal") {
      const eqBefore: string[] = [];
      const eqAfter: string[] = [];
      while (idx < ops.length && ops[idx]!.type === "equal") {
        eqBefore.push(ops[idx]!.before!);
        eqAfter.push(ops[idx]!.after!);
        idx++;
      }
      blocks.push({ action: "equal", beforeSentences: eqBefore, afterSentences: eqAfter });
    } else {
      const del: string[] = [];
      const ins: string[] = [];
      while (idx < ops.length && ops[idx]!.type !== "equal") {
        if (ops[idx]!.type === "delete") del.push(ops[idx]!.before!);
        else ins.push(ops[idx]!.after!);
        idx++;
      }
      const action: DiffBlock["action"] =
        del.length > 0 && ins.length > 0 ? "replace" : del.length > 0 ? "delete" : "insert";
      blocks.push({ action, beforeSentences: del, afterSentences: ins });
    }
  }

  return blocks;
}

export function diffEdits(beforeText: string, afterText: string): EditDiffReport {
  const segA = segmentDocument(beforeText, "before", 0);
  const segB = segmentDocument(afterText, "after", 0);

  const sentsA = segA.sentences.map((s) => s.text);
  const sentsB = segB.sentences.map((s) => s.text);
  const blocks = alignSentences(sentsA, sentsB);

  let unchangedSentences = 0;
  let changedBlocks = 0;
  for (const b of blocks) {
    if (b.action === "equal") unchangedSentences += b.beforeSentences.length;
    else changedBlocks++;
  }

  const totalSents = Math.max(sentsA.length + sentsB.length, 1);
  const sentenceSimilarityPct = round((200 * unchangedSentences) / totalSents, 1);

  const cadA = computeCadenceStats(segA.sentences.map((s) => s.wordCount));
  const cadB = computeCadenceStats(segB.sentences.map((s) => s.wordCount));
  const punctA = computePunctuationRatesPer1k(segA.sentences, segA.words.length);
  const punctB = computePunctuationRatesPer1k(segB.sentences, segB.words.length);

  const connA =
    segA.words.length > 0
      ? (segA.sentences.reduce((a, s) => a + s.connectors.length, 0) * 1000) / segA.words.length
      : 0;
  const connB =
    segB.words.length > 0
      ? (segB.sentences.reduce((a, s) => a + s.connectors.length, 0) * 1000) / segB.words.length
      : 0;

  const clichesA = scanEditorialCliches(beforeText, segA.sentences).length;
  const clichesB = scanEditorialCliches(afterText, segB.sentences).length;

  const styleShifts: StyleShiftSummary = {
    wordCountDelta: segB.words.length - segA.words.length,
    sentenceCountDelta: segB.sentences.length - segA.sentences.length,
    meanSentenceLenDelta: round(cadB.mean - cadA.mean, 3),
    burstinessDelta: round(cadB.burstiness - cadA.burstiness, 4),
    commaPer1kDelta: round(punctB.commas - punctA.commas, 3),
    semicolonPer1kDelta: round(punctB.semicolons - punctA.semicolons, 3),
    emDashPer1kDelta: round(punctB.emDashes - punctA.emDashes, 3),
    connectorPer1kDelta: round(connB - connA, 3),
    clicheCountDelta: clichesB - clichesA,
  };

  // Content-free signature for deduplicating feedback updates without storing any text or paths
  const pairSignature = hashTextDjb2(
    `${segA.words.length}:${segB.words.length}:${cadA.mean}:${cadB.mean}:${punctA.commas}:${punctB.commas}:${clichesA}:${clichesB}:${unchangedSentences}:${changedBlocks}`
  );

  return {
    schemaVersion: SCHEMA_VERSION,
    sentenceSimilarityPct,
    unchangedSentences,
    changedBlocks,
    blocks,
    styleShifts,
    pairSignature,
  };
}

export function createEmptyFeedbackProfile(minSamplesToApply = 3, shrinkageK = 5): FeedbackProfile {
  return {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: PROSEGRAIN_VERSION,
    updatedAt: new Date().toISOString(),
    sourceSafe: true,
    sampleCount: 0,
    minSamplesToApply,
    shrinkageK,
    seenSignatures: [],
    observations: {
      meanSentenceLenDelta: [],
      commaPer1kDelta: [],
      semicolonPer1kDelta: [],
      emDashPer1kDelta: [],
      connectorPer1kDelta: [],
    },
    shrunkAdjustments: {
      meanSentenceLenDelta: 0,
      commaPer1kDelta: 0,
      semicolonPer1kDelta: 0,
      emDashPer1kDelta: 0,
      connectorPer1kDelta: 0,
    },
    provenanceNote:
      "Aggregate-only edit feedback profile (contains zero text, zero filenames, and zero paths). Baseline corpus profile is never modified.",
  };
}

/**
 * Records a user-confirmed stylistic edit pair into a separate, source-safe FeedbackProfile.
 * Skips exact duplicates, ignores fact-only edits if confirmStyleOnly is false, and applies
 * bounded shrunk median estimates scaled by n / (n + k) once sampleCount >= minSamplesToApply.
 */
export function updateFeedbackProfile(
  existing: FeedbackProfile | null,
  diff: EditDiffReport,
  options: { confirmStyleOnly?: boolean } = {}
): { profile: FeedbackProfile; recorded: boolean; reason: string } {
  const base = existing ? structuredClone(existing) : createEmptyFeedbackProfile();

  if (options.confirmStyleOnly === false) {
    return {
      profile: base,
      recorded: false,
      reason: "Skipped: edit was not confirmed as a stylistic preference (fact corrections are never logged as style labels).",
    };
  }

  if (diff.changedBlocks === 0) {
    return {
      profile: base,
      recorded: false,
      reason: "Skipped: before and after drafts have no sentence changes.",
    };
  }

  if (base.seenSignatures.includes(diff.pairSignature)) {
    return {
      profile: base,
      recorded: false,
      reason: "Skipped duplicate edit pair signature.",
    };
  }

  // Clamp individual directional deltas to guard against extreme single-edit leverage
  base.observations.meanSentenceLenDelta.push(clamp(diff.styleShifts.meanSentenceLenDelta, -12, 12));
  base.observations.commaPer1kDelta.push(clamp(diff.styleShifts.commaPer1kDelta, -35, 35));
  base.observations.semicolonPer1kDelta.push(clamp(diff.styleShifts.semicolonPer1kDelta, -12, 12));
  base.observations.emDashPer1kDelta.push(clamp(diff.styleShifts.emDashPer1kDelta, -15, 15));
  base.observations.connectorPer1kDelta.push(clamp(diff.styleShifts.connectorPer1kDelta, -20, 20));
  base.seenSignatures.push(diff.pairSignature);
  base.sampleCount = base.seenSignatures.length;
  base.updatedAt = new Date().toISOString();

  const n = base.sampleCount;
  const k = base.shrinkageK;
  const shrink = n >= base.minSamplesToApply ? n / (n + k) : 0;

  base.shrunkAdjustments = {
    meanSentenceLenDelta: round(median(base.observations.meanSentenceLenDelta) * shrink, 3) || 0,
    commaPer1kDelta: round(median(base.observations.commaPer1kDelta) * shrink, 3) || 0,
    semicolonPer1kDelta: round(median(base.observations.semicolonPer1kDelta) * shrink, 3) || 0,
    emDashPer1kDelta: round(median(base.observations.emDashPer1kDelta) * shrink, 3) || 0,
    connectorPer1kDelta: round(median(base.observations.connectorPer1kDelta) * shrink, 3) || 0,
  };

  return {
    profile: base,
    recorded: true,
    reason:
      n >= base.minSamplesToApply
        ? `Recorded style feedback (#${n}); shrunk adjustments active with weight n/(n+k) = ${round(shrink, 2)}.`
        : `Recorded style feedback (#${n}/${base.minSamplesToApply}); adjustments activate once ${base.minSamplesToApply} confirmed pairs accumulate.`,
  };
}

import type {
  MatchOptions,
  ParagraphMatch,
  ParagraphVector,
  VoiceProfile,
} from "./types.js";
import { segmentDocument } from "./segmenter.js";
import { hashTextDjb2 } from "./profile.js";
import { mean, round } from "./stats.js";

interface DimensionSpec {
  key: keyof ParagraphVector;
  label: string;
  scale: number;
  weight: number;
  unit: string;
}

const DIMENSIONS: readonly DimensionSpec[] = [
  { key: "sentenceCount", label: "sentence count", scale: 2.5, weight: 1.0, unit: "sentences" },
  { key: "meanSentLen", label: "mean sentence length", scale: 6.0, weight: 1.5, unit: "words" },
  { key: "sentLenStd", label: "sentence-length spread", scale: 5.0, weight: 1.1, unit: "words SD" },
  { key: "shortFrac", label: "short-sentence share", scale: 0.25, weight: 0.9, unit: "" },
  { key: "longFrac", label: "long-sentence share", scale: 0.25, weight: 0.9, unit: "" },
  { key: "commaPer1k", label: "comma cadence", scale: 20.0, weight: 0.9, unit: "/1k" },
  { key: "complexPunctPer1k", label: "complex punctuation", scale: 12.0, weight: 1.1, unit: "/1k" },
  { key: "connectorPer1k", label: "connector density", scale: 10.0, weight: 1.0, unit: "/1k" },
  { key: "functionWordRatio", label: "function-word ratio", scale: 0.08, weight: 0.8, unit: "" },
] as const;

function buildQueryVector(queryText: string): { vector: ParagraphVector; hash: string } | null {
  const seg = segmentDocument(queryText, "query", 0);
  if (seg.paragraphs.length === 0) return null;
  if (seg.paragraphs.length === 1) {
    return { vector: seg.paragraphs[0]!.vector, hash: hashTextDjb2(queryText) };
  }
  // If multi-paragraph query is passed, average paragraph vectors structurally
  const ps = seg.paragraphs.map((p) => p.vector);
  return {
    vector: {
      sentenceCount: mean(ps.map((v) => v.sentenceCount)),
      wordCount: mean(ps.map((v) => v.wordCount)),
      meanSentLen: mean(ps.map((v) => v.meanSentLen)),
      sentLenStd: mean(ps.map((v) => v.sentLenStd)),
      shortFrac: mean(ps.map((v) => v.shortFrac)),
      longFrac: mean(ps.map((v) => v.longFrac)),
      commaPer1k: mean(ps.map((v) => v.commaPer1k)),
      complexPunctPer1k: mean(ps.map((v) => v.complexPunctPer1k)),
      connectorPer1k: mean(ps.map((v) => v.connectorPer1k)),
      functionWordRatio: mean(ps.map((v) => v.functionWordRatio)),
    },
    hash: hashTextDjb2(queryText),
  };
}

/**
 * Retrieves reference paragraphs ranked purely by scaled structural/stylometric distance
 * (sentence count, length quantiles/spread, punctuation cadence, connector & function-word rates).
 * Topic/content word overlap is intentionally excluded so structurally similar paragraphs on
 * different subjects outrank same-topic paragraphs with mismatched cadence.
 */
export function matchParagraphs(
  queryText: string,
  profile: VoiceProfile,
  options: MatchOptions = {}
): ParagraphMatch[] {
  const topK = options.topK ?? 5;
  const excludeIdentical = options.excludeIdentical ?? true;
  const query = buildQueryVector(queryText);
  if (!query || profile.paragraphVectors.length === 0) return [];

  const matches: ParagraphMatch[] = [];

  for (let i = 0; i < profile.paragraphVectors.length; i++) {
    const candidate = profile.paragraphVectors[i]!;
    if (excludeIdentical && candidate.textHash === query.hash) continue;

    let weightedSq = 0;
    let totalWeight = 0;
    const missingDimensions: string[] = [];
    const dimCloseness: Array<{ label: string; diff: number; text: string }> = [];

    for (let d = 0; d < DIMENSIONS.length; d++) {
      const spec = DIMENSIONS[d]!;
      const qv = query.vector[spec.key];
      const cv = candidate.vector[spec.key];
      if (!Number.isFinite(qv) || !Number.isFinite(cv)) {
        missingDimensions.push(spec.label);
        continue;
      }
      const normDiff = Math.abs(qv - cv) / spec.scale;
      weightedSq += spec.weight * normDiff * normDiff;
      totalWeight += spec.weight;

      dimCloseness.push({
        label: spec.label,
        diff: normDiff,
        text: `${spec.label}: ${round(cv, 1)}${spec.unit ? ` ${spec.unit}` : ""} vs query ${round(qv, 1)}${spec.unit ? ` ${spec.unit}` : ""}`,
      });
    }

    const distance = totalWeight > 0 ? Math.sqrt(weightedSq / totalWeight) : Number.POSITIVE_INFINITY;
    const similarityScore = round(1 / (1 + distance), 4);

    dimCloseness.sort((a, b) => a.diff - b.diff || a.label.localeCompare(b.label));
    const reason1 = dimCloseness[0]
      ? `Close ${dimCloseness[0].text}`
      : "Comparable overall paragraph structure";
    const reason2 = dimCloseness[1]
      ? `Matched ${dimCloseness[1].text}`
      : `Role: ${candidate.role} (${candidate.vector.sentenceCount} sentences)`;

    const matchItem: ParagraphMatch = {
      id: candidate.id,
      docId: candidate.docId,
      docTitle: candidate.docTitle,
      paragraphIndex: candidate.paragraphIndex,
      role: candidate.role,
      distance: round(distance, 4),
      similarityScore,
      reasons: [reason1, reason2],
      missingDimensions,
      vector: candidate.vector,
    };

    if (candidate.text !== undefined) {
      matchItem.text = candidate.text;
    } else {
      matchItem.snippetUnavailableReason =
        "Source-safe profile omits raw reference text; re-run with local corpus or includeText: true to preview excerpts.";
    }
    matches.push(matchItem);
  }

  // Deterministic tie-breaking by distance, then docIndex, then paragraphIndex, then id
  matches.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.docId.localeCompare(b.docId) ||
      a.paragraphIndex - b.paragraphIndex ||
      a.id.localeCompare(b.id)
  );

  return matches.slice(0, topK);
}

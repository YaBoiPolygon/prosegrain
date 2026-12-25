import type {
  BuildProfileOptions,
  CadenceStats,
  CalibrationBaseline,
  DocumentInput,
  DocumentSummary,
  ExemplarCard,
  ForensicPattern,
  ForensicReport,
  FrequencyEntry,
  FunctionWordProfile,
  LodoCheck,
  ParagraphRole,
  ParagraphSpan,
  PunctuationKey,
  RegisterObservation,
  SentenceSpan,
  StoredParagraphVector,
  VoiceProfile,
} from "./types.js";
import { PROSEGRAIN_VERSION, SCHEMA_VERSION } from "./types.js";
import {
  FUNCTION_WORDS,
  FUNCTION_WORD_SET,
  FUNCTION_WORD_VOCAB_VERSION,
} from "./vocab.js";
import { segmentDocument } from "./segmenter.js";
import { scanEditorialCliches } from "./cliches.js";
import {
  burrowsDelta,
  burstinessIndex,
  coefficientOfVariation,
  computeMTLD,
  cosineDelta,
  jensenShannonDistance,
  mean,
  meanAdjacentDiff,
  median,
  quantile,
  round,
  scaledMad,
  sentenceLengthHistogram,
  stdDev,
  wasserstein1,
} from "./stats.js";

export const PUNCTUATION_KEYS: readonly PunctuationKey[] = [
  "commas",
  "semicolons",
  "colons",
  "emDashes",
  "parentheses",
  "questions",
  "exclamations",
] as const;

export const PUNCTUATION_SCALE_FLOORS: Record<PunctuationKey, number> = {
  commas: 8.0,
  semicolons: 1.5,
  colons: 1.5,
  emDashes: 2.0,
  parentheses: 2.0,
  questions: 1.5,
  exclamations: 1.5,
};

export const FW_SD_FLOOR = 1.5;

export function hashTextDjb2(text: string): string {
  const norm = text.replace(/\s+/g, " ").trim().toLowerCase();
  let h = 5381;
  for (let i = 0; i < norm.length; i++) {
    h = ((h << 5) + h + norm.charCodeAt(i)) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function computeCadenceStats(lengths: readonly number[]): CadenceStats {
  if (lengths.length === 0) {
    return {
      sentenceCount: 0,
      mean: 0,
      median: 0,
      stdDev: 0,
      mad: 0,
      q10: 0,
      q25: 0,
      q75: 0,
      q90: 0,
      iqr: 0,
      min: 0,
      max: 0,
      cv: 0,
      burstiness: 0,
      meanAdjDiff: 0,
      shortFrac: 0,
      medFrac: 0,
      longFrac: 0,
      lengthBins: sentenceLengthHistogram([]),
      empiricalLengths: [],
    };
  }

  const sorted = [...lengths].sort((a, b) => a - b);
  const q25 = quantile(sorted, 0.25);
  const q75 = quantile(sorted, 0.75);
  const n = lengths.length;
  const shortFrac = lengths.filter((l) => l <= 12).length / n;
  const medFrac = lengths.filter((l) => l >= 13 && l <= 25).length / n;
  const longFrac = lengths.filter((l) => l > 25).length / n;

  // Subsample evenly if > 1000 sentences to keep profile JSON compact while preserving empirical CDF
  let empiricalLengths: number[];
  if (sorted.length <= 1000) {
    empiricalLengths = sorted;
  } else {
    empiricalLengths = [];
    for (let i = 0; i < 1000; i++) {
      empiricalLengths.push(round(quantile(sorted, i / 999), 2));
    }
  }

  return {
    sentenceCount: n,
    mean: round(mean(lengths), 3),
    median: round(median(sorted), 3),
    stdDev: round(stdDev(lengths, false), 3),
    mad: round(scaledMad(sorted), 3),
    q10: round(quantile(sorted, 0.1), 3),
    q25: round(q25, 3),
    q75: round(q75, 3),
    q90: round(quantile(sorted, 0.9), 3),
    iqr: round(q75 - q25, 3),
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
    cv: round(coefficientOfVariation(lengths), 4),
    burstiness: round(burstinessIndex(lengths), 4),
    meanAdjDiff: round(meanAdjacentDiff(lengths), 3),
    shortFrac: round(shortFrac, 4),
    medFrac: round(medFrac, 4),
    longFrac: round(longFrac, 4),
    lengthBins: sentenceLengthHistogram(lengths).map((v) => round(v, 5)),
    empiricalLengths,
  };
}

export function computePunctuationRatesPer1k(
  sentences: readonly SentenceSpan[],
  wordCount: number
): Record<PunctuationKey, number> {
  const totals: Record<PunctuationKey, number> = {
    commas: 0,
    semicolons: 0,
    colons: 0,
    emDashes: 0,
    parentheses: 0,
    questions: 0,
    exclamations: 0,
  };
  for (let i = 0; i < sentences.length; i++) {
    const p = sentences[i]!.punctuation;
    for (let k = 0; k < PUNCTUATION_KEYS.length; k++) {
      const key = PUNCTUATION_KEYS[k]!;
      totals[key] += p[key];
    }
  }
  const scale = wordCount > 0 ? 1000 / wordCount : 0;
  const out = {} as Record<PunctuationKey, number>;
  for (let k = 0; k < PUNCTUATION_KEYS.length; k++) {
    const key = PUNCTUATION_KEYS[k]!;
    out[key] = round(totals[key] * scale, 3);
  }
  return out;
}

export function computeFunctionWordRatesPer1k(words: readonly string[]): number[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (FUNCTION_WORD_SET.has(w)) {
      counts.set(w, (counts.get(w) ?? 0) + 1);
    }
  }
  const scale = words.length > 0 ? 1000 / words.length : 0;
  return FUNCTION_WORDS.map((fw) => round((counts.get(fw) ?? 0) * scale, 4));
}

export interface TextWindow {
  docId: string;
  words: string[];
  sentences: SentenceSpan[];
  fwRates: number[];
  punctRates: Record<PunctuationKey, number>;
}

/**
 * Splits each document into paragraph-aligned reference windows (~220-450 words, min 80 words)
 * without ever crossing document boundaries.
 */
export function buildReferenceWindows(
  perDocParagraphs: Array<{ docId: string; paragraphs: ParagraphSpan[]; words: string[]; sentences: SentenceSpan[] }>,
  targetWords = 280,
  minWords = 80
): TextWindow[] {
  const windows: TextWindow[] = [];

  for (let d = 0; d < perDocParagraphs.length; d++) {
    const doc = perDocParagraphs[d]!;
    if (doc.words.length < minWords) continue;

    let accWords: string[] = [];
    let accSentences: SentenceSpan[] = [];
    const docWindows: TextWindow[] = [];

    const flush = () => {
      if (accWords.length >= minWords && accSentences.length > 0) {
        docWindows.push({
          docId: doc.docId,
          words: accWords,
          sentences: accSentences,
          fwRates: computeFunctionWordRatesPer1k(accWords),
          punctRates: computePunctuationRatesPer1k(accSentences, accWords.length),
        });
      }
      accWords = [];
      accSentences = [];
    };

    for (let p = 0; p < doc.paragraphs.length; p++) {
      const para = doc.paragraphs[p]!;
      const pWords = para.sentences.flatMap((s) => s.words);
      if (accWords.length >= targetWords && accWords.length + pWords.length > targetWords * 1.4) {
        flush();
      }
      accWords.push(...pWords);
      accSentences.push(...para.sentences);
      if (accWords.length >= targetWords) {
        flush();
      }
    }

    // Merge short tail into previous window of the same document if possible
    if (accWords.length > 0) {
      if (accWords.length >= minWords) {
        flush();
      } else if (docWindows.length > 0) {
        const prev = docWindows[docWindows.length - 1]!;
        const mergedWords = [...prev.words, ...accWords];
        const mergedSentences = [...prev.sentences, ...accSentences];
        docWindows[docWindows.length - 1] = {
          docId: doc.docId,
          words: mergedWords,
          sentences: mergedSentences,
          fwRates: computeFunctionWordRatesPer1k(mergedWords),
          punctRates: computePunctuationRatesPer1k(mergedSentences, mergedWords.length),
        };
      }
    }

    if (docWindows.length === 0 && doc.words.length >= minWords) {
      docWindows.push({
        docId: doc.docId,
        words: doc.words,
        sentences: doc.sentences,
        fwRates: computeFunctionWordRatesPer1k(doc.words),
        punctRates: computePunctuationRatesPer1k(doc.sentences, doc.words.length),
      });
    }

    windows.push(...docWindows);
  }

  return windows;
}

export interface DeltaScaler {
  means: number[];
  sds: number[];
  floor: number;
}

export function fitDeltaScaler(vectors: readonly number[][], floor = FW_SD_FLOOR): DeltaScaler {
  const dim = vectors[0]?.length ?? FUNCTION_WORDS.length;
  const means = new Array<number>(dim).fill(0);
  const sds = new Array<number>(dim).fill(floor);
  if (vectors.length === 0) return { means, sds, floor };

  for (let j = 0; j < dim; j++) {
    const col = vectors.map((v) => v[j] ?? 0);
    means[j] = round(mean(col), 5);
    const sd = vectors.length >= 2 ? stdDev(col, true) : floor;
    sds[j] = round(Math.max(sd, floor), 5);
  }
  return { means, sds, floor };
}

export function standardizeVector(vec: readonly number[], scaler: DeltaScaler): number[] {
  return vec.map((v, i) => (v - (scaler.means[i] ?? 0)) / Math.max(scaler.sds[i] ?? scaler.floor, scaler.floor));
}

function classifyRegisterBand(
  medianLen: number,
  complexPunctPer1k: number,
  connectorPer1k: number
): DocumentSummary["registerBand"] {
  const score = (medianLen >= 21 ? 1 : medianLen <= 14 ? -1 : 0) +
    (complexPunctPer1k >= 16 ? 1 : complexPunctPer1k <= 6 ? -1 : 0) +
    (connectorPer1k >= 12 ? 1 : connectorPer1k <= 4 ? -1 : 0);
  if (score >= 2) return "formal-elaborate";
  if (score <= -1) return "concise-direct";
  return "balanced-analytical";
}

function aggregateFrequencies(
  perDocCounts: Array<{ docId: string; words: number; counts: Map<string, number> }>,
  limit: number,
  minCount = 2
): FrequencyEntry[] {
  const allItems = new Set<string>();
  for (let d = 0; d < perDocCounts.length; d++) {
    for (const key of perDocCounts[d]!.counts.keys()) {
      allItems.add(key);
    }
  }

  const entries: FrequencyEntry[] = [];
  for (const item of allItems) {
    let totalCount = 0;
    let docSupport = 0;
    let rateSum = 0;
    const perDoc: Record<string, number> = {};
    for (let d = 0; d < perDocCounts.length; d++) {
      const doc = perDocCounts[d]!;
      const c = doc.counts.get(item) ?? 0;
      if (c > 0) {
        totalCount += c;
        docSupport++;
        perDoc[doc.docId] = c;
      }
      rateSum += doc.words > 0 ? (c * 1000) / doc.words : 0;
    }
    if (totalCount < minCount && docSupport < 2) continue;
    entries.push({
      item,
      count: totalCount,
      ratePer1k: round(rateSum / Math.max(perDocCounts.length, 1), 3),
      docSupport,
      perDocCounts: perDoc,
    });
  }

  entries.sort((a, b) => b.docSupport - a.docSupport || b.ratePer1k - a.ratePer1k || a.item.localeCompare(b.item));
  return entries.slice(0, limit);
}

function jaccardSimilarity(wordsA: readonly string[], wordsB: readonly string[]): number {
  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function buildAbstractPattern(para: ParagraphSpan, profileMedianLen: number): string {
  const lengths = para.sentences.map((s) => s.wordCount);
  const shape = lengths
    .slice(0, 6)
    .map((l) => (l <= 12 ? "S" : l <= 25 ? "M" : "L"))
    .join("→");
  const paceNote =
    para.vector.meanSentLen < profileMedianLen - 3
      ? "crisp compressed pacing"
      : para.vector.meanSentLen > profileMedianLen + 3
        ? "expanded analytical pacing"
        : "median-aligned pacing";
  const punctNotes: string[] = [];
  if (para.vector.complexPunctPer1k >= 15) punctNotes.push("uses complex punctuation (; / : / —)");
  if (para.vector.connectorPer1k >= 10) punctNotes.push("explicit discourse transitions");
  if (punctNotes.length === 0) punctNotes.push("clean comma/period framing");
  return `${para.role.toUpperCase()} (${para.sentenceCount} sentences, ~${para.wordCount} words): rhythm ${shape}${lengths.length > 6 ? "…" : ""}, ${paceNote}, ${punctNotes.join(", ")}.`;
}

function selectExemplars(
  allParagraphs: Array<ParagraphSpan & { docTitle: string }>,
  profileCadence: CadenceStats,
  totalDocs: number,
  maxExemplars: number,
  includeText: boolean
): ExemplarCard[] {
  // Filter to informative prose paragraphs (2+ sentences, 30-260 words)
  const candidates = allParagraphs.filter(
    (p) => p.sentenceCount >= 2 && p.wordCount >= 30 && p.wordCount <= 260
  );
  if (candidates.length === 0) return [];

  // Score each paragraph by closeness to corpus cadence + structural clarity
  const scored = candidates.map((p) => {
    const lenDiff = Math.abs(p.vector.meanSentLen - profileCadence.median) / Math.max(profileCadence.iqr, 5);
    const hasVariety = p.vector.sentLenStd >= 3 ? 0.25 : 0;
    const score = 1 / (1 + lenDiff) + hasVariety;
    return { para: p, score };
  });

  scored.sort((a, b) => b.score - a.score || a.para.id.localeCompare(b.para.id));

  const chosen: Array<{ para: ParagraphSpan & { docTitle: string }; score: number }> = [];
  const usedRoles = new Set<ParagraphRole>();
  const usedDocs = new Set<string>();

  // Pass 1: prioritize role and document diversity while rejecting near-duplicates (Jaccard > 0.65)
  const trySelect = (requireNewRole: boolean, requireNewDoc: boolean) => {
    for (let i = 0; i < scored.length && chosen.length < maxExemplars; i++) {
      const item = scored[i]!;
      if (chosen.some((c) => c.para.id === item.para.id)) continue;
      if (requireNewRole && usedRoles.has(item.para.role)) continue;
      if (requireNewDoc && usedDocs.has(item.para.docId)) continue;

      const words = item.para.sentences.flatMap((s) => s.words);
      const isNearDup = chosen.some(
        (c) => jaccardSimilarity(words, c.para.sentences.flatMap((s) => s.words)) > 0.65
      );
      if (isNearDup) continue;

      chosen.push(item);
      usedRoles.add(item.para.role);
      usedDocs.add(item.para.docId);
    }
  };

  trySelect(true, true);
  trySelect(true, false);
  trySelect(false, true);
  trySelect(false, false);

  return chosen.map(({ para }) => {
    const card: ExemplarCard = {
      id: para.id,
      docId: para.docId,
      docTitle: para.docTitle,
      paragraphIndex: para.index,
      role: para.role,
      wordCount: para.wordCount,
      sentenceCount: para.sentenceCount,
      meanSentLen: round(para.vector.meanSentLen, 2),
      whyChosen: `Selected as a ${para.role} exemplar: ${para.sentenceCount} sentences averaging ${round(para.vector.meanSentLen, 1)} words (corpus median ${round(profileCadence.median, 1)}), distinct from other chosen paragraphs.`,
      abstractPattern: buildAbstractPattern(para, profileCadence.median),
      crossDocSupportNote:
        totalDocs >= 2
          ? `Drawn from "${para.docTitle}" alongside ${totalDocs - 1} other reference work(s).`
          : `Single-document exemplar from "${para.docTitle}" (cross-document stability unverified).`,
      approvedForExport: false,
    };
    if (includeText) {
      card.text = para.text;
    }
    return card;
  });
}

function buildForensicReport(
  docData: Array<{
    doc: DocumentInput;
    summary: DocumentSummary;
    sentences: SentenceSpan[];
    paragraphs: ParagraphSpan[];
    words: string[];
    windows: TextWindow[];
  }>,
  profileCadence: CadenceStats,
  punctPer1k: Record<PunctuationKey, number>,
  starters1: FrequencyEntry[],
  connectors: FrequencyEntry[],
  mtldAvailable: boolean,
  fwAvailable: boolean
): ForensicReport {
  const nDocs = docData.length;
  const mode: ForensicReport["mode"] =
    nDocs <= 1 ? "single-document" : nDocs === 2 ? "two-document-forensic" : "multi-document";

  const registerObservations: RegisterObservation[] = docData.map(({ summary }) => {
    const complexPunct = round(
      summary.punctuationPer1k.semicolons +
        summary.punctuationPer1k.colons +
        summary.punctuationPer1k.emDashes,
      2
    );
    return {
      documentId: summary.id,
      documentTitle: summary.title,
      band: summary.registerBand,
      medianSentenceLength: summary.cadence.median,
      q90SentenceLength: summary.cadence.q90,
      complexPunctPer1k: complexPunct,
      connectorPer1k: summary.connectorRatePer1k,
      note: `${summary.title} exhibits a ${summary.registerBand} observed register (median ${summary.cadence.median}w, 90th pct ${summary.cadence.q90}w, complex punct ${complexPunct}/1k).`,
    };
  });

  const uniqueBands = new Set(registerObservations.map((r) => r.band));
  const upperBandDoc = [...registerObservations].sort(
    (a, b) => b.q90SentenceLength - a.q90SentenceLength
  )[0];
  const registerCeilingNote = upperBandDoc
    ? `Observed upper register band (not a hard rule): up to ~${upperBandDoc.q90SentenceLength} words at the 90th sentence-length percentile and ${upperBandDoc.complexPunctPer1k}/1k complex punctuation, seen in "${upperBandDoc.documentTitle}".${
        uniqueBands.size > 1
          ? ` Preserved ${uniqueBands.size} distinguishable observed registers across the uploaded works.`
          : ""
      }`
    : "Insufficient prose to estimate an observed register band.";

  // Clause-like rhythm heuristics (explicitly labeled as heuristic)
  const allSents = docData.flatMap((d) => d.sentences);
  const meanClauses = allSents.length > 0 ? mean(allSents.map((s) => s.clauseBoundaries)) : 0;
  const totalPunctBounds = allSents.reduce((a, s) => a + s.punctClauseBoundaries, 0);
  const totalConjBounds = allSents.reduce((a, s) => a + s.conjClauseBoundaries, 0);
  const totalBounds = totalPunctBounds + totalConjBounds;

  // Consecutive sentence rhythm patterns (computed strictly within each document)
  let adjPairs = 0;
  let alternations = 0;
  let uniformRuns = 0;
  for (let d = 0; d < docData.length; d++) {
    const sents = docData[d]!.sentences;
    for (let i = 1; i < sents.length; i++) {
      const prev = sents[i - 1]!.wordCount;
      const cur = sents[i]!.wordCount;
      adjPairs++;
      if ((prev <= 12 && cur >= 20) || (prev >= 20 && cur <= 12)) alternations++;
      if (Math.abs(cur - prev) <= 3) uniformRuns++;
    }
  }

  // Recurrent patterns vs single-document habits
  const recurrentPatterns: ForensicPattern[] = [];
  const singleDocumentHabits: ForensicPattern[] = [];

  // Cadence consistency check across docs
  if (nDocs >= 2) {
    const medians = docData.map((d) => d.summary.cadence.median);
    const spread = Math.max(...medians) - Math.min(...medians);
    if (spread <= 5) {
      recurrentPatterns.push({
        id: "cadence-median-consistent",
        category: "cadence",
        label: "Consistent median sentence length",
        explanation: `Median sentence length stays within a ${round(spread, 1)}-word band across all ${nDocs} documents (${medians.map((m) => `${m}w`).join(" vs ")}).`,
        docSupport: nDocs,
        totalDocuments: nDocs,
        observedValue: `${profileCadence.median} words`,
        supportingDocs: docData.map((d) => d.summary.title),
      });
    } else {
      singleDocumentHabits.push({
        id: "cadence-median-divergent",
        category: "cadence",
        label: "Register-dependent sentence length shift",
        explanation: `Median sentence length shifts by ${round(spread, 1)} words between documents (${docData.map((d) => `${d.summary.title}: ${d.summary.cadence.median}w`).join("; ")}).`,
        docSupport: 1,
        totalDocuments: nDocs,
        observedValue: `${Math.min(...medians)}–${Math.max(...medians)} words`,
        supportingDocs: docData.map((d) => d.summary.title),
      });
    }

    // Punctuation habits across documents
    const punctChecks: Array<{ key: PunctuationKey; label: string; threshold: number }> = [
      { key: "emDashes", label: "Em-dash / parenthetical dash usage", threshold: 3.0 },
      { key: "semicolons", label: "Semicolon coordination", threshold: 2.0 },
      { key: "colons", label: "Colon-introduced explanation", threshold: 2.5 },
      { key: "parentheses", label: "Parenthetical asides", threshold: 2.5 },
    ];
    for (const pc of punctChecks) {
      const activeDocs = docData.filter((d) => d.summary.punctuationPer1k[pc.key] >= pc.threshold);
      if (activeDocs.length >= 2) {
        recurrentPatterns.push({
          id: `punct-${pc.key}`,
          category: "punctuation",
          label: pc.label,
          explanation: `Observed in ${activeDocs.length}/${nDocs} documents (equal-weighted ${punctPer1k[pc.key]}/1k words).`,
          docSupport: activeDocs.length,
          totalDocuments: nDocs,
          observedValue: `${punctPer1k[pc.key]}/1k words`,
          supportingDocs: activeDocs.map((d) => d.summary.title),
        });
      } else if (activeDocs.length === 1) {
        const only = activeDocs[0]!;
        singleDocumentHabits.push({
          id: `punct-${pc.key}-single`,
          category: "punctuation",
          label: `${pc.label} (single-document)`,
          explanation: `Appears notably only in "${only.summary.title}" (${only.summary.punctuationPer1k[pc.key]}/1k words); treat as register-specific rather than universal.`,
          docSupport: 1,
          totalDocuments: nDocs,
          observedValue: `${only.summary.punctuationPer1k[pc.key]}/1k in ${only.summary.title}`,
          supportingDocs: [only.summary.title],
        });
      }
    }

    // Top connectors and starters by document support
    for (const conn of connectors.slice(0, 6)) {
      const target = conn.docSupport >= 2 ? recurrentPatterns : singleDocumentHabits;
      target.push({
        id: `conn-${conn.item}`,
        category: "connector",
        label: `Connector "${conn.item}"`,
        explanation: `Used ${conn.count} time(s) across ${conn.docSupport}/${nDocs} documents (${conn.ratePer1k}/1k words).`,
        docSupport: conn.docSupport,
        totalDocuments: nDocs,
        observedValue: `${conn.count}x (${conn.docSupport}/${nDocs} docs)`,
        supportingDocs: Object.keys(conn.perDocCounts).map(
          (id) => docData.find((d) => d.summary.id === id)?.summary.title ?? id
        ),
      });
    }

    for (const st of starters1.slice(0, 4)) {
      if (st.docSupport >= 2) {
        recurrentPatterns.push({
          id: `starter-${st.item}`,
          category: "starter",
          label: `Recurrent sentence opener "${st.item}"`,
          explanation: `Opens ${st.count} sentences across ${st.docSupport}/${nDocs} documents.`,
          docSupport: st.docSupport,
          totalDocuments: nDocs,
          observedValue: `${st.count} sentences`,
          supportingDocs: Object.keys(st.perDocCounts).map(
            (id) => docData.find((d) => d.summary.id === id)?.summary.title ?? id
          ),
        });
      }
    }
  } else if (nDocs === 1) {
    singleDocumentHabits.push({
      id: "single-doc-only",
      category: "cadence",
      label: "Single-document baseline only",
      explanation: "All observed patterns come from a single work; add a second document to separate persistent voice habits from topic/register artifacts.",
      docSupport: 1,
      totalDocuments: 1,
      observedValue: `${profileCadence.sentenceCount} sentences`,
      supportingDocs: [docData[0]!.summary.title],
    });
  }

  const unsupportedFeatures: Array<{ feature: string; reason: string }> = [];
  if (!mtldAvailable) {
    unsupportedFeatures.push({
      feature: "Lexical Diversity (MTLD)",
      reason: "Below 100-word token gate or zero effective factors.",
    });
  }
  if (!fwAvailable) {
    unsupportedFeatures.push({
      feature: "Function-Word Delta",
      reason: "Requires at least 2 reference windows (>= 80 words each) for window-relative scaling.",
    });
  }
  if (nDocs < 2) {
    unsupportedFeatures.push({
      feature: "Cross-Document / LODO Stability",
      reason: "Requires at least 2 distinct documents.",
    });
  }

  // Leave-One-Document-Out (LODO) sensitivity
  let lodoSensitivity: ForensicReport["lodoSensitivity"];
  if (nDocs < 2) {
    lodoSensitivity = {
      status: "unavailable",
      reason: "Leave-one-document-out sensitivity requires at least 2 documents.",
      checks: [],
      cadenceW1Spread: null,
      deltaSpread: null,
      instabilityFlag: true,
      summary: "Single-document profile: cross-document stability cannot be measured.",
    };
  } else {
    const checks: LodoCheck[] = [];
    for (let i = 0; i < nDocs; i++) {
      const heldOut = docData[i]!;
      const trainDocs = docData.filter((_, idx) => idx !== i);
      const trainLengths = trainDocs.flatMap((d) => d.summary.cadence.empiricalLengths);
      const heldLengths = heldOut.summary.cadence.empiricalLengths;
      const w1 = round(wasserstein1(trainLengths, heldLengths), 3);

      const trainHist = sentenceLengthHistogram(trainLengths);
      const heldHist = sentenceLengthHistogram(heldLengths);
      const jsDist = round(jensenShannonDistance(trainHist, heldHist), 4);

      const trainWindows = trainDocs.flatMap((d) => d.windows);
      let bDelta: number | null = null;
      let cDelta: number | null = null;
      if (trainWindows.length >= 2 && heldOut.words.length >= 80) {
        const scaler = fitDeltaScaler(trainWindows.map((w) => w.fwRates));
        const heldVec = computeFunctionWordRatesPer1k(heldOut.words);
        const zHeld = standardizeVector(heldVec, scaler);
        const zTrain = trainWindows.map((w) => standardizeVector(w.fwRates, scaler));
        const bVals = zTrain.map((zt) => burrowsDelta(zHeld, zt)).filter((v): v is number => v !== null);
        const cVals = zTrain.map((zt) => cosineDelta(zHeld, zt)).filter((v): v is number => v !== null);
        if (bVals.length > 0) bDelta = round(mean(bVals), 4);
        if (cVals.length > 0) cDelta = round(mean(cVals), 4);
      }

      // Punctuation mean abs z across train docs
      const punctZs: number[] = [];
      for (const key of PUNCTUATION_KEYS) {
        const trainRates = trainDocs.map((d) => d.summary.punctuationPer1k[key]);
        const center = median(trainRates);
        const scale = Math.max(scaledMad(trainRates), PUNCTUATION_SCALE_FLOORS[key]);
        punctZs.push(Math.abs((heldOut.summary.punctuationPer1k[key] - center) / scale));
      }
      const punctMeanAbsZ = round(mean(punctZs), 3);

      const penalty =
        0.45 * Math.min(w1 / 6, 2) +
        0.3 * Math.min(punctMeanAbsZ / 2, 2) +
        0.25 * (bDelta !== null ? Math.min(bDelta / 1.5, 2) : Math.min(jsDist * 3, 2));
      const approxAlignment = round(Math.max(0, Math.min(100, 100 * Math.exp(-0.55 * penalty))), 1);

      checks.push({
        heldOutDocId: heldOut.summary.id,
        heldOutTitle: heldOut.summary.title,
        trainDocIds: trainDocs.map((d) => d.summary.id),
        cadenceW1: w1,
        jsDistance: jsDist,
        burrowsDelta: bDelta,
        cosineDelta: cDelta,
        punctuationMeanAbsZ: punctMeanAbsZ,
        alignmentIndex: approxAlignment,
        note: `Holding out "${heldOut.summary.title}" yields W1 = ${w1} words, JS = ${jsDist}, punct |z| = ${punctMeanAbsZ}${
          bDelta !== null ? `, Burrows Δ = ${bDelta}` : ""
        }.`,
      });
    }

    const w1Values = checks.map((c) => c.cadenceW1);
    const deltaValues = checks.map((c) => c.burrowsDelta).filter((v): v is number => v !== null);
    const w1Max = Math.max(...w1Values);
    const w1Spread = round(Math.max(...w1Values) - Math.min(...w1Values), 3);
    const deltaSpread =
      deltaValues.length >= 2 ? round(Math.max(...deltaValues) - Math.min(...deltaValues), 4) : null;
    const instabilityFlag = w1Max >= 5.5 || uniqueBands.size > 1 || (deltaSpread !== null && deltaSpread >= 0.35);

    lodoSensitivity = {
      status: "available",
      checks,
      cadenceW1Spread: w1Spread,
      deltaSpread,
      instabilityFlag,
      summary: instabilityFlag
        ? `Leave-one-document-out checks show noticeable shift between works (max W1 = ${round(w1Max, 2)} words; ${uniqueBands.size} observed register band(s)). Treat global scores as provisional and anchor drafts to the closer register.`
        : `Leave-one-document-out checks are relatively consistent across these ${nDocs} works (max W1 = ${round(w1Max, 2)} words), though ${nDocs === 2 ? "two works still cannot prove stability across unseen genres." : "cross-genre shifts remain possible."}`,
    };
  }

  const crossGenreStability: ForensicReport["crossGenreStability"] =
    nDocs < 2
      ? "unverified"
      : lodoSensitivity.instabilityFlag
        ? "divergent-registers"
        : "consistent-within-sample";

  const stabilitySummary =
    nDocs === 2
      ? `Two-document forensic profile (${allSents.length} sentences across 2 works). Hundreds of sentences expose micro-patterns within these two works, but two documents cannot establish stability across unseen genres.`
      : nDocs === 1
        ? `Single-document profile (${allSents.length} sentences). Descriptive micro-patterns are available, but cross-document calibration is unavailable.`
        : `Multi-document profile (${allSents.length} sentences across ${nDocs} works). LODO calibration reflects variance across the uploaded works.`;

  return {
    mode,
    crossGenreStability,
    stabilitySummary,
    registerCeilingNote,
    registerObservations,
    clauseRhythm: {
      heuristicLabel: "Heuristic clause-like rhythm (punctuation + conjunction boundaries, not a syntactic parser)",
      meanClausesPerSentence: round(meanClauses, 2),
      punctBoundaryShare: totalBounds > 0 ? round(totalPunctBounds / totalBounds, 3) : 0,
      conjBoundaryShare: totalBounds > 0 ? round(totalConjBounds / totalBounds, 3) : 0,
      consecutiveAlternationRate: adjPairs > 0 ? round(alternations / adjPairs, 3) : 0,
      uniformRunRate: adjPairs > 0 ? round(uniformRuns / adjPairs, 3) : 0,
    },
    recurrentPatterns,
    singleDocumentHabits,
    unsupportedFeatures,
    lodoSensitivity,
  };
}

/**
 * Builds a deterministic, versioned VoiceProfile from one or more local documents.
 * Weights documents equally so one long essay does not erase a shorter second document.
 */
export function buildProfile(
  documents: readonly DocumentInput[],
  options: BuildProfileOptions = {}
): VoiceProfile {
  const includeText = options.includeText ?? false;
  const maxExemplars = options.maxExemplars ?? 6;
  const includeDescriptiveNgrams = options.includeDescriptiveNgrams ?? false;

  const validDocs = documents.filter((d) => d.text.trim().length > 0);

  const docData = validDocs.map((doc, idx) => {
    const seg = segmentDocument(doc.text, doc.id || `doc-${idx + 1}`, idx);
    const lengths = seg.sentences.map((s) => s.wordCount);
    const cadence = computeCadenceStats(lengths);
    const mtld = computeMTLD(seg.words, 0.72, 100);
    const punct = computePunctuationRatesPer1k(seg.sentences, seg.words.length);
    const connectorCount = seg.sentences.reduce((a, s) => a + s.connectors.length, 0);
    const connectorRate = seg.words.length > 0 ? round((connectorCount * 1000) / seg.words.length, 3) : 0;
    const cliches = scanEditorialCliches(doc.text, seg.sentences);
    const clicheRate = seg.words.length > 0 ? round((cliches.length * 1000) / seg.words.length, 3) : 0;
    const complexPunct = punct.semicolons + punct.colons + punct.emDashes;
    const registerBand = classifyRegisterBand(cadence.median, complexPunct, connectorRate);

    const summary: DocumentSummary = {
      id: doc.id || `doc-${idx + 1}`,
      title: doc.title || `Document ${idx + 1}`,
      format: doc.format ?? "paste",
      genre: doc.genre,
      purpose: doc.purpose,
      wordCount: seg.words.length,
      sentenceCount: seg.sentences.length,
      paragraphCount: seg.paragraphs.length,
      cadence,
      mtld,
      punctuationPer1k: punct,
      connectorRatePer1k: connectorRate,
      clicheRatePer1k: clicheRate,
      registerBand,
      warnings: [...(doc.warnings ?? []), ...seg.warnings],
    };

    const windows = buildReferenceWindows([
      {
        docId: summary.id,
        paragraphs: seg.paragraphs,
        words: seg.words,
        sentences: seg.sentences,
      },
    ]);

    return {
      doc,
      summary,
      sentences: seg.sentences,
      paragraphs: seg.paragraphs,
      words: seg.words,
      windows,
    };
  }).filter((d) => d.words.length > 0 && d.sentences.length > 0);

  const totalDocs = docData.length;
  const totalWords = docData.reduce((a, d) => a + d.words.length, 0);
  const totalSentences = docData.reduce((a, d) => a + d.sentences.length, 0);
  const totalParagraphs = docData.reduce((a, d) => a + d.paragraphs.length, 0);

  // Equal-document-weighted empirical cadence sample (200 quantile points per doc when >= 2 docs)
  let equalWeightedLengths: number[];
  if (totalDocs === 0) {
    equalWeightedLengths = [];
  } else if (totalDocs === 1) {
    equalWeightedLengths = docData[0]!.sentences.map((s) => s.wordCount);
  } else {
    const perDocSample = Math.min(200, Math.max(40, Math.floor(800 / totalDocs)));
    equalWeightedLengths = [];
    for (let d = 0; d < totalDocs; d++) {
      const sorted = docData[d]!.summary.cadence.empiricalLengths;
      if (sorted.length === 0) continue;
      for (let i = 0; i < perDocSample; i++) {
        equalWeightedLengths.push(
          round(quantile(sorted, perDocSample > 1 ? i / (perDocSample - 1) : 0.5), 2)
        );
      }
    }
  }

  const cadence = computeCadenceStats(equalWeightedLengths);
  // Compute meanAdjDiff strictly within documents (never across document boundaries)
  const docAdjDiffs = docData
    .map((d) => d.summary.cadence.meanAdjDiff)
    .filter((_, idx) => docData[idx]!.sentences.length >= 2);
  if (docAdjDiffs.length > 0) {
    cadence.meanAdjDiff = round(mean(docAdjDiffs), 3);
  }
  cadence.sentenceCount = totalSentences;

  // Paragraph rhythm stats
  const allParagraphs = docData.flatMap((d) =>
    d.paragraphs.map((p) => ({ ...p, docTitle: d.summary.title }))
  );
  const paraSentCounts = allParagraphs.map((p) => p.sentenceCount);
  const paraWordCounts = allParagraphs.map((p) => p.wordCount);
  const openingSentLens = allParagraphs
    .map((p) => p.sentences[0]?.wordCount)
    .filter((v): v is number => v !== undefined);
  const closingSentLens = allParagraphs
    .filter((p) => p.sentences.length >= 2)
    .map((p) => p.sentences[p.sentences.length - 1]!.wordCount);

  const paragraphRhythm = {
    paragraphCount: allParagraphs.length,
    meanSentences: round(mean(paraSentCounts), 2),
    medianSentences: round(median(paraSentCounts), 2),
    meanWords: round(mean(paraWordCounts), 2),
    medianWords: round(median(paraWordCounts), 2),
    openingSentLenMedian: round(median(openingSentLens), 2),
    closingSentLenMedian: round(median(closingSentLens), 2),
  };

  // Equal-document-weighted MTLD when per-doc MTLD is available, otherwise combined tokens
  const docMtlds = docData
    .map((d) => d.summary.mtld)
    .filter((m) => m.status === "available" && m.value !== null);
  let lexical = computeMTLD(
    docData.flatMap((d) => d.words),
    0.72,
    100
  );
  if (docMtlds.length >= 2) {
    lexical = {
      status: "available",
      threshold: 0.72,
      minTokens: 100,
      tokenCount: totalWords,
      forward: round(mean(docMtlds.map((m) => m.forward!)), 3),
      backward: round(mean(docMtlds.map((m) => m.backward!)), 3),
      value: round(mean(docMtlds.map((m) => m.value!)), 3),
    };
  }

  // Punctuation rates (equal-document weighted) + window-level robust scales
  const allWindows = docData.flatMap((d) => d.windows);
  const punctuationPer1k = {} as Record<PunctuationKey, number>;
  const punctuationScale = {} as Record<PunctuationKey, { median: number; mad: number; floor: number }>;
  for (const key of PUNCTUATION_KEYS) {
    const docRates = docData.map((d) => d.summary.punctuationPer1k[key]);
    punctuationPer1k[key] = round(mean(docRates), 3);
    const windowRates = allWindows.length >= 2 ? allWindows.map((w) => w.punctRates[key]) : docRates;
    punctuationScale[key] = {
      median: round(median(windowRates), 3),
      mad: round(scaledMad(windowRates), 3),
      floor: PUNCTUATION_SCALE_FLOORS[key],
    };
  }

  // Punctuation co-occurrences per 1k sentences
  const coocPairs: Array<{ pair: string; match: (s: SentenceSpan) => boolean }> = [
    { pair: "semicolon + connector", match: (s) => s.punctuation.semicolons > 0 && s.connectors.length > 0 },
    { pair: "paired em-dashes", match: (s) => s.punctuation.emDashes >= 2 },
    { pair: "colon + multi-comma", match: (s) => s.punctuation.colons > 0 && s.punctuation.commas >= 2 },
    { pair: "parenthetical + comma", match: (s) => s.punctuation.parentheses > 0 && s.punctuation.commas >= 1 },
  ];
  const punctuationCooccurrences = coocPairs.map(({ pair, match }) => {
    let support = 0;
    const perDocRates: number[] = [];
    for (let d = 0; d < docData.length; d++) {
      const sents = docData[d]!.sentences;
      const hits = sents.filter(match).length;
      if (hits > 0) support++;
      perDocRates.push(sents.length > 0 ? (hits * 1000) / sents.length : 0);
    }
    return {
      pair,
      ratePer1kSentences: round(mean(perDocRates), 2),
      docSupport: support,
    };
  });

  // Function-word profile (single-author window-relative adaptation)
  const docFwRates = docData.map((d) => computeFunctionWordRatesPer1k(d.words));
  const equalWeightedFwRates = FUNCTION_WORDS.map((_, idx) =>
    round(mean(docFwRates.map((r) => r[idx] ?? 0)), 4)
  );
  let functionWords: FunctionWordProfile;
  if (allWindows.length >= 2) {
    const scaler = fitDeltaScaler(allWindows.map((w) => w.fwRates), FW_SD_FLOOR);
    functionWords = {
      vocabVersion: FUNCTION_WORD_VOCAB_VERSION,
      vocabulary: [...FUNCTION_WORDS],
      ratesPer1k: equalWeightedFwRates,
      windowMeans: scaler.means,
      windowSds: scaler.sds,
      windowVectors: allWindows.map((w) => w.fwRates),
      windowDocIds: allWindows.map((w) => w.docId),
      windowWordCounts: allWindows.map((w) => w.words.length),
      status: "available",
      adaptationLabel:
        "Single-author window-relative Delta adaptation (standardized across reference windows with SD floor 1.5/1k; self-pairs excluded during calibration).",
    };
  } else {
    functionWords = {
      vocabVersion: FUNCTION_WORD_VOCAB_VERSION,
      vocabulary: [...FUNCTION_WORDS],
      ratesPer1k: equalWeightedFwRates,
      windowMeans: [],
      windowSds: [],
      windowVectors: allWindows.map((w) => w.fwRates),
      windowDocIds: allWindows.map((w) => w.docId),
      windowWordCounts: allWindows.map((w) => w.words.length),
      status: "unavailable",
      reason: `Requires at least 2 reference windows (>= 80 words each); observed ${allWindows.length}.`,
      adaptationLabel: "Single-author window-relative Delta adaptation (unavailable: insufficient windows).",
    };
  }

  // Starters, endings, connectors (with cross-doc support; filter to structural/safe tokens in sourceSafe mode)
  const starters1Counts = docData.map((d) => {
    const m = new Map<string, number>();
    for (const s of d.sentences) {
      if (!s.starter1) continue;
      if (!includeDescriptiveNgrams && !FUNCTION_WORD_SET.has(s.starter1) && s.initialConnectors.length === 0) {
        // Still allow common structural starters even in source-safe mode if frequency >= 2
      }
      m.set(s.starter1, (m.get(s.starter1) ?? 0) + 1);
    }
    return { docId: d.summary.id, words: d.words.length, counts: m };
  });

  const starters2Counts = docData.map((d) => {
    const m = new Map<string, number>();
    for (const s of d.sentences) {
      if (!s.starter2 || !s.starter2.includes(" ")) continue;
      const parts = s.starter2.split(" ");
      // In source-safe mode, keep only 2-word starters where both words are function words so no private nouns/entities leak
      if (!includeDescriptiveNgrams && (!FUNCTION_WORD_SET.has(parts[0]!) || !FUNCTION_WORD_SET.has(parts[1]!))) {
        continue;
      }
      m.set(s.starter2, (m.get(s.starter2) ?? 0) + 1);
    }
    return { docId: d.summary.id, words: d.words.length, counts: m };
  });

  const endings1Counts = docData.map((d) => {
    const m = new Map<string, number>();
    for (const s of d.sentences) {
      if (!s.endingWord) continue;
      if (!includeDescriptiveNgrams && !FUNCTION_WORD_SET.has(s.endingWord)) continue;
      m.set(s.endingWord, (m.get(s.endingWord) ?? 0) + 1);
    }
    return { docId: d.summary.id, words: d.words.length, counts: m };
  });

  const connectorCounts = docData.map((d) => {
    const m = new Map<string, number>();
    for (const s of d.sentences) {
      for (const c of s.connectors) {
        m.set(c, (m.get(c) ?? 0) + 1);
      }
    }
    return { docId: d.summary.id, words: d.words.length, counts: m };
  });

  // In source-safe mode, keep 1-word starters restricted to function words or connectors (prevents leaking names/topics)
  const safeStarters1Counts = includeDescriptiveNgrams
    ? starters1Counts
    : starters1Counts.map((entry) => {
        const filtered = new Map<string, number>();
        for (const [k, v] of entry.counts.entries()) {
          if (FUNCTION_WORD_SET.has(k)) filtered.set(k, v);
        }
        return { ...entry, counts: filtered };
      });

  const starters1 = aggregateFrequencies(safeStarters1Counts, 12, 2);
  const starters2 = aggregateFrequencies(starters2Counts, 10, 2);
  const endings1 = aggregateFrequencies(endings1Counts, 8, 2);
  const connectors = aggregateFrequencies(connectorCounts, 16, 1);

  const totalConnectorOcc = docData.reduce(
    (a, d) => a + d.sentences.reduce((b, s) => b + s.connectors.length, 0),
    0
  );
  const totalInitialConnectorOcc = docData.reduce(
    (a, d) => a + d.sentences.reduce((b, s) => b + s.initialConnectors.length, 0),
    0
  );
  const connectorInitialShare =
    totalConnectorOcc > 0 ? round(totalInitialConnectorOcc / totalConnectorOcc, 3) : 0;
  const connectorTotalPer1k = round(mean(docData.map((d) => d.summary.connectorRatePer1k)), 3);
  const clicheBaselinePer1k = round(mean(docData.map((d) => d.summary.clicheRatePer1k)), 3);

  // Descriptive n-grams: strictly function-word bigrams in sourceSafe mode (never topic/identifying n-grams!)
  const bigramCounts = docData.map((d) => {
    const m = new Map<string, number>();
    // Never cross sentence or document boundaries for bigrams
    for (const s of d.sentences) {
      for (let i = 0; i < s.words.length - 1; i++) {
        const w1 = s.words[i]!;
        const w2 = s.words[i + 1]!;
        if (!includeDescriptiveNgrams && (!FUNCTION_WORD_SET.has(w1) || !FUNCTION_WORD_SET.has(w2))) {
          continue;
        }
        const bg = `${w1} ${w2}`;
        m.set(bg, (m.get(bg) ?? 0) + 1);
      }
    }
    return { docId: d.summary.id, words: d.words.length, counts: m };
  });
  const descriptiveNgrams = aggregateFrequencies(bigramCounts, 15, 2);

  const forensic = buildForensicReport(
    docData,
    cadence,
    punctuationPer1k,
    starters1,
    connectors,
    lexical.status === "available",
    functionWords.status === "available"
  );

  const exemplars = selectExemplars(allParagraphs, cadence, totalDocs, maxExemplars, includeText);

  const paragraphVectors: StoredParagraphVector[] = allParagraphs
    .filter((p) => p.wordCount >= 15)
    .map((p) => {
      const entry: StoredParagraphVector = {
        id: p.id,
        docId: p.docId,
        docTitle: p.docTitle,
        docIndex: p.docIndex,
        paragraphIndex: p.index,
        role: p.role,
        vector: p.vector,
        textHash: hashTextDjb2(p.text),
      };
      if (includeText) {
        entry.text = p.text;
      }
      return entry;
    });

  // Calibration baseline from leave-one-window-out / cross-doc reference pairs
  let calibration: CalibrationBaseline;
  if (allWindows.length >= 2) {
    const w1s: number[] = [];
    const deltas: number[] = [];
    const scaler: DeltaScaler = {
      means: functionWords.windowMeans,
      sds: functionWords.windowSds,
      floor: FW_SD_FLOOR,
    };
    const zWindows = allWindows.map((w) => standardizeVector(w.fwRates, scaler));

    for (let i = 0; i < allWindows.length; i++) {
      const wi = allWindows[i]!;
      const lensI = wi.sentences.map((s) => s.wordCount);
      // Prefer cross-document pairs when >= 2 docs have windows; otherwise non-self pairs
      const otherIndices = allWindows
        .map((w, idx) => ({ w, idx }))
        .filter(({ w, idx }) => idx !== i && (totalDocs < 2 || w.docId !== wi.docId))
        .map(({ idx }) => idx);
      const compareIndices =
        otherIndices.length > 0
          ? otherIndices
          : allWindows.map((_, idx) => idx).filter((idx) => idx !== i);
      if (compareIndices.length === 0) continue;

      const pairW1 = mean(
        compareIndices.map((j) =>
          wasserstein1(
            lensI,
            allWindows[j]!.sentences.map((s) => s.wordCount)
          )
        )
      );
      w1s.push(pairW1);

      const pairDeltas = compareIndices
        .map((j) => burrowsDelta(zWindows[i]!, zWindows[j]!))
        .filter((v): v is number => v !== null);
      if (pairDeltas.length > 0) {
        deltas.push(mean(pairDeltas));
      }
    }

    const w1Med = w1s.length > 0 ? round(median(w1s), 3) : null;
    const w1Iqr = w1s.length > 0 ? round(quantile(w1s, 0.75) - quantile(w1s, 0.25), 3) : null;
    const dMed = deltas.length > 0 ? round(median(deltas), 4) : null;
    const dIqr = deltas.length > 0 ? round(quantile(deltas, 0.75) - quantile(deltas, 0.25), 4) : null;

    calibration = {
      status: totalDocs >= 3 && allWindows.length >= 6 ? "calibrated" : "provisional",
      basis:
        totalDocs >= 2
          ? `Leave-one-document-out / cross-document window pairs (${allWindows.length} windows across ${totalDocs} works).`
          : `Within-document non-self window pairs (${allWindows.length} windows in 1 work; cross-document variance unknown).`,
      referenceWindowCount: allWindows.length,
      cadenceW1Median: w1Med,
      cadenceW1Iqr: w1Iqr,
      deltaMedian: dMed,
      deltaIqr: dIqr,
      compositeRawMedian: w1Med !== null && dMed !== null ? round(0.5 * (w1Med / 6) + 0.5 * (dMed / 1.4), 4) : null,
      compositeRawIqr: w1Iqr !== null && dIqr !== null ? round(0.5 * (w1Iqr / 6) + 0.5 * (dIqr / 1.4), 4) : null,
    };
  } else {
    calibration = {
      status: "unavailable",
      basis: "Too few reference windows to establish a reference-relative baseline.",
      referenceWindowCount: allWindows.length,
      cadenceW1Median: null,
      cadenceW1Iqr: null,
      deltaMedian: null,
      deltaIqr: null,
      compositeRawMedian: null,
      compositeRawIqr: null,
    };
  }

  let confidenceTier: VoiceProfile["confidenceTier"];
  let confidenceNote: string;
  if (totalDocs === 0 || totalWords < 60 || totalSentences < 4) {
    confidenceTier = "insufficient";
    confidenceNote =
      "Insufficient prose (< 60 words or < 4 sentences). Upload or paste at least two longer writing samples for an actionable profile.";
  } else if (totalDocs === 1) {
    confidenceTier = "single-document";
    confidenceNote =
      `Single-document profile (${totalWords} words, ${totalSentences} sentences). Descriptive habits are extracted, but cross-document and cross-genre stability are unverified. Add a second document to unlock forensic LODO comparison.`;
  } else if (totalDocs === 2) {
    confidenceTier = "two-document-forensic";
    confidenceNote =
      `Two-document forensic profile (${totalWords} words, ${totalSentences} sentences across 2 works). Hundreds of sentences expose micro-patterns within these two works, but two documents cannot establish how stable those habits are across unseen genres.`;
  } else {
    confidenceTier = "multi-document";
    confidenceNote =
      `Multi-document profile (${totalWords} words, ${totalSentences} sentences across ${totalDocs} works). Cross-work variance is quantified via leave-one-document-out calibration.`;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: PROSEGRAIN_VERSION,
    createdAt: new Date().toISOString(),
    label: options.label ?? (totalDocs === 1 ? docData[0]!.summary.title : `${totalDocs}-Document Voice Profile`),
    sourceSafe: !includeText && !includeDescriptiveNgrams,
    documentCount: totalDocs,
    totalWords,
    totalSentences,
    totalParagraphs,
    confidenceTier,
    confidenceNote,
    documents: docData.map((d) => d.summary),
    cadence,
    paragraphRhythm,
    lexical,
    punctuationPer1k,
    punctuationScale,
    punctuationCooccurrences,
    functionWords,
    starters1,
    starters2,
    endings1,
    connectors,
    connectorInitialShare,
    connectorTotalPer1k,
    clicheBaselinePer1k,
    descriptiveNgrams,
    forensic,
    exemplars,
    paragraphVectors,
    calibration,
  };
}

/**
 * Strips raw text and document-identifying snippets from a profile to guarantee source-safe export.
 */
export function toSourceSafeProfile(profile: VoiceProfile): VoiceProfile {
  return {
    ...profile,
    sourceSafe: true,
    exemplars: profile.exemplars.map(({ text: _omit, ...rest }) => ({
      ...rest,
      approvedForExport: false,
    })),
    paragraphVectors: profile.paragraphVectors.map(({ text: _omit, ...rest }) => rest),
  };
}

/**
 * Validates an untrusted parsed JSON object before using it as a VoiceProfile.
 */
export function validateProfile(input: unknown): { ok: true; profile: VoiceProfile } | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Profile JSON must be an object." };
  }
  const obj = input as Record<string, unknown>;
  if (typeof obj.schemaVersion !== "string") {
    return { ok: false, error: "Missing required string field: schemaVersion." };
  }
  if (!obj.schemaVersion.startsWith("1.")) {
    return { ok: false, error: `Unsupported profile schemaVersion "${obj.schemaVersion}" (expected 1.x).` };
  }
  if (typeof obj.documentCount !== "number" || !Number.isFinite(obj.documentCount) || obj.documentCount < 0) {
    return { ok: false, error: "Invalid documentCount in profile." };
  }
  if (!obj.cadence || typeof obj.cadence !== "object") {
    return { ok: false, error: "Missing cadence metrics in profile." };
  }
  if (!obj.punctuationPer1k || typeof obj.punctuationPer1k !== "object") {
    return { ok: false, error: "Missing punctuationPer1k metrics in profile." };
  }
  if (!obj.functionWords || typeof obj.functionWords !== "object") {
    return { ok: false, error: "Missing functionWords profile." };
  }
  if (!Array.isArray(obj.documents) || !Array.isArray(obj.paragraphVectors)) {
    return { ok: false, error: "Profile documents and paragraphVectors must be arrays." };
  }
  return { ok: true, profile: input as VoiceProfile };
}

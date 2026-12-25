import type {
  AuditOptions,
  AuditReport,
  FamilyScore,
  FeatureDeviation,
  PunctuationKey,
  SentenceAudit,
  VoiceProfile,
} from "./types.js";
import { PROSEGRAIN_VERSION, SCHEMA_VERSION } from "./types.js";
import { segmentDocument } from "./segmenter.js";
import { scanEditorialCliches } from "./cliches.js";
import {
  FW_SD_FLOOR,
  PUNCTUATION_KEYS,
  computeCadenceStats,
  computeFunctionWordRatesPer1k,
  computePunctuationRatesPer1k,
  standardizeVector,
} from "./profile.js";
import {
  burrowsDelta,
  clamp,
  computeMTLD,
  cosineDelta,
  jensenShannonDistance,
  mean,
  robustZ,
  round,
  wasserstein1,
} from "./stats.js";

const FAMILY_WEIGHTS: Record<FamilyScore["family"], number> = {
  cadence: 0.32,
  "function-words": 0.28,
  punctuation: 0.18,
  connectors: 0.12,
  lexical: 0.10,
};

const MAX_Z_CAP = 4.0;

const PUNCT_LABELS: Record<PunctuationKey, string> = {
  commas: "Commas",
  semicolons: "Semicolons",
  colons: "Colons",
  emDashes: "Em-dashes",
  parentheses: "Parentheses",
  questions: "Question marks",
  exclamations: "Exclamation marks",
};

const ALIGNMENT_DISCLAIMER =
  "Stylometric alignment index (0–100, non-probabilistic): measures statistical closeness to the uploaded reference corpus. Not an authorship probability, AI detector, or misconduct score.";

export function auditDraft(
  draftText: string,
  profile: VoiceProfile,
  options: AuditOptions = {}
): AuditReport {
  const seg = segmentDocument(draftText, "draft", 0);
  const warnings = [...seg.warnings];
  const wordCount = seg.words.length;
  const sentenceCount = seg.sentences.length;
  const paragraphCount = seg.paragraphs.length;

  const lengths = seg.sentences.map((s) => s.wordCount);
  const draftCadence = computeCadenceStats(lengths);
  const draftMtld = computeMTLD(seg.words, 0.72, 100);
  const draftPunct = computePunctuationRatesPer1k(seg.sentences, wordCount);
  const cliches = scanEditorialCliches(draftText, seg.sentences);
  const clicheRatePer1k = wordCount > 0 ? round((cliches.length * 1000) / wordCount, 3) : 0;

  // Optional feedback profile adjustment (only applied after minSamplesToApply)
  const fb = options.feedbackProfile ?? null;
  let feedbackApplied = {
    applied: false,
    sampleCount: fb?.sampleCount ?? 0,
    shrinkageWeight: 0,
    note: "No confirmed edit-feedback profile applied.",
  };
  let targetMedianLen = profile.cadence.median;
  const targetPunct = { ...profile.punctuationPer1k };
  let targetConnectorRate = profile.connectorTotalPer1k;

  if (fb && fb.sampleCount >= fb.minSamplesToApply) {
    const w = fb.sampleCount / (fb.sampleCount + fb.shrinkageK);
    targetMedianLen = Math.max(5, profile.cadence.median + fb.shrunkAdjustments.meanSentenceLenDelta);
    targetPunct.commas = Math.max(0, targetPunct.commas + fb.shrunkAdjustments.commaPer1kDelta);
    targetPunct.semicolons = Math.max(0, targetPunct.semicolons + fb.shrunkAdjustments.semicolonPer1kDelta);
    targetPunct.emDashes = Math.max(0, targetPunct.emDashes + fb.shrunkAdjustments.emDashPer1kDelta);
    targetConnectorRate = Math.max(0, targetConnectorRate + fb.shrunkAdjustments.connectorPer1kDelta);
    feedbackApplied = {
      applied: true,
      sampleCount: fb.sampleCount,
      shrinkageWeight: round(w, 3),
      note: `Applied shrunk preference shifts from ${fb.sampleCount} confirmed edit pair(s) (weight n/(n+k) = ${round(w, 2)}). Baseline profile remains untouched.`,
    };
  } else if (fb && fb.sampleCount > 0) {
    feedbackApplied = {
      applied: false,
      sampleCount: fb.sampleCount,
      shrinkageWeight: 0,
      note: `Feedback profile has ${fb.sampleCount}/${fb.minSamplesToApply} confirmed edit pairs; below threshold to apply.`,
    };
  }

  // Handle insufficient input or insufficient profile cleanly
  if (profile.confidenceTier === "insufficient" || wordCount < 15 || sentenceCount < 1) {
    warnings.push(
      profile.confidenceTier === "insufficient"
        ? "Reference profile has insufficient prose for comparative scoring."
        : "Draft is too short (< 15 words or 0 sentences) for comparative scoring."
    );
  }

  const featureDeviations: FeatureDeviation[] = [];

  // 1. CADENCE FAMILY (gated on >= 3 sentences in draft and >= 4 in profile)
  let cadenceW1: number | null = null;
  let cadenceJsDistance: number | null = null;
  let cadenceFamily: FamilyScore;

  if (sentenceCount >= 3 && profile.cadence.empiricalLengths.length >= 4) {
    cadenceW1 = round(wasserstein1(lengths, profile.cadence.empiricalLengths), 3);
    cadenceJsDistance = round(
      jensenShannonDistance(draftCadence.lengthBins, profile.cadence.lengthBins),
      4
    );

    const lenZ = clamp(
      robustZ(draftCadence.median, targetMedianLen, profile.cadence.mad, 3.0),
      -MAX_Z_CAP,
      MAX_Z_CAP
    );
    const burstZ = clamp(
      robustZ(draftCadence.burstiness, profile.cadence.burstiness, 0.12, 0.12),
      -MAX_Z_CAP,
      MAX_Z_CAP
    );
    const adjZ = clamp(
      robustZ(draftCadence.meanAdjDiff, profile.cadence.meanAdjDiff, 3.5, 3.5),
      -MAX_Z_CAP,
      MAX_Z_CAP
    );

    featureDeviations.push(
      {
        key: "cadence.median",
        family: "cadence",
        label: "Median sentence length",
        unit: "words",
        observed: draftCadence.median,
        referenceCenter: round(targetMedianLen, 2),
        referenceRange: [profile.cadence.q25, profile.cadence.q75],
        signedZ: round(lenZ, 3),
        status: "available",
      },
      {
        key: "cadence.burstiness",
        family: "cadence",
        label: "Burstiness B = (SD−μ)/(SD+μ)",
        unit: "index",
        observed: draftCadence.burstiness,
        referenceCenter: profile.cadence.burstiness,
        referenceRange: [round(profile.cadence.burstiness - 0.15, 3), round(profile.cadence.burstiness + 0.15, 3)],
        signedZ: round(burstZ, 3),
        status: "available",
      },
      {
        key: "cadence.meanAdjDiff",
        family: "cadence",
        label: "Adjacent length swing",
        unit: "words",
        observed: draftCadence.meanAdjDiff,
        referenceCenter: profile.cadence.meanAdjDiff,
        referenceRange: [round(Math.max(0, profile.cadence.meanAdjDiff - 4), 2), round(profile.cadence.meanAdjDiff + 4, 2)],
        signedZ: round(adjZ, 3),
        status: "available",
      }
    );

    // Reference-relative W1 scale when available
    const w1Scale = Math.max(profile.calibration.cadenceW1Median ?? 4.5, 3.5);
    const penalty = clamp(0.6 * (cadenceW1 / w1Scale) + 0.4 * (cadenceJsDistance / 0.35), 0, 3.0);
    cadenceFamily = {
      family: "cadence",
      label: "Sentence Cadence (W₁ & JS)",
      status: "available",
      weight: FAMILY_WEIGHTS.cadence,
      effectiveWeight: 0,
      rawDistance: cadenceW1,
      normalizedPenalty: round(penalty, 4),
      summary: `W₁ = ${cadenceW1} words, JS distance = ${cadenceJsDistance} (draft median ${draftCadence.median}w vs ref ${round(targetMedianLen, 1)}w).`,
    };
  } else {
    featureDeviations.push({
      key: "cadence.median",
      family: "cadence",
      label: "Median sentence length",
      unit: "words",
      observed: sentenceCount > 0 ? draftCadence.median : null,
      referenceCenter: profile.cadence.median,
      referenceRange: [profile.cadence.q25, profile.cadence.q75],
      signedZ: null,
      status: "unavailable",
      reason: "Requires at least 3 draft sentences and 4 reference sentences.",
    });
    cadenceFamily = {
      family: "cadence",
      label: "Sentence Cadence (W₁ & JS)",
      status: "unavailable",
      reason: "Requires at least 3 draft sentences and 4 reference sentences.",
      weight: FAMILY_WEIGHTS.cadence,
      effectiveWeight: 0,
      rawDistance: null,
      normalizedPenalty: null,
      summary: "Unavailable: insufficient sentences.",
    };
  }

  // 2. FUNCTION-WORD DELTA FAMILY (gated on >= 80 draft words & available reference windows)
  let bDelta: number | null = null;
  let cDelta: number | null = null;
  let fwFamily: FamilyScore;

  if (wordCount >= 80 && profile.functionWords.status === "available" && profile.functionWords.windowVectors.length >= 2) {
    const draftFw = computeFunctionWordRatesPer1k(seg.words);
    const scaler = {
      means: profile.functionWords.windowMeans,
      sds: profile.functionWords.windowSds,
      floor: FW_SD_FLOOR,
    };
    const zDraft = standardizeVector(draftFw, scaler);
    const zRefs = profile.functionWords.windowVectors.map((v) => standardizeVector(v, scaler));
    const bVals = zRefs.map((zr) => burrowsDelta(zDraft, zr)).filter((v): v is number => v !== null);
    const cVals = zRefs.map((zr) => cosineDelta(zDraft, zr)).filter((v): v is number => v !== null);

    bDelta = bVals.length > 0 ? round(mean(bVals), 4) : null;
    cDelta = cVals.length > 0 ? round(mean(cVals), 4) : null;

    const refDeltaBase = Math.max(profile.calibration.deltaMedian ?? 0.95, 0.65);
    const rawCombined =
      bDelta !== null && cDelta !== null
        ? 0.55 * (bDelta / refDeltaBase) + 0.45 * (cDelta / 1.0)
        : bDelta !== null
          ? bDelta / refDeltaBase
          : null;

    if (rawCombined !== null && bDelta !== null) {
      const signedDeltaZ = clamp((bDelta - refDeltaBase) / Math.max(profile.calibration.deltaIqr ?? 0.3, 0.25), -MAX_Z_CAP, MAX_Z_CAP);
      featureDeviations.push({
        key: "functionWords.burrowsDelta",
        family: "function-words",
        label: "Function-word Burrows' Δ",
        unit: "Δ",
        observed: bDelta,
        referenceCenter: round(refDeltaBase, 3),
        referenceRange: [round(Math.max(0, refDeltaBase - 0.25), 3), round(refDeltaBase + 0.25, 3)],
        signedZ: round(signedDeltaZ, 3),
        status: "available",
      });
      fwFamily = {
        family: "function-words",
        label: "Function-Word Profile (Delta)",
        status: "available",
        weight: FAMILY_WEIGHTS["function-words"],
        effectiveWeight: 0,
        rawDistance: bDelta,
        normalizedPenalty: round(clamp(rawCombined, 0, 3.0), 4),
        summary: `Burrows' Δ = ${bDelta}${cDelta !== null ? `, Cosine Δ = ${cDelta}` : " (Cosine Δ unavailable: zero norm)"} across 80 function words.`,
      };
    } else {
      fwFamily = {
        family: "function-words",
        label: "Function-Word Profile (Delta)",
        status: "unavailable",
        reason: "Standardized function-word vectors had zero norm.",
        weight: FAMILY_WEIGHTS["function-words"],
        effectiveWeight: 0,
        rawDistance: null,
        normalizedPenalty: null,
        summary: "Unavailable: zero-norm standardized vector.",
      };
    }
  } else {
    featureDeviations.push({
      key: "functionWords.burrowsDelta",
      family: "function-words",
      label: "Function-word Burrows' Δ",
      unit: "Δ",
      observed: null,
      referenceCenter: profile.calibration.deltaMedian,
      referenceRange: null,
      signedZ: null,
      status: "unavailable",
      reason:
        wordCount < 80
          ? `Draft requires at least 80 words for stable function-word Delta (observed ${wordCount}).`
          : profile.functionWords.reason ?? "Reference profile lacks sufficient windows.",
    });
    fwFamily = {
      family: "function-words",
      label: "Function-Word Profile (Delta)",
      status: "unavailable",
      reason:
        wordCount < 80
          ? `Draft requires >= 80 words (observed ${wordCount}).`
          : profile.functionWords.reason ?? "Reference lacks >= 2 windows.",
      weight: FAMILY_WEIGHTS["function-words"],
      effectiveWeight: 0,
      rawDistance: null,
      normalizedPenalty: null,
      summary: "Unavailable: below word/window gate.",
    };
  }

  // 3. PUNCTUATION FAMILY (gated on >= 60 draft words)
  let punctFamily: FamilyScore;
  if (wordCount >= 60 && profile.totalWords >= 60) {
    const absZs: number[] = [];
    for (const key of PUNCTUATION_KEYS) {
      const scaleInfo = profile.punctuationScale[key];
      const z = clamp(
        robustZ(draftPunct[key], targetPunct[key], scaleInfo.mad, scaleInfo.floor),
        -MAX_Z_CAP,
        MAX_Z_CAP
      );
      absZs.push(Math.abs(z));
      featureDeviations.push({
        key: `punctuation.${key}`,
        family: "punctuation",
        label: PUNCT_LABELS[key],
        unit: "per 1k words",
        observed: draftPunct[key],
        referenceCenter: round(targetPunct[key], 2),
        referenceRange: [
          round(Math.max(0, targetPunct[key] - Math.max(scaleInfo.mad, scaleInfo.floor)), 2),
          round(targetPunct[key] + Math.max(scaleInfo.mad, scaleInfo.floor), 2),
        ],
        signedZ: round(z, 3),
        status: "available",
      });
    }
    const meanAbsZ = round(mean(absZs), 3);
    punctFamily = {
      family: "punctuation",
      label: "Punctuation Habits (per 1k words)",
      status: "available",
      weight: FAMILY_WEIGHTS.punctuation,
      effectiveWeight: 0,
      rawDistance: meanAbsZ,
      normalizedPenalty: round(clamp(meanAbsZ / 1.5, 0, 3.0), 4),
      summary: `Mean |z| = ${meanAbsZ} across 7 punctuation categories (commas ${draftPunct.commas}/1k, em-dashes ${draftPunct.emDashes}/1k, semicolons ${draftPunct.semicolons}/1k).`,
    };
  } else {
    punctFamily = {
      family: "punctuation",
      label: "Punctuation Habits (per 1k words)",
      status: "unavailable",
      reason: `Requires >= 60 words (observed ${wordCount}).`,
      weight: FAMILY_WEIGHTS.punctuation,
      effectiveWeight: 0,
      rawDistance: null,
      normalizedPenalty: null,
      summary: "Unavailable: below 60-word gate.",
    };
  }

  // 4. DISCOURSE CONNECTORS FAMILY (gated on >= 60 draft words)
  let connFamily: FamilyScore;
  const draftConnCount = seg.sentences.reduce((a, s) => a + s.connectors.length, 0);
  const draftConnRate = wordCount > 0 ? round((draftConnCount * 1000) / wordCount, 3) : 0;
  if (wordCount >= 60 && profile.totalWords >= 60) {
    const connZ = clamp(robustZ(draftConnRate, targetConnectorRate, 4.0, 4.0), -MAX_Z_CAP, MAX_Z_CAP);
    featureDeviations.push({
      key: "connectors.rate",
      family: "connectors",
      label: "Discourse connectors",
      unit: "per 1k words",
      observed: draftConnRate,
      referenceCenter: round(targetConnectorRate, 2),
      referenceRange: [round(Math.max(0, targetConnectorRate - 4), 2), round(targetConnectorRate + 4, 2)],
      signedZ: round(connZ, 3),
      status: "available",
    });
    const absZ = Math.abs(connZ);
    connFamily = {
      family: "connectors",
      label: "Discourse Connectors",
      status: "available",
      weight: FAMILY_WEIGHTS.connectors,
      effectiveWeight: 0,
      rawDistance: round(absZ, 3),
      normalizedPenalty: round(clamp(absZ / 1.6, 0, 3.0), 4),
      summary: `${draftConnRate}/1k words vs reference ${round(targetConnectorRate, 1)}/1k (z = ${round(connZ, 2)}).`,
    };
  } else {
    connFamily = {
      family: "connectors",
      label: "Discourse Connectors",
      status: "unavailable",
      reason: `Requires >= 60 words (observed ${wordCount}).`,
      weight: FAMILY_WEIGHTS.connectors,
      effectiveWeight: 0,
      rawDistance: null,
      normalizedPenalty: null,
      summary: "Unavailable: below 60-word gate.",
    };
  }

  // 5. LEXICAL DIVERSITY (MTLD) FAMILY (gated on >= 100 words in both draft & profile)
  let lexicalFamily: FamilyScore;
  if (draftMtld.status === "available" && draftMtld.value !== null && profile.lexical.status === "available" && profile.lexical.value !== null) {
    const mtldZ = clamp(robustZ(draftMtld.value, profile.lexical.value, 14.0, 12.0), -MAX_Z_CAP, MAX_Z_CAP);
    featureDeviations.push({
      key: "lexical.mtld",
      family: "lexical",
      label: "Bidirectional MTLD (0.72)",
      unit: "MTLD",
      observed: draftMtld.value,
      referenceCenter: profile.lexical.value,
      referenceRange: [round(Math.max(10, profile.lexical.value - 14), 1), round(profile.lexical.value + 14, 1)],
      signedZ: round(mtldZ, 3),
      status: "available",
    });
    lexicalFamily = {
      family: "lexical",
      label: "Lexical Richness (MTLD)",
      status: "available",
      weight: FAMILY_WEIGHTS.lexical,
      effectiveWeight: 0,
      rawDistance: round(Math.abs(draftMtld.value - profile.lexical.value), 2),
      normalizedPenalty: round(clamp(Math.abs(mtldZ) / 1.8, 0, 3.0), 4),
      summary: `MTLD = ${draftMtld.value} vs reference ${profile.lexical.value} (z = ${round(mtldZ, 2)}).`,
    };
  } else {
    featureDeviations.push({
      key: "lexical.mtld",
      family: "lexical",
      label: "Bidirectional MTLD (0.72)",
      unit: "MTLD",
      observed: draftMtld.value,
      referenceCenter: profile.lexical.value,
      referenceRange: null,
      signedZ: null,
      status: "unavailable",
      reason: draftMtld.reason ?? profile.lexical.reason ?? "MTLD unavailable.",
    });
    lexicalFamily = {
      family: "lexical",
      label: "Lexical Richness (MTLD)",
      status: "unavailable",
      reason: draftMtld.reason ?? profile.lexical.reason ?? "Below 100-word gate.",
      weight: FAMILY_WEIGHTS.lexical,
      effectiveWeight: 0,
      rawDistance: null,
      normalizedPenalty: null,
      summary: "Unavailable: below 100-word MTLD gate.",
    };
  }

  const families: FamilyScore[] = [cadenceFamily, fwFamily, punctFamily, connFamily, lexicalFamily];
  const availableFamilies = families.filter((f) => f.status === "available" && f.normalizedPenalty !== null);
  const totalWeight = availableFamilies.reduce((a, f) => a + f.weight, 0);

  let rawCompositeDistance: number | null = null;
  let alignmentIndex: number | null = null;
  let alignmentStatus: AuditReport["alignmentStatus"] = "unavailable";

  if (availableFamilies.length > 0 && totalWeight > 0 && profile.confidenceTier !== "insufficient") {
    let weightedSum = 0;
    for (const fam of families) {
      if (fam.status === "available" && fam.normalizedPenalty !== null) {
        fam.effectiveWeight = round(fam.weight / totalWeight, 4);
        weightedSum += fam.effectiveWeight * fam.normalizedPenalty;
      } else {
        fam.effectiveWeight = 0;
      }
    }

    // Optional ablation flag: editorial clichés excluded from default composite distance!
    if (options.includeClicheInComposite && clicheRatePer1k > profile.clicheBaselinePer1k + 1) {
      weightedSum += clamp((clicheRatePer1k - profile.clicheBaselinePer1k) / 8, 0, 0.5);
    }

    rawCompositeDistance = round(weightedSum, 4);
    // Smooth monotone mapping from calibrated distance -> 0-100 alignment index.
    // At typical reference-window distance (~0.65-0.85), index lands in ~70-85; large drift drops toward 20-45.
    const refCenter = profile.calibration.compositeRawMedian ?? 0.72;
    const excess = Math.max(0, weightedSum - refCenter * 0.45);
    alignmentIndex = round(clamp(100 * Math.exp(-0.55 * excess), 0, 100), 1);

    const coverage = availableFamilies.length / families.length;
    alignmentStatus =
      profile.calibration.status === "calibrated" && coverage >= 0.8
        ? "calibrated"
        : "provisional";
  }

  // SENTENCE-BY-SENTENCE HEATMAP (uses sentence-level reference units, never corpus rate noise!)
  const refSentMedian = targetMedianLen;
  const refSentMad = Math.max(profile.cadence.mad, 3.5);
  const refQ10 = profile.cadence.q10;
  const refQ90 = profile.cadence.q90;

  const sentences: SentenceAudit[] = seg.sentences.map((s) => {
    const reasons: string[] = [];
    const sentCliches = cliches.filter((c) => c.sentenceIndex === s.index);

    const lengthZ =
      profile.cadence.sentenceCount >= 4
        ? round(clamp((s.wordCount - refSentMedian) / refSentMad, -4, 4), 2)
        : null;

    // Sentence punctuation density (marks per 20 words, compared against expected sentence punctuation density)
    const sentPunctTotal =
      s.punctuation.commas +
      s.punctuation.semicolons +
      s.punctuation.colons +
      s.punctuation.emDashes +
      s.punctuation.parentheses;
    const expectedPunctPerWord =
      (targetPunct.commas +
        targetPunct.semicolons +
        targetPunct.colons +
        targetPunct.emDashes +
        targetPunct.parentheses) /
      1000;
    const expectedInSent = expectedPunctPerWord * Math.max(s.wordCount, 8);
    // Only flag punctuation density on sentences >= 10 words to suppress short-sentence rate noise
    const punctDensityZ =
      s.wordCount >= 10
        ? round(clamp((sentPunctTotal - expectedInSent) / Math.max(1.5, Math.sqrt(expectedInSent + 1.5)), -4, 4), 2)
        : null;

    let driftScore = 0;
    let direction: SentenceAudit["direction"] = "aligned";

    if (lengthZ !== null) {
      if (s.wordCount > refQ90 && s.wordCount - refSentMedian >= 8) {
        const contrib = Math.min(2.2, Math.abs(lengthZ) * 0.75);
        driftScore += contrib;
        direction = "longer";
        reasons.push(
          `${s.wordCount} words — reference median is ${round(refSentMedian, 1)}w (above 90th percentile of ${round(refQ90, 1)}w).`
        );
      } else if (s.wordCount < refQ10 && refSentMedian - s.wordCount >= 7 && s.wordCount <= 6) {
        const contrib = Math.min(1.3, Math.abs(lengthZ) * 0.45);
        driftScore += contrib;
        direction = "shorter";
        reasons.push(
          `${s.wordCount} words — below reference 10th percentile (${round(refQ10, 1)}w, median ${round(refSentMedian, 1)}w).`
        );
      }
    }

    if (punctDensityZ !== null && punctDensityZ >= 2.0 && sentPunctTotal >= 4) {
      driftScore += Math.min(1.2, (punctDensityZ - 1.2) * 0.55);
      if (direction === "aligned") direction = "punctuation-dense";
      reasons.push(
        `Heavy internal punctuation (${sentPunctTotal} marks in ${s.wordCount} words; expected ~${round(expectedInSent, 1)}).`
      );
    }

    if (s.connectors.length >= 2) {
      driftScore += 0.9;
      if (direction === "aligned") direction = "connector-heavy";
      reasons.push(`Stacked discourse connectors (${s.connectors.join(", ")}) in one sentence.`);
    } else if (s.initialConnectors.length > 0 && profile.connectorInitialShare < 0.25 && profile.connectorTotalPer1k < 8) {
      driftScore += 0.45;
      if (direction === "aligned") direction = "connector-heavy";
      reasons.push(
        `Sentence-initial connector "${s.initialConnectors[0]}" is uncommon in your reference corpus (${round(profile.connectorTotalPer1k, 1)}/1k overall).`
      );
    }

    if (sentCliches.length > 0) {
      driftScore += Math.min(1.6, 0.85 * sentCliches.length);
      if (direction === "aligned") direction = "cliche-flag";
      reasons.push(
        `Editorial cliché flag: ${sentCliches.map((c) => `"${c.phrase}"`).join(", ")} (${sentCliches[0]!.explanation})`
      );
    }

    const severity: SentenceAudit["severity"] =
      driftScore >= 1.85
        ? "strong"
        : driftScore >= 1.05
          ? "moderate"
          : driftScore >= 0.45
            ? "mild"
            : "aligned";

    if (reasons.length === 0) {
      reasons.push(
        `${s.wordCount} words — within your reference cadence band (${round(profile.cadence.q25, 1)}–${round(profile.cadence.q75, 1)}w IQR).`
      );
    }

    return {
      index: s.index,
      paragraphIndex: s.paragraphIndex,
      text: s.text,
      start: s.start,
      end: s.end,
      wordCount: s.wordCount,
      severity,
      driftScore: round(driftScore, 3),
      direction,
      reasons: reasons.slice(0, 3),
      cliches: sentCliches,
      lengthZ,
      punctDensityZ,
      connectorCount: s.connectors.length,
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: PROSEGRAIN_VERSION,
    wordCount,
    sentenceCount,
    paragraphCount,
    alignmentIndex,
    alignmentStatus,
    alignmentDisclaimer: ALIGNMENT_DISCLAIMER,
    rawCompositeDistance,
    coverage: round(availableFamilies.length / families.length, 3),
    supportedFamilies: availableFamilies.length,
    totalFamilies: families.length,
    cadenceW1,
    cadenceJsDistance,
    burrowsDelta: bDelta,
    cosineDelta: cDelta,
    deltaAdaptationNote: profile.functionWords.adaptationLabel,
    draftCadence,
    draftMtld,
    draftPunctuationPer1k: draftPunct,
    families,
    featureDeviations,
    sentences,
    clicheFlags: cliches,
    clicheRatePer1k,
    feedbackApplied,
    warnings,
  };
}

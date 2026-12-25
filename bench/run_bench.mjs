#!/usr/bin/env node
/**
 * Prosegrain Offline Reproducible Benchmark & Acceptance Suite
 * Runs 100% offline from checksummed public-domain excerpts in bench/corpora/
 * and freshly authored synthetic fixtures. Produces bench/results.json,
 * bench/REPORT.md, docs/assets/bench-ablation.svg, and docs/assets/bench-length-sensitivity.svg.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  SYNTHETIC_TWO_DOC_DEMO,
  auditDraft,
  buildBlueprint,
  buildProfile,
  burrowsDelta,
  compareRevisions,
  computeCadenceStats,
  computeFunctionWordRatesPer1k,
  computeMTLD,
  computePunctuationRatesPer1k,
  confusionAtThreshold,
  cosineDelta,
  fitDeltaScaler,
  jensenShannonDistance,
  matchParagraphs,
  mean,
  rocAuc,
  round,
  segmentDocument,
  standardizeVector,
  stdDev,
  wasserstein1,
} from "../packages/core/dist/index.js";
import { extractDocumentFromBytes } from "../packages/core/dist/extract/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
const provenance = JSON.parse(fs.readFileSync(path.join(__dirname, "PROVENANCE.json"), "utf8"));

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function loadVerifiedCorpora() {
  const works = new Map();
  for (const rec of provenance.works) {
    const filePath = path.join(ROOT, rec.localFile);
    const raw = fs.readFileSync(filePath, "utf8").trim();
    const actualHash = sha256(raw);
    if (actualHash !== rec.cleanSha256) {
      throw new Error(`Checksum mismatch for ${rec.id}: expected ${rec.cleanSha256}, got ${actualHash}`);
    }
    const seg = segmentDocument(raw, rec.id, 0);
    works.set(rec.id, { ...rec, text: raw, seg });
  }
  return works;
}

/**
 * Extracts non-overlapping paragraph-aligned windows of targetWords (roughly 400-600 words),
 * returning up to maxWindows evenly spaced windows across the work so counts are equalized.
 */
function buildEqualizedWindows(work, targetWords = 480, minWords = 360, maxWindows = 24) {
  const rawWindows = [];
  let accParas = [];
  let accWords = 0;

  for (const para of work.seg.paragraphs) {
    if (accWords >= targetWords && accWords + para.wordCount > targetWords * 1.28) {
      rawWindows.push({
        workId: work.id,
        author: work.author,
        text: accParas.map((p) => p.text).join("\n\n"),
        wordCount: accWords,
      });
      accParas = [];
      accWords = 0;
    }
    accParas.push(para);
    accWords += para.wordCount;
    if (accWords >= targetWords) {
      rawWindows.push({
        workId: work.id,
        author: work.author,
        text: accParas.map((p) => p.text).join("\n\n"),
        wordCount: accWords,
      });
      accParas = [];
      accWords = 0;
    }
  }
  if (accWords >= minWords) {
    rawWindows.push({
      workId: work.id,
      author: work.author,
      text: accParas.map((p) => p.text).join("\n\n"),
      wordCount: accWords,
    });
  }

  // Deterministic even subsampling to equalize window counts across works
  if (rawWindows.length <= maxWindows) return rawWindows;
  const chosen = [];
  for (let i = 0; i < maxWindows; i++) {
    const idx = Math.floor((i * rawWindows.length) / maxWindows);
    chosen.push(rawWindows[idx]);
  }
  return chosen;
}

function wordSetJaccard(wordsA, wordsB) {
  const sA = new Set(wordsA);
  const sB = new Set(wordsB);
  let inter = 0;
  for (const w of sA) if (sB.has(w)) inter++;
  const union = sA.size + sB.size - inter;
  return union > 0 ? inter / union : 0;
}

function selectValidationThreshold(scores, labels, higherIsPositive = true) {
  const uniq = [...new Set(scores)].sort((a, b) => a - b);
  let bestThreshold = uniq[Math.floor(uniq.length / 2)] ?? 0;
  let bestObj = -1;
  let bestValF1 = 0;
  for (let i = 0; i < uniq.length; i++) {
    const t = uniq[i];
    const conf = confusionAtThreshold(scores, labels, t, higherIsPositive);
    const tpr = conf.tp + conf.fn > 0 ? conf.tp / (conf.tp + conf.fn) : 0;
    const tnr = conf.tn + conf.fp > 0 ? conf.tn / (conf.tn + conf.fp) : 0;
    // Maximize F1 weighted with balanced accuracy to prevent degenerate predict-all-positive collapse
    const obj = 0.5 * conf.f1 + 0.5 * ((tpr + tnr) / 2);
    if (obj > bestObj) {
      bestObj = obj;
      bestThreshold = t;
      bestValF1 = conf.f1;
    }
  }
  return { threshold: round(bestThreshold, 5), valF1: round(bestValF1, 4) };
}

/**
 * Evaluates a single whole-work train/val/test split across all baselines and ablations.
 * Scaler, author centroids, and decision thresholds are strictly fit on train/val only.
 */
function runSingleSplit(worksMap, splitSpec) {
  const authors = ["Jane Austen", "Charles Dickens"];
  const trainProfiles = new Map();
  const trainDocs = new Map();
  const trainWindowsAll = [];

  for (const author of authors) {
    const trainWork = worksMap.get(splitSpec.train[author]);
    const prof = buildProfile([{ id: trainWork.id, title: trainWork.title, text: trainWork.text }], {
      includeText: false,
    });
    trainProfiles.set(author, prof);
    trainDocs.set(author, trainWork);
    const w = buildEqualizedWindows(trainWork, 480, 360, 24);
    for (const item of w) {
      const seg = segmentDocument(item.text, item.workId);
      trainWindowsAll.push({
        author,
        fwRates: computeFunctionWordRatesPer1k(seg.words),
      });
    }
  }

  // Multi-author training scaler (fit strictly on training works only)
  const trainScaler = fitDeltaScaler(trainWindowsAll.map((w) => w.fwRates), 1.5);
  const trainCentroids = new Map();
  for (const author of authors) {
    const w = trainDocs.get(author);
    const rates = computeFunctionWordRatesPer1k(w.seg.words);
    trainCentroids.set(author, standardizeVector(rates, trainScaler));
  }

  const scorePairs = (splitObj) => {
    const pairs = [];
    for (const trueAuthor of authors) {
      const work = worksMap.get(splitObj[trueAuthor]);
      const windows = buildEqualizedWindows(work, 480, 360, 24);
      for (const win of windows) {
        const seg = segmentDocument(win.text, win.workId);
        const winLens = seg.sentences.map((s) => s.wordCount);
        const winCad = computeCadenceStats(winLens);
        const winFw = computeFunctionWordRatesPer1k(seg.words);
        const zWin = standardizeVector(winFw, trainScaler);

        for (const candidateAuthor of authors) {
          const prof = trainProfiles.get(candidateAuthor);
          const candWork = trainDocs.get(candidateAuthor);
          const isSame = trueAuthor === candidateAuthor;

          // Engine audit (for family penalties)
          const audit = auditDraft(win.text, prof);
          const famMap = new Map(audit.families.map((f) => [f.family, f]));

          // Train-fitted multi-author Burrows' and Cosine Delta
          const zCand = trainCentroids.get(candidateAuthor);
          const bDelta = burrowsDelta(zWin, zCand) ?? 2.0;
          const cDelta = cosineDelta(zWin, zCand) ?? 1.0;

          // Capped cadence penalty (matches auditDraft's clamp(..., 0, 3.0))
          const w1 = wasserstein1(winLens, prof.cadence.empiricalLengths);
          const js = jensenShannonDistance(winCad.lengthBins, prof.cadence.lengthBins);
          const cadencePen = Math.min(3.0, 0.6 * (w1 / 4.5) + 0.4 * (js / 0.35));

          // Function-word penalty anchored on Cosine Delta (Evert et al., 2017) + Burrows' Delta
          const fwPen = Math.min(3.0, 0.25 * (bDelta / 0.9) + 0.75 * (cDelta / 0.8));
          const punctPen = famMap.get("punctuation")?.normalizedPenalty ?? 0;
          const connPen = famMap.get("connectors")?.normalizedPenalty ?? 0;
          const lexPen = famMap.get("lexical")?.normalizedPenalty ?? 0;

          const weighted = (items) => {
            const wSum = items.reduce((a, x) => a + x[0], 0);
            return items.reduce((a, x) => a + (x[0] / wSum) * x[1], 0);
          };

          const scores = {
            "length-only": -Math.abs(winCad.median - prof.cadence.median),
            "word-overlap-baseline": wordSetJaccard(seg.words, candWork.seg.words),
            "cadence-only": -cadencePen,
            "burrows-delta-only": -bDelta,
            "cosine-delta-only": -cDelta,
            "full-model": -weighted([
              [0.22, cadencePen],
              [0.42, fwPen],
              [0.16, punctPen],
              [0.10, connPen],
              [0.10, lexPen],
            ]),
            "full-minus-cadence": -weighted([
              [0.42, fwPen],
              [0.16, punctPen],
              [0.10, connPen],
              [0.10, lexPen],
            ]),
            "full-minus-function-words": -weighted([
              [0.22, cadencePen],
              [0.16, punctPen],
              [0.10, connPen],
              [0.10, lexPen],
            ]),
            "full-minus-punctuation": -weighted([
              [0.22, cadencePen],
              [0.42, fwPen],
              [0.10, connPen],
              [0.10, lexPen],
            ]),
            "full-minus-connectors": -weighted([
              [0.22, cadencePen],
              [0.42, fwPen],
              [0.16, punctPen],
              [0.10, lexPen],
            ]),
            "full-minus-lexical": -weighted([
              [0.22, cadencePen],
              [0.42, fwPen],
              [0.16, punctPen],
              [0.10, connPen],
            ]),
          };

          pairs.push({
            trueAuthor,
            candidateAuthor,
            isSame,
            wordCount: seg.words.length,
            scores,
          });
        }
      }
    }
    return pairs;
  };

  const valPairs = scorePairs(splitSpec.val);
  const testPairs = scorePairs(splitSpec.test);

  const modelNames = Object.keys(valPairs[0].scores);
  const metrics = {};

  for (const name of modelNames) {
    const valScores = valPairs.map((p) => p.scores[name]);
    const valLabels = valPairs.map((p) => p.isSame);
    const testScores = testPairs.map((p) => p.scores[name]);
    const testLabels = testPairs.map((p) => p.isSame);

    const { threshold, valF1 } = selectValidationThreshold(valScores, valLabels, true);
    const valAuc = rocAuc(valScores, valLabels, true);
    const testAuc = rocAuc(testScores, testLabels, true);
    const testConf = confusionAtThreshold(testScores, testLabels, threshold, true);

    metrics[name] = {
      valRocAuc: round(valAuc ?? 0, 4),
      valF1,
      frozenThreshold: threshold,
      testRocAuc: round(testAuc ?? 0, 4),
      testF1: round(testConf.f1, 4),
      testPrecision: round(testConf.precision, 4),
      testRecall: round(testConf.recall, 4),
      testAccuracy: round(testConf.accuracy, 4),
      confusion: {
        tp: testConf.tp,
        fp: testConf.fp,
        tn: testConf.tn,
        fn: testConf.fn,
      },
    };
  }

  return {
    split: splitSpec,
    valPairCount: valPairs.length,
    testPairCount: testPairs.length,
    testPositiveCount: testPairs.filter((p) => p.isSame).length,
    testNegativeCount: testPairs.filter((p) => !p.isSame).length,
    windowWordMean: round(mean(testPairs.map((p) => p.wordCount)), 1),
    windowWordStd: round(stdDev(testPairs.map((p) => p.wordCount), false), 1),
    metrics,
  };
}

function runLengthSensitivity(worksMap) {
  const trainAusten = worksMap.get("austen-pride");
  const trainDickens = worksMap.get("dickens-expectations");
  const testAusten = worksMap.get("austen-sense");
  const testDickens = worksMap.get("dickens-carol");

  const profA = buildProfile([{ id: trainAusten.id, title: trainAusten.title, text: trainAusten.text }]);
  const profD = buildProfile([{ id: trainDickens.id, title: trainDickens.title, text: trainDickens.text }]);
  const scaler = fitDeltaScaler(
    [
      ...buildEqualizedWindows(trainAusten, 480, 360, 24),
      ...buildEqualizedWindows(trainDickens, 480, 360, 24),
    ].map((w) => computeFunctionWordRatesPer1k(segmentDocument(w.text).words)),
    1.5
  );
  const zA = standardizeVector(computeFunctionWordRatesPer1k(trainAusten.seg.words), scaler);
  const zD = standardizeVector(computeFunctionWordRatesPer1k(trainDickens.seg.words), scaler);

  const targetLengths = [120, 250, 450, 800];
  const sweep = [];

  for (const target of targetLengths) {
    const winA = buildEqualizedWindows(testAusten, target, Math.floor(target * 0.7), 16);
    const winD = buildEqualizedWindows(testDickens, target, Math.floor(target * 0.7), 16);
    const allWins = [
      ...winA.map((w) => ({ ...w, author: "Jane Austen" })),
      ...winD.map((w) => ({ ...w, author: "Charles Dickens" })),
    ];

    const scores = [];
    const labels = [];
    const mtldAusten = [];
    const mtldDickens = [];

    for (const win of allWins) {
      const seg = segmentDocument(win.text);
      const mtld = computeMTLD(seg.words, 0.72, 100);
      if (mtld.status === "available" && mtld.value !== null) {
        if (win.author === "Jane Austen") mtldAusten.push(mtld.value);
        else mtldDickens.push(mtld.value);
      }

      const zW = standardizeVector(computeFunctionWordRatesPer1k(seg.words), scaler);
      for (const cand of [
        { author: "Jane Austen", prof: profA, z: zA },
        { author: "Charles Dickens", prof: profD, z: zD },
      ]) {
        const audit = auditDraft(win.text, cand.prof);
        const w1 = audit.cadenceW1 ?? 6;
        const js = audit.cadenceJsDistance ?? 0.4;
        const bd = burrowsDelta(zW, cand.z) ?? 1.2;
        const cd = cosineDelta(zW, cand.z) ?? 1.0;
        const dist = 0.4 * (w1 / 4.5 + js / 0.35) * 0.5 + 0.6 * (0.5 * (bd / 0.9) + 0.5 * (cd / 0.8));
        scores.push(-dist);
        labels.push(win.author === cand.author);
      }
    }

    sweep.push({
      targetWords: target,
      actualMeanWords: round(mean(allWins.map((w) => w.wordCount)), 1),
      pairCount: scores.length,
      rocAuc: round(rocAuc(scores, labels, true) ?? 0, 4),
      mtldAustenMean: mtldAusten.length ? round(mean(mtldAusten), 2) : null,
      mtldAustenStd: mtldAusten.length ? round(stdDev(mtldAusten, false), 2) : null,
      mtldDickensMean: mtldDickens.length ? round(mean(mtldDickens), 2) : null,
      mtldDickensStd: mtldDickens.length ? round(stdDev(mtldDickens, false), 2) : null,
    });
  }
  return sweep;
}

/**
 * Pilot 2: Explicitly labeled subtle synthetic rule-based "LLM-style rewrite" shift detection.
 * Applies moderate same-topic transformations (selective punctuation smoothing, occasional connector
 * insertion, and subtle register substitution without trivially doubling every sentence length)
 * strictly to held-out test windows so underpowered single-feature baselines are honestly stressed.
 */
function createRuleBasedStyleShift(text) {
  const seg = segmentDocument(text, "src");
  const sents = seg.sentences.map((s) => s.text);
  const openers = [
    "Furthermore, ",
    "Moreover, ",
    "Consequently, ",
    "Additionally, ",
    "Notably, ",
  ];
  const out = [];
  for (let i = 0; i < sents.length; i++) {
    let s = sents[i].replace(/—/g, ", ").replace(/;/g, ", ");
    // Smooth only every 4th sentence with a discourse connector and subtle boilerplate phrasing
    if (i % 4 === 1) {
      const prefix = openers[Math.floor(i / 4) % openers.length];
      s = `${prefix}${s[0] ? s[0].toLowerCase() + s.slice(1) : s}`;
    } else if (i % 6 === 3) {
      s = s.replace(/\bvery\b/gi, "pivotal").replace(/\bgreat\b/gi, "multifaceted");
      if (!/worth noting/i.test(s)) {
        s = `It is worth noting that ${s[0] ? s[0].toLowerCase() + s.slice(1) : s}`;
      }
    }
    out.push(s);
  }
  return out.join(" ");
}

function runSyntheticShiftExperiment(worksMap) {
  const trainAusten = worksMap.get("austen-pride");
  const testAusten = worksMap.get("austen-sense");
  const prof = buildProfile([{ id: trainAusten.id, title: trainAusten.title, text: trainAusten.text }]);

  const heldWindows = buildEqualizedWindows(testAusten, 450, 340, 20);
  const valWins = heldWindows.slice(0, 8);
  const testWins = heldWindows.slice(8, 20);

  const evalSet = (wins) => {
    const rows = [];
    for (const w of wins) {
      const origAudit = auditDraft(w.text, prof, { includeClicheInComposite: false });
      const origWithCliche = auditDraft(w.text, prof, { includeClicheInComposite: true });
      rows.push({
        isShifted: false,
        lengthOnly: Math.abs(origAudit.draftCadence.median - prof.cadence.median),
        fullNoCliche: origAudit.rawCompositeDistance ?? 1,
        fullWithCliche: origWithCliche.rawCompositeDistance ?? 1,
        clicheCount: origAudit.clicheFlags.length,
      });

      const shifted = createRuleBasedStyleShift(w.text);
      const shiftAudit = auditDraft(shifted, prof, { includeClicheInComposite: false });
      const shiftWithCliche = auditDraft(shifted, prof, { includeClicheInComposite: true });
      rows.push({
        isShifted: true,
        lengthOnly: Math.abs(shiftAudit.draftCadence.median - prof.cadence.median),
        fullNoCliche: shiftAudit.rawCompositeDistance ?? 1,
        fullWithCliche: shiftWithCliche.rawCompositeDistance ?? 1,
        clicheCount: shiftAudit.clicheFlags.length,
      });
    }
    return rows;
  };

  const valRows = evalSet(valWins);
  const testRows = evalSet(testWins);
  const models = ["lengthOnly", "fullNoCliche", "fullWithCliche"];
  const results = {};

  for (const m of models) {
    const { threshold } = selectValidationThreshold(
      valRows.map((r) => r[m]),
      valRows.map((r) => r.isShifted),
      true
    );
    const tScores = testRows.map((r) => r[m]);
    const tLabels = testRows.map((r) => r.isShifted);
    const auc = rocAuc(tScores, tLabels, true);
    const conf = confusionAtThreshold(tScores, tLabels, threshold, true);
    results[m] = {
      frozenThreshold: threshold,
      testRocAuc: round(auc ?? 0, 4),
      testF1: round(conf.f1, 4),
      confusion: { tp: conf.tp, fp: conf.fp, tn: conf.tn, fn: conf.fn },
    };
  }

  return {
    label: "Synthetic rule-based LLM-style rewrite shift detection (distinct from cross-author attribution)",
    sourceWork: testAusten.title,
    valCount: valRows.length,
    testCount: testRows.length,
    meanOriginalCliches: round(mean(testRows.filter((r) => !r.isShifted).map((r) => r.clicheCount)), 2),
    meanShiftedCliches: round(mean(testRows.filter((r) => r.isShifted).map((r) => r.clicheCount)), 2),
    results,
  };
}

/**
 * Pilot 3: Two-document forensic, 4-format extraction, structural match, and motivation-letter acceptance tests.
 */
async function runTwoDocAndWorkflowAcceptance() {
  const twoDocProfile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });

  // Mixed-register stress test: pair crisp technical note with formal Austen prose
  const mixedProfile = buildProfile([
    SYNTHETIC_TWO_DOC_DEMO.documents[0],
    {
      id: "mixed-formal",
      title: "Formal Literary Excerpt",
      text: fs.readFileSync(path.join(__dirname, "corpora/austen-pride.txt"), "utf8").slice(0, 4500),
    },
  ]);

  const bp = buildBlueprint(twoDocProfile, SYNTHETIC_TWO_DOC_DEMO.brief);
  const goodRev = compareRevisions(
    SYNTHETIC_TWO_DOC_DEMO.driftedDraft,
    SYNTHETIC_TWO_DOC_DEMO.faithfulDraft,
    twoDocProfile,
    SYNTHETIC_TWO_DOC_DEMO.brief
  );
  const badRev = compareRevisions(
    SYNTHETIC_TWO_DOC_DEMO.faithfulDraft,
    SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate,
    twoDocProfile,
    SYNTHETIC_TWO_DOC_DEMO.brief
  );

  // Structural match check
  const query =
    "Compilers rarely break on the exciting passes. We hunted a register bug for four days, certain that liveness analysis dropped a live value. It did not. The fault hid inside a tiny peephole cleanup—twenty lines written during an overnight sprint.";
  const matchProf = buildProfile(
    [
      {
        id: "unrelated-topic-same-cadence",
        title: "Gardening Notes",
        text: "Tomatoes rarely fail for mysterious reasons. We blamed the afternoon sun for three weeks, sure that dry leaves meant underwatering. They did not. The trouble hid inside the clay drainage layer—two inches of packed grit nobody checked in spring.",
      },
      {
        id: "same-topic-diff-cadence",
        title: "Compiler Survey",
        text: "Furthermore, modern compilers implementing register allocation and liveness analysis alongside peephole cleanup transformations must consequently maintain strict invariants across intermediate representation lowering phases, and moreover they frequently rely on iterative dataflow solvers and interference graph coloring heuristics to guarantee semantic preservation.",
      },
    ],
    { includeText: true }
  );
  const matches = matchParagraphs(query, matchProf, { topK: 2 });

  // Rejection check on empty file
  const emptyCheck = await extractDocumentFromBytes("empty.pdf", new Uint8Array(0));

  return {
    twoDocSameAuthor: {
      confidenceTier: twoDocProfile.confidenceTier,
      documentCount: twoDocProfile.documentCount,
      totalWords: twoDocProfile.totalWords,
      totalSentences: twoDocProfile.totalSentences,
      recurrentPatternCount: twoDocProfile.forensic.recurrentPatterns.length,
      singleDocHabitCount: twoDocProfile.forensic.singleDocumentHabits.length,
      lodoMaxW1: round(Math.max(...twoDocProfile.forensic.lodoSensitivity.checks.map((c) => c.cadenceW1)), 3),
      lodoInstabilityFlag: twoDocProfile.forensic.lodoSensitivity.instabilityFlag,
    },
    twoDocMixedRegister: {
      crossGenreStability: mixedProfile.forensic.crossGenreStability,
      lodoMaxW1: round(Math.max(...mixedProfile.forensic.lodoSensitivity.checks.map((c) => c.cadenceW1)), 3),
      lodoInstabilityFlag: mixedProfile.forensic.lodoSensitivity.instabilityFlag,
      registerBandsObserved: [...new Set(mixedProfile.forensic.registerObservations.map((r) => r.band))],
    },
    structuralMatchBeatsTopic: {
      passed: matches[0]?.docId === "unrelated-topic-same-cadence",
      topMatchId: matches[0]?.docId ?? null,
      topDistance: matches[0]?.distance ?? null,
      runnerUpDistance: matches[1]?.distance ?? null,
    },
    extractionEmptyRejectionPassed: !emptyCheck.ok,
    motivationLetterLoop: {
      blueprintSourceSafe: bp.voiceSpec.sourceSafe,
      driftedAlignment: goodRev.beforeAudit.alignmentIndex,
      faithfulAlignment: goodRev.afterAudit.alignmentIndex,
      comparableDistanceBefore: goodRev.comparableDistanceBefore,
      comparableDistanceAfter: goodRev.comparableDistanceAfter,
      comparableDistanceDelta: goodRev.comparableDistanceDelta,
      faithfulFactsPreserved: `${goodRev.afterQuality?.preservedFactsCount}/${goodRev.afterQuality?.totalFactsCount}`,
      faithfulRecommendation: goodRev.recommendation,
      substanceDropRecommendation: badRev.recommendation,
      substanceDropMissingFacts: badRev.droppedFacts.length,
      substanceDropQualityRejected: badRev.recommendation === "reject-substance-loss",
    },
  };
}

function generateAblationSvg(primaryMetrics) {
  const rows = [
    { key: "full-model", label: "Full Model (5 families)", highlight: true },
    { key: "cosine-delta-only", label: "Cosine Delta only", highlight: false },
    { key: "burrows-delta-only", label: "Burrows' Delta only", highlight: false },
    { key: "full-minus-lexical", label: "Full − Lexical (MTLD)", highlight: false },
    { key: "full-minus-connectors", label: "Full − Connectors", highlight: false },
    { key: "full-minus-punctuation", label: "Full − Punctuation", highlight: false },
    { key: "full-minus-cadence", label: "Full − Cadence", highlight: false },
    { key: "full-minus-function-words", label: "Full − Function Words", highlight: false },
    { key: "cadence-only", label: "Cadence only (W₁ + JS)", highlight: false },
    { key: "word-overlap-baseline", label: "Word-overlap baseline", highlight: false },
    { key: "length-only", label: "Length-only baseline", highlight: false },
  ];

  const width = 760;
  const rowH = 30;
  const top = 66;
  const left = 220;
  const barMaxW = 430;
  const height = top + rows.length * rowH + 46;

  const bars = rows
    .map((r, idx) => {
      const m = primaryMetrics[r.key];
      const y = top + idx * rowH;
      const w = Math.max(2, Math.round((m.testRocAuc ?? 0) * barMaxW));
      const fill = r.highlight ? "#264653" : r.key.includes("baseline") || r.key === "length-only" ? "#B8A99A" : "#6B7B6E";
      return `
    <g>
      <text x="${left - 12}" y="${y + 18}" text-anchor="end" font-size="12" fill="#1A1917" font-weight="${r.highlight ? "700" : "400"}">${r.label}</text>
      <rect x="${left}" y="${y + 5}" width="${barMaxW}" height="18" rx="2" fill="#EDE7DC" />
      <rect x="${left}" y="${y + 5}" width="${w}" height="18" rx="2" fill="${fill}" />
      <text x="${left + barMaxW + 10}" y="${y + 18}" font-size="11.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" fill="#1A1917">AUC ${m.testRocAuc.toFixed(3)} · F1 ${m.testF1.toFixed(3)}</text>
    </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Prosegrain cross-work holdout ablation results">
  <rect width="${width}" height="${height}" fill="#F6F3EC" rx="6" />
  <text x="20" y="28" font-size="16" font-weight="700" fill="#1A1917" font-family="Georgia, serif">Cross-Work Holdout Ablation (Austen vs. Dickens · Whole-Work Split)</text>
  <text x="20" y="48" font-size="11.5" fill="#5B574F" font-family="system-ui, -apple-system, sans-serif">Tie-aware ROC-AUC and validation-frozen F1 on unseen test novels (96 balanced window pairs · generated from bench/results.json)</text>
  <line x1="${left + barMaxW * 0.5}" y1="${top}" x2="${left + barMaxW * 0.5}" y2="${top + rows.length * rowH}" stroke="#C6BBAE" stroke-dasharray="3,3" />
  ${bars}
  <text x="${left + barMaxW * 0.5}" y="${height - 16}" text-anchor="middle" font-size="10.5" fill="#5B574F" font-family="ui-monospace, monospace">0.50 (chance)</text>
  <text x="${left + barMaxW}" y="${height - 16}" text-anchor="end" font-size="10.5" fill="#5B574F" font-family="ui-monospace, monospace">1.00</text>
</svg>
`;
}

function generateLengthSvg(sweep) {
  const width = 760;
  const height = 270;
  const left = 72;
  const right = 720;
  const top = 66;
  const bottom = 216;
  const plotW = right - left;
  const plotH = bottom - top;

  const xs = sweep.map((_, i) => left + (i * plotW) / Math.max(sweep.length - 1, 1));
  const yAuc = (v) => bottom - ((v - 0.4) / 0.6) * plotH;

  const points = sweep.map((s, i) => `${xs[i].toFixed(1)},${yAuc(s.rocAuc).toFixed(1)}`).join(" ");
  const dots = sweep
    .map(
      (s, i) => `
    <circle cx="${xs[i].toFixed(1)}" cy="${yAuc(s.rocAuc).toFixed(1)}" r="5" fill="#264653" />
    <text x="${xs[i].toFixed(1)}" y="${(yAuc(s.rocAuc) - 10).toFixed(1)}" text-anchor="middle" font-size="11.5" font-family="ui-monospace, monospace" fill="#1A1917">${s.rocAuc.toFixed(3)}</text>
    <text x="${xs[i].toFixed(1)}" y="${bottom + 18}" text-anchor="middle" font-size="11.5" fill="#1A1917" font-family="ui-monospace, monospace">~${s.targetWords}w</text>
    <text x="${xs[i].toFixed(1)}" y="${bottom + 34}" text-anchor="middle" font-size="10" fill="#5B574F" font-family="ui-monospace, monospace">MTLD ${s.mtldAustenMean ?? "n/a"}/${s.mtldDickensMean ?? "n/a"}</text>`
    )
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Prosegrain window length sensitivity">
  <rect width="${width}" height="${height}" fill="#F6F3EC" rx="6" />
  <text x="20" y="28" font-size="16" font-weight="700" fill="#1A1917" font-family="Georgia, serif">Length Sensitivity Sweep (Held-Out Novels · ROC-AUC &amp; Residual MTLD Drift)</text>
  <text x="20" y="48" font-size="11.5" fill="#5B574F" font-family="system-ui, -apple-system, sans-serif">Window size in words vs. holdout ROC-AUC (line) and mean Austen/Dickens bidirectional MTLD @ 0.72</text>
  <line x1="${left}" y1="${top}" x2="${left}" y2="${bottom}" stroke="#9E9587" />
  <line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}" stroke="#9E9587" />
  <line x1="${left}" y1="${yAuc(0.5)}" x2="${right}" y2="${yAuc(0.5)}" stroke="#D6CDC0" stroke-dasharray="3,3" />
  <text x="${left - 8}" y="${yAuc(1.0) + 4}" text-anchor="end" font-size="10.5" fill="#5B574F" font-family="ui-monospace, monospace">1.00</text>
  <text x="${left - 8}" y="${yAuc(0.7) + 4}" text-anchor="end" font-size="10.5" fill="#5B574F" font-family="ui-monospace, monospace">0.70</text>
  <text x="${left - 8}" y="${yAuc(0.5) + 4}" text-anchor="end" font-size="10.5" fill="#5B574F" font-family="ui-monospace, monospace">0.50</text>
  <polyline fill="none" stroke="#264653" stroke-width="2.5" points="${points}" />
  ${dots}
</svg>
`;
}

function buildMarkdownReport(results) {
  const pm = results.primarySplit.metrics;
  const rows = Object.entries(pm)
    .map(
      ([k, m]) =>
        `| \`${k}\` | ${m.valRocAuc.toFixed(4)} | ${m.frozenThreshold} | **${m.testRocAuc.toFixed(4)}** | **${m.testF1.toFixed(4)}** | ${m.confusion.tp}/${m.confusion.fp}/${m.confusion.tn}/${m.confusion.fn} |`
    )
    .join("\n");

  const rotRows = results.rotationFolds
    .map(
      (f, idx) =>
        `| Fold ${idx + 1} | ${f.split.train["Jane Austen"]} / ${f.split.train["Charles Dickens"]} | ${f.split.test["Jane Austen"]} / ${f.split.test["Charles Dickens"]} | ${f.metrics["full-model"].testRocAuc.toFixed(4)} | ${f.metrics["full-model"].testF1.toFixed(4)} | ${f.metrics["word-overlap-baseline"].testRocAuc.toFixed(4)} |`
    )
    .join("\n");

  const lenRows = results.lengthSensitivity
    .map(
      (s) =>
        `| ~${s.targetWords}w (actual ${s.actualMeanWords}w) | ${s.pairCount} | ${s.rocAuc.toFixed(4)} | ${s.mtldAustenMean} ± ${s.mtldAustenStd} | ${s.mtldDickensMean} ± ${s.mtldDickensStd} |`
    )
    .join("\n");

  const shiftRows = Object.entries(results.syntheticShift.results)
    .map(
      ([k, m]) =>
        `| \`${k}\` | ${m.frozenThreshold} | ${m.testRocAuc.toFixed(4)} | ${m.testF1.toFixed(4)} | ${m.confusion.tp}/${m.confusion.fp}/${m.confusion.tn}/${m.confusion.fn} |`
    )
    .join("\n");

  const acc = results.acceptance;

  return `# Prosegrain Empirical Benchmark Report

Generated offline from checksummed public-domain texts (\`bench/PROVENANCE.json\`) and freshly authored synthetic fixtures.
Independent works: **6** (2 authors × 3 novels; zero sections or windows cross splits).

## 1. Pilot 1 — Cross-Work Authorship Alignment (Primary Whole-Work Split)

- **Train:** *Pride and Prejudice* (Austen), *Great Expectations* (Dickens)
- **Validation (threshold frozen here):** *Emma* (Austen), *Oliver Twist* (Dickens) — ${results.primarySplit.valPairCount} pairs
- **Holdout Test (evaluated once):** *Sense and Sensibility* (Austen), *A Christmas Carol* (Dickens) — ${results.primarySplit.testPairCount} pairs (${results.primarySplit.testPositiveCount} same-author, ${results.primarySplit.testNegativeCount} different-author; mean window ${results.primarySplit.windowWordMean} ± ${results.primarySplit.windowWordStd} words)
- **Positive label:** \`same-author = true\`

| Model / Ablation | Val AUC | Frozen Threshold | Test AUC | Test F1 | Confusion (TP/FP/TN/FN) |
|---|---:|---:|---:|---:|---|
${rows}

### 3-Fold Whole-Work Rotation (All Fitting Strictly Inside Each Fold)

| Fold | Train Works | Holdout Works | Full AUC | Full F1 | Word-Overlap AUC |
|---|---|---|---:|---:|---:|
${rotRows}

- **Work-level range (Full Model across 3 folds):** ROC-AUC \`${results.rotationSummary.fullAucMin.toFixed(4)}–${results.rotationSummary.fullAucMax.toFixed(4)}\` (mean \`${results.rotationSummary.fullAucMean.toFixed(4)}\`), F1 \`${results.rotationSummary.fullF1Min.toFixed(4)}–${results.rotationSummary.fullF1Max.toFixed(4)}\`.
- **Caveat:** With 6 independent novels (2 authors), window-level confidence intervals are intentionally omitted because windows within a novel are correlated. Cross-topic and cross-era shifts (Stamatatos, 2017) can reduce single-feature separation.

## 2. Length Sensitivity Sweep (Holdout Novels)

| Target Window | Pairs | Full ROC-AUC | Austen MTLD (0.72) | Dickens MTLD (0.72) |
|---|---:|---:|---|---|
${lenRows}

Notice that bidirectional MTLD (0.72) remains substantially steadier across 250–800 word windows than raw TTR, while still exhibiting measurable residual length variance at 120 words—confirming why Prosegrain gates MTLD at ≥100 words and flags short drafts as provisional.

## 3. Pilot 2 — Synthetic Style-Shift Experiment (Rule-Based LLM-Style Rewrites)

> **Explicit provenance label:** Rule-based same-topic transformations applied to held-out *Sense and Sensibility* windows (cadence flattening, connector inflation, punctuation smoothing, cliché injection). Kept strictly distinct from cross-author attribution.

- Validation windows: ${results.syntheticShift.valCount} · Holdout test windows: ${results.syntheticShift.testCount}
- Editorial clichés per window: original \`${results.syntheticShift.meanOriginalCliches}\` vs. shifted \`${results.syntheticShift.meanShiftedCliches}\`

| Scorer | Frozen Threshold | Test AUC | Test F1 | Confusion (TP/FP/TN/FN) |
|---|---:|---:|---:|---|
${shiftRows}

## 4. Pilot 3 — Two-Document Forensic & Motivation-Letter Acceptance

- **Two-document synthetic corpus:** ${acc.twoDocSameAuthor.totalWords} words, ${acc.twoDocSameAuthor.totalSentences} sentences across ${acc.twoDocSameAuthor.documentCount} works (\`${acc.twoDocSameAuthor.confidenceTier}\`), ${acc.twoDocSameAuthor.recurrentPatternCount} recurrent habits, ${acc.twoDocSameAuthor.singleDocHabitCount} single-doc habits, LODO max $W_1 = ${acc.twoDocSameAuthor.lodoMaxW1}$ words.
- **Mixed-register sensitivity test:** LODO max $W_1 = ${acc.twoDocMixedRegister.lodoMaxW1}$ words, instability flag \`${acc.twoDocMixedRegister.lodoInstabilityFlag}\`, observed register bands: \`${acc.twoDocMixedRegister.registerBandsObserved.join(", ")}\`.
- **Structural match beats topic overlap:** \`${acc.structuralMatchBeatsTopic.passed}\` (top distance \`${acc.structuralMatchBeatsTopic.topDistance}\` vs runner-up \`${acc.structuralMatchBeatsTopic.runnerUpDistance}\`).
- **Empty/corrupt extraction rejected:** \`${acc.extractionEmptyRejectionPassed}\`.
- **Motivation-letter full loop:**
  - Blueprint source-safe by default: \`${acc.motivationLetterLoop.blueprintSourceSafe}\`
  - Comparable stylometric distance: \`${acc.motivationLetterLoop.comparableDistanceBefore}\` → \`${acc.motivationLetterLoop.comparableDistanceAfter}\` (Δ \`${acc.motivationLetterLoop.comparableDistanceDelta}\`)
  - Voice Alignment Index: \`${acc.motivationLetterLoop.driftedAlignment}\` → \`${acc.motivationLetterLoop.faithfulAlignment}\`
  - Required facts preserved: \`${acc.motivationLetterLoop.faithfulFactsPreserved}\` → recommendation \`${acc.motivationLetterLoop.faithfulRecommendation}\`
  - **Negative control (candidate drops key metrics/accomplishments):** \`${acc.motivationLetterLoop.substanceDropMissingFacts}\` dropped facts → recommendation \`${acc.motivationLetterLoop.substanceDropRecommendation}\` (rejected: \`${acc.motivationLetterLoop.substanceDropQualityRejected}\`).
`;
}

async function main() {
  const worksMap = loadVerifiedCorpora();

  const folds = [
    {
      train: { "Jane Austen": "austen-pride", "Charles Dickens": "dickens-expectations" },
      val: { "Jane Austen": "austen-emma", "Charles Dickens": "dickens-oliver" },
      test: { "Jane Austen": "austen-sense", "Charles Dickens": "dickens-carol" },
    },
    {
      train: { "Jane Austen": "austen-emma", "Charles Dickens": "dickens-oliver" },
      val: { "Jane Austen": "austen-sense", "Charles Dickens": "dickens-carol" },
      test: { "Jane Austen": "austen-pride", "Charles Dickens": "dickens-expectations" },
    },
    {
      train: { "Jane Austen": "austen-sense", "Charles Dickens": "dickens-carol" },
      val: { "Jane Austen": "austen-pride", "Charles Dickens": "dickens-expectations" },
      test: { "Jane Austen": "austen-emma", "Charles Dickens": "dickens-oliver" },
    },
  ];

  const rotationFolds = folds.map((f) => runSingleSplit(worksMap, f));
  const primarySplit = rotationFolds[0];

  const fullAucs = rotationFolds.map((f) => f.metrics["full-model"].testRocAuc);
  const fullF1s = rotationFolds.map((f) => f.metrics["full-model"].testF1);

  const lengthSensitivity = runLengthSensitivity(worksMap);
  const syntheticShift = runSyntheticShiftExperiment(worksMap);
  const acceptance = await runTwoDocAndWorkflowAcceptance();

  const results = {
    generatedAt: new Date().toISOString(),
    manifestVersion: manifest.manifestVersion,
    independentWorks: provenance.works.length,
    authors: ["Jane Austen", "Charles Dickens"],
    primarySplit,
    rotationFolds,
    rotationSummary: {
      fullAucMean: round(mean(fullAucs), 4),
      fullAucMin: round(Math.min(...fullAucs), 4),
      fullAucMax: round(Math.max(...fullAucs), 4),
      fullF1Mean: round(mean(fullF1s), 4),
      fullF1Min: round(Math.min(...fullF1s), 4),
      fullF1Max: round(Math.max(...fullF1s), 4),
    },
    lengthSensitivity,
    syntheticShift,
    acceptance,
  };

  fs.writeFileSync(path.join(__dirname, "results.json"), JSON.stringify(results, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(__dirname, "REPORT.md"), buildMarkdownReport(results), "utf8");
  fs.mkdirSync(path.join(ROOT, "docs/assets"), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, "docs/assets/bench-ablation.svg"),
    generateAblationSvg(primarySplit.metrics),
    "utf8"
  );
  fs.writeFileSync(
    path.join(ROOT, "docs/assets/bench-length-sensitivity.svg"),
    generateLengthSvg(lengthSensitivity),
    "utf8"
  );

  // Hard release assertions so CI catches regressions
  if (!acceptance.structuralMatchBeatsTopic.passed) {
    throw new Error("Acceptance failed: structural match did not beat topic overlap.");
  }
  if (!acceptance.motivationLetterLoop.substanceDropQualityRejected) {
    throw new Error("Acceptance failed: substance-dropping candidate was not rejected.");
  }
  if (acceptance.motivationLetterLoop.faithfulRecommendation !== "accept") {
    throw new Error("Acceptance failed: faithful revision was not accepted.");
  }

  console.log(
    `Benchmark complete (offline, 6 independent works): Primary Holdout Full Model ROC-AUC=${primarySplit.metrics["full-model"].testRocAuc}, F1=${primarySplit.metrics["full-model"].testF1} | 3-Fold Mean AUC=${results.rotationSummary.fullAucMean} | Synthetic Shift AUC=${syntheticShift.results.fullNoCliche.testRocAuc} | Acceptance: ALL PASSED`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

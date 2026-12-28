import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SYNTHETIC_TWO_DOC_DEMO,
  applySpanPatches,
  auditDraft,
  buildBlueprint,
  buildProfile,
  buildRefinementPlan,
  buildRewritePrompt,
  burrowsDelta,
  burstinessIndex,
  coefficientOfVariation,
  compareRevisions,
  computeMTLD,
  cosineDelta,
  detectDraftPurpose,
  diffEdits,
  evaluateQualityGate,
  exportVoiceSpec,
  extractDraftInvariants,
  jensenShannonDistance,
  jensenShannonDivergence,
  matchParagraphs,
  rocAuc,
  runBoundedRefinement,
  sanitizeRewriteOutput,
  segmentDocument,
  toSourceSafeProfile,
  updateFeedbackProfile,
  validateProfile,
  verifyRewriteCandidate,
  wasserstein1,
} from "./index.js";
import { extractDocumentFromBytes } from "./extract/index.js";

/** Builds a minimal valid uncompressed ZIP (stored method 0) for creating a real .docx buffer in tests. */
function buildMinimalDocxBytes(paragraphs: string[]): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const escapeXml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.map((p) => `<w:p><w:r><w:t>${escapeXml(p)}</w:t></w:r></w:p>`).join("\n    ")}
  </w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const enc = new TextEncoder();
  const entries = [
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "word/document.xml", data: enc.encode(docXml) },
  ];

  const chunks: Uint8Array[] = [];
  const centralDir: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const crc = crc32(entry.data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(14, crc, true);
    lv.setUint32(18, entry.data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    chunks.push(localHeader, entry.data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, entry.data.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    centralDir.push(cd);

    offset += localHeader.length + entry.data.length;
  }

  const cdSize = centralDir.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of [...chunks, ...centralDir, eocd]) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** Builds a minimal valid single-page text PDF 1.4 buffer for testing local PDF.js extraction. */
function buildMinimalPdfBytes(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const streamLines = ["BT", "/F1 12 Tf", "50 740 Td", "16 TL"];
  lines.forEach((line, idx) => {
    streamLines.push(idx === 0 ? `(${esc(line)}) Tj` : `T* (${esc(line)}) Tj`);
  });
  streamLines.push("ET");
  const stream = streamLines.join("\n");

  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    `5 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + "\n";
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

describe("analytical statistics", () => {
  it("computes exact 1D Wasserstein-1 distance", () => {
    assert.ok(Math.abs(wasserstein1([0, 1, 3], [5, 6, 8]) - 5.0) < 1e-12);
    assert.ok(Math.abs(wasserstein1([1, 2, 3], [1, 2, 3]) - 0.0) < 1e-12);
    assert.ok(Math.abs(wasserstein1([0, 1], [0, 0, 1, 1]) - 0.0) < 1e-12);
    assert.ok(Math.abs(wasserstein1([10, 20], [15, 25]) - 5.0) < 1e-12);
  });

  it("computes exact base-2 Jensen-Shannon divergence and distance with zero handling", () => {
    assert.equal(jensenShannonDivergence([0.5, 0.5], [0.5, 0.5]), 0);
    assert.ok(Math.abs(jensenShannonDivergence([1, 0], [0, 1]) - 1.0) < 1e-12);
    assert.ok(Math.abs(jensenShannonDistance([1, 0], [0, 1]) - 1.0) < 1e-12);
    // Known value for [0.5, 0.5] vs [1, 0]: m = [0.75, 0.25], JSD = 0.5*(0.5*log2(2/3)+0.5*log2(2)) + 0.5*(1*log2(4/3)) = 0.31127812445913283
    const jsd = jensenShannonDivergence([0.5, 0.5], [1, 0]);
    assert.ok(Math.abs(jsd - 0.31127812445913283) < 1e-12);
  });

  it("handles MTLD edge cases: min token gate, zero effective factors, and bidirectional averaging", () => {
    const shortRes = computeMTLD(["the", "cat", "sat"], 0.72, 100);
    assert.equal(shortRes.status, "unavailable");

    // 105 all-unique tokens => TTR stays 1.0 => partial factor = 0 => zero effective factors => unavailable
    const allUnique = Array.from({ length: 105 }, (_, i) => `word${i}`);
    const uniqueRes = computeMTLD(allUnique, 0.72, 100);
    assert.equal(uniqueRes.status, "unavailable");

    // Repeating vocabulary -> finite bidirectional MTLD
    const repeated = Array.from({ length: 160 }, (_, i) => `tok${i % 12}`);
    const repRes = computeMTLD(repeated, 0.72, 100);
    assert.equal(repRes.status, "available");
    assert.ok(repRes.value !== null && repRes.value > 10 && repRes.value < 30);
  });

  it("computes Burrows' Delta, Cosine Delta (including zero-vector unavailable), and tie-aware ROC-AUC", () => {
    assert.ok(Math.abs((burrowsDelta([1, -1, 2], [0, 1, 2]) ?? 0) - 1.0) < 1e-12);
    assert.equal(cosineDelta([0, 0, 0], [1, 2, 3]), null);
    assert.ok(Math.abs((cosineDelta([1, 0], [0, 1]) ?? 0) - 1.0) < 1e-12);
    assert.ok(Math.abs((cosineDelta([1, 2], [2, 4]) ?? 0) - 0.0) < 1e-12);

    assert.equal(rocAuc([0.9, 0.8, 0.2, 0.1], [true, true, false, false]), 1.0);
    assert.equal(rocAuc([0.5, 0.5, 0.5, 0.5], [true, true, false, false]), 0.5);
    assert.equal(rocAuc([0.9, 0.5, 0.5, 0.1], [true, true, false, false]), 0.875);
    assert.ok(burstinessIndex([10, 10, 10]) === -1);
    assert.equal(coefficientOfVariation([10, 10, 10]), 0);
  });
});

describe("deterministic segmenter & UTF-16 spans", () => {
  it("preserves exact UTF-16 spans across CRLF, emoji surrogate pairs, abbreviations, decimals, dialogue, and fenced code", () => {
    const sample =
      "# Title Heading\r\n\r\n" +
      "Dr. Vance tested v1.4 at 3.14 ms (e.g. cold cache) 🚀.\r\n" +
      "\"Wait!\" she said. Exactly.\r\n\r\n" +
      "```ts\r\nconst ignored = 123;\r\n```\r\n\r\n" +
      "Final sentence stays exact—even with Unicode café and contractions like don't.";

    const seg = segmentDocument(sample, "span-test");
    assert.equal(seg.sentences.length, 4);
    for (const s of seg.sentences) {
      assert.equal(sample.slice(s.start, s.end), s.text, `UTF-16 slice mismatch for sentence ${s.index}`);
    }
    assert.ok(seg.sentences[0]!.text.includes("3.14 ms"));
    assert.ok(seg.sentences[1]!.text.includes('"Wait!" she said.'));
    assert.equal(seg.sentences[2]!.text, "Exactly.");
    assert.ok(!seg.words.includes("const"));
  });

  it("handles empty and punctuation-only inputs cleanly", () => {
    const empty = segmentDocument("   \n\n  ");
    assert.equal(empty.sentences.length, 0);
    assert.ok(empty.warnings.length > 0);

    const punctOnly = segmentDocument("!!! ??? --- ...");
    assert.equal(punctOnly.sentences.length, 0);
  });
});

describe("two-document forensic profile, structural match, diff & motivation-letter workflow", () => {
  it("builds a two-document forensic profile with LODO sensitivity and source-safe export", () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: false });
    assert.equal(profile.documentCount, 2);
    assert.equal(profile.confidenceTier, "two-document-forensic");
    assert.equal(profile.sourceSafe, true);
    assert.equal(profile.forensic.lodoSensitivity.status, "available");
    assert.equal(profile.forensic.lodoSensitivity.checks.length, 2);
    assert.ok(profile.exemplars.length >= 2);
    assert.ok(profile.exemplars.every((e) => e.text === undefined));

    const safe = toSourceSafeProfile(profile);
    const validated = validateProfile(JSON.parse(JSON.stringify(safe)));
    assert.equal(validated.ok, true);
  });

  it("ranks a structurally similar paragraph on another topic above a same-topic paragraph with mismatched cadence", () => {
    const query =
      "Compilers rarely break on the exciting passes. We hunted a register bug for four days, certain that liveness analysis dropped a live value. It did not. The fault hid inside a tiny peephole cleanup—twenty lines written during an overnight sprint.";

    const docs = [
      {
        id: "cand-structure",
        title: "Gardening Notes",
        text: "Tomatoes rarely fail for mysterious reasons. We blamed the afternoon sun for three weeks, sure that dry leaves meant underwatering. They did not. The trouble hid inside the clay drainage layer—two inches of packed grit nobody checked in spring.",
      },
      {
        id: "cand-topic",
        title: "Compiler Survey",
        text: "Furthermore, modern compilers implementing register allocation and liveness analysis alongside peephole cleanup transformations must consequently maintain strict invariants across intermediate representation lowering phases, and moreover they frequently rely on iterative dataflow solvers, interference graph coloring heuristics, and extensive verification suites in order to guarantee semantic preservation under aggressive optimization pipelines.",
      },
    ];

    const prof = buildProfile(docs, { includeText: true });
    const matches = matchParagraphs(query, prof, { topK: 2 });
    assert.equal(matches.length, 2);
    assert.equal(matches[0]!.docId, "cand-structure", "Structural match on unrelated topic must beat same-topic mismatched cadence");
    assert.equal(matches[0]!.reasons.length, 2);
  });

  it("executes the full motivation-letter loop and rejects a candidate that drops required facts", () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });
    const brief = SYNTHETIC_TWO_DOC_DEMO.brief;

    const bp = buildBlueprint(profile, brief);
    assert.ok(bp.markdown.includes("Open Distributed Systems Fellowship"));
    assert.ok(bp.voiceSpec.sourceSafe, "Voice Spec excludes raw text by default");

    const plan = buildRefinementPlan(SYNTHETIC_TWO_DOC_DEMO.driftedDraft, profile, brief);
    assert.ok(plan.instructions.length > 0);
    assert.ok(plan.audit.clicheFlags.length >= 5);

    const goodCmp = compareRevisions(
      SYNTHETIC_TWO_DOC_DEMO.driftedDraft,
      SYNTHETIC_TWO_DOC_DEMO.faithfulDraft,
      profile,
      brief
    );
    assert.equal(goodCmp.afterQuality?.automatedStatus, "pass");
    assert.equal(goodCmp.droppedFacts.length, 0);
    assert.ok(
      goodCmp.comparableDistanceDelta !== null && goodCmp.comparableDistanceDelta < 0,
      `Expected lower comparable distance after revision (got ${goodCmp.comparableDistanceDelta})`
    );
    assert.equal(goodCmp.recommendation, "accept");

    // Negative control: candidate drops metrics (78%, 4.2x, 64, 6%, six/two) -> MUST be rejected!
    const badCmp = compareRevisions(
      SYNTHETIC_TWO_DOC_DEMO.faithfulDraft,
      SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate,
      profile,
      brief
    );
    assert.equal(badCmp.recommendation, "reject-substance-loss");
    assert.ok(badCmp.droppedFacts.length >= 3);

    // Quality gate standalone check
    const qg = evaluateQualityGate(SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate, brief);
    assert.equal(qg.automatedStatus, "fail");
  });

  it("updates source-safe feedback profile only after confirmed non-duplicate edits and applies shrinkage", () => {
    const d1 = diffEdits(SYNTHETIC_TWO_DOC_DEMO.driftedDraft, SYNTHETIC_TWO_DOC_DEMO.faithfulDraft);
    const skippedFact = updateFeedbackProfile(null, d1, { confirmStyleOnly: false });
    assert.equal(skippedFact.recorded, false);

    const r1 = updateFeedbackProfile(null, d1, { confirmStyleOnly: true });
    assert.equal(r1.recorded, true);
    assert.equal(r1.profile.sampleCount, 1);
    assert.equal(r1.profile.shrunkAdjustments.meanSentenceLenDelta, 0, "Below minSamplesToApply=3");

    // Duplicate must be skipped
    const dup = updateFeedbackProfile(r1.profile, d1, { confirmStyleOnly: true });
    assert.equal(dup.recorded, false);

    // Add 2 more distinct edits -> activates n/(n+k) shrinkage
    const d2 = diffEdits(
      "This is a very long opening sentence with many extra clauses, fillers, and transitions that keep stretching across the page.",
      "Short opening. Clear second point."
    );
    const d3 = diffEdits(
      "Furthermore, another lengthy sentence continues piling up subordinate clauses and connectors without pausing for breath anywhere.",
      "Another brief point. Direct phrasing works better."
    );
    const r2 = updateFeedbackProfile(r1.profile, d2, { confirmStyleOnly: true });
    const r3 = updateFeedbackProfile(r2.profile, d3, { confirmStyleOnly: true });
    assert.equal(r3.profile.sampleCount, 3);
    assert.ok(r3.profile.shrunkAdjustments.meanSentenceLenDelta < 0);

    const spec = exportVoiceSpec(buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents));
    assert.ok(!spec.markdown.toLowerCase().includes("evade"));
  });
});

describe("four-format local document extraction (.txt, .md, .docx, .pdf)", () => {
  it("extracts text cleanly from .txt, .md, .docx, and text-based .pdf and rejects unsupported/empty files", async () => {
    const enc = new TextEncoder();

    const txtRes = await extractDocumentFromBytes("sample.txt", enc.encode("Hello world. Second sentence here."));
    assert.equal(txtRes.ok, true);
    if (txtRes.ok) assert.equal(txtRes.format, "txt");

    const mdRes = await extractDocumentFromBytes("notes.md", enc.encode("# Header\n\nBody prose paragraph with detail."));
    assert.equal(mdRes.ok, true);
    if (mdRes.ok) assert.equal(mdRes.format, "md");

    const docxBytes = buildMinimalDocxBytes([
      "First paragraph inside a real OOXML Word document.",
      "Second paragraph confirms clean multi-paragraph raw text extraction without HTML.",
    ]);
    const docxRes = await extractDocumentFromBytes("essay.docx", docxBytes);
    assert.equal(docxRes.ok, true);
    if (docxRes.ok) {
      assert.equal(docxRes.format, "docx");
      assert.ok(docxRes.text.includes("OOXML Word document"));
      assert.ok(docxRes.text.includes("multi-paragraph raw text extraction"));
    }

    const pdfBytes = buildMinimalPdfBytes([
      "First line of a local text-based PDF document for Prosegrain.",
      "Second line verifies deterministic PDF.js extraction without any network call.",
    ]);
    const pdfRes = await extractDocumentFromBytes("paper.pdf", pdfBytes);
    assert.equal(pdfRes.ok, true);
    if (pdfRes.ok) {
      assert.equal(pdfRes.format, "pdf");
      assert.equal(pdfRes.pageCount, 1);
      assert.ok(pdfRes.text.includes("local text-based PDF"));
    }

    const badExt = await extractDocumentFromBytes("image.png", new Uint8Array([1, 2, 3]));
    assert.equal(badExt.ok, false);

    const emptyTxt = await extractDocumentFromBytes("empty.txt", new Uint8Array(0));
    assert.equal(emptyTxt.ok, false);
  });
});

describe("bounded refinement runner (verified mock automation)", () => {
  it("accepts faithful span-addressed patches and records full voice + quality history", async () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });
    const mockFaithfulGenerator = {
      name: "deterministic-faithful-mock",
      verificationStatus: "verified-mock" as const,
      proposePatches(ctx: { iteration: number; currentDraft: string }) {
        if (ctx.iteration > 1) return [];
        return [
          {
            start: 0,
            end: ctx.currentDraft.length,
            expectedPriorText: ctx.currentDraft,
            replacementText: SYNTHETIC_TWO_DOC_DEMO.faithfulDraft,
            reason: "Replace drifted phrasing while preserving all 5 required facts.",
          },
        ];
      },
    };

    const res = await runBoundedRefinement(
      SYNTHETIC_TWO_DOC_DEMO.driftedDraft,
      profile,
      SYNTHETIC_TWO_DOC_DEMO.brief,
      mockFaithfulGenerator,
      { maxIterations: 3 }
    );

    assert.equal(res.generatorVerificationStatus, "verified-mock");
    assert.equal(res.acceptedIterations, 1);
    assert.equal(res.finalDraft, SYNTHETIC_TWO_DOC_DEMO.faithfulDraft);
    assert.equal(res.history[0]?.decision, "accepted");
    assert.equal(res.finalQualityGate.automatedStatus, "pass");
    assert.ok((res.finalAudit.alignmentIndex ?? 0) > (res.initialAudit.alignmentIndex ?? 0));
  });

  it("reverts and halts when a candidate drops required facts even if style improves", async () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });
    const adversarialSubstanceDropMock = {
      name: "adversarial-fact-drop-mock",
      verificationStatus: "verified-mock" as const,
      proposePatches(ctx: { currentDraft: string }) {
        return [
          {
            start: 0,
            end: ctx.currentDraft.length,
            expectedPriorText: ctx.currentDraft,
            replacementText: SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate,
            reason: "Shorten draft by deleting metrics.",
          },
        ];
      },
    };

    const res = await runBoundedRefinement(
      SYNTHETIC_TWO_DOC_DEMO.driftedDraft,
      profile,
      SYNTHETIC_TWO_DOC_DEMO.brief,
      adversarialSubstanceDropMock,
      { maxIterations: 3 }
    );

    assert.equal(res.acceptedIterations, 0);
    assert.equal(res.stoppedReason, "reverted-substance-loss");
    assert.equal(res.finalDraft, SYNTHETIC_TWO_DOC_DEMO.driftedDraft);
    assert.equal(res.history[0]?.decision, "reverted-substance-loss");
  });

  it("fails closed on mismatched prior text or overlapping spans without mutating draft", async () => {
    const sample = "Alpha sentence. Beta sentence.";
    const mismatch = applySpanPatches(sample, [
      { start: 0, end: 5, expectedPriorText: "WRONG", replacementText: "Gamma" },
    ]);
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.patchedText, sample);

    const overlap = applySpanPatches(sample, [
      { start: 0, end: 10, expectedPriorText: sample.slice(0, 10), replacementText: "X" },
      { start: 5, end: 15, expectedPriorText: sample.slice(5, 15), replacementText: "Y" },
    ]);
    assert.equal(overlap.ok, false);
    assert.equal(overlap.patchedText, sample);

    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: false });
    const staleSpanMock = {
      name: "stale-span-mock",
      verificationStatus: "verified-mock" as const,
      proposePatches() {
        return [{ start: 0, end: 12, expectedPriorText: "STALE_TEXT!!", replacementText: "Updated" }];
      },
    };
    const res = await runBoundedRefinement(
      SYNTHETIC_TWO_DOC_DEMO.driftedDraft,
      profile,
      SYNTHETIC_TWO_DOC_DEMO.brief,
      staleSpanMock
    );
    assert.equal(res.acceptedIterations, 0);
    assert.equal(res.stoppedReason, "invalid-span-patch");
    assert.equal(res.finalDraft, SYNTHETIC_TWO_DOC_DEMO.driftedDraft);
  });
});

describe("robustness perturbations & language/length limits", () => {
  it("keeps audit scores invariant under CRLF vs LF and smart-quote vs straight-quote formatting", () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: false });
    const baseDraft = SYNTHETIC_TWO_DOC_DEMO.faithfulDraft;
    const crlfSmartDraft = baseDraft
      .replace(/\n/g, "\r\n")
      .replace(/'/g, "\u2019")
      .replace(/"([^"]*)"/g, "\u201c$1\u201d");

    const a1 = auditDraft(baseDraft, profile);
    const a2 = auditDraft(crlfSmartDraft, profile);

    assert.equal(a1.alignmentIndex, a2.alignmentIndex);
    assert.equal(a1.rawCompositeDistance, a2.rawCompositeDistance);
    assert.equal(a1.cadenceW1, a2.cadenceW1);
    assert.equal(a1.sentences.length, a2.sentences.length);
  });

  it("gates tiny/short drafts (<100w) and degrades honestly on non-English / non-Latin input", () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: false });

    const tinyReport = auditDraft("Short note only. Too brief for lexical diversity.", profile);
    assert.equal(tinyReport.draftMtld.status, "unavailable");
    assert.equal(tinyReport.alignmentStatus, "unavailable");
    assert.equal(tinyReport.alignmentIndex, null);

    const shortReport = auditDraft(
      "We measured write latency across four runs on a small laptop. Every trial logged raw per-second buckets instead of smoothed averages. The first two runs stayed below forty milliseconds, while the third run stalled briefly during background compaction. That single spike exposed the lock wait immediately without extra instrumentation.",
      profile
    );
    assert.equal(shortReport.draftMtld.status, "unavailable");
    assert.equal(shortReport.alignmentStatus, "provisional");

    const nonLatinReport = auditDraft(
      "이 문장은 영어 산문 모델의 적용 범위를 벗어난 한국어 테스트 문장입니다. 스타일 분석기는 영어가 아닌 입력에 대해 과신된 점수를 출력해서는 안 됩니다.",
      profile
    );
    assert.equal(nonLatinReport.draftMtld.status, "unavailable");
    assert.notEqual(nonLatinReport.alignmentStatus, "calibrated");
  });
});

describe("voice-guided rewrite prompt & substance-preserving verification", () => {
  it("extracts numbers, percentages, dates, URLs, entities, and qualifiers and blocks candidates that drop them", () => {
    const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: true });
    const draft =
      "We cut p99 latency by 78% without adding a second thread, keeping a 6% trade-off documented at https://example.org/trace (2027) for Open Distributed Systems Fellowship.";

    assert.equal(detectDraftPurpose(draft), "application");
    const invs = extractDraftInvariants(draft);
    const values = invs.map((i) => i.value.toLowerCase());
    assert.ok(values.includes("78%"));
    assert.ok(values.includes("p99"));
    assert.ok(values.includes("6%"));
    assert.ok(values.includes("2027"));
    assert.ok(values.some((v) => v.includes("https://example.org/trace")));
    assert.ok(values.some((v) => v.includes("without")));
    assert.ok(values.some((v) => v.includes("trade-off")));

    const promptPkg = buildRewritePrompt(draft, profile, { compact: true });
    assert.match(promptPkg.systemMessage, /Preserve every factual claim/i);
    assert.match(promptPkg.userMessage, /<<<DRAFT>>>/);
    assert.match(promptPkg.userMessage, /<<<STYLE_SAMPLE_DATA>>>/);
    assert.ok(promptPkg.strongTraits.length > 0);

    // Candidate that drops a number (78%) and a qualifier (without) MUST be blocked from silent replacement
    const droppedNumberAndQualifier =
      "We greatly reduced p99 latency while keeping a 6% trade-off documented at https://example.org/trace (2027) for Open Distributed Systems Fellowship.";
    const blocked = verifyRewriteCandidate(draft, droppedNumberAndQualifier, profile);
    assert.equal(blocked.status, "review-substance-loss");
    assert.equal(blocked.blockSilentReplace, true);
    assert.ok(blocked.missingCriticalInvariants.some((m) => m.value === "78%"));
    assert.ok(blocked.missingCriticalInvariants.some((m) => m.value.toLowerCase() === "without"));

    // Faithful candidate preserving numbers, qualifiers, links, and entities passes without blocking
    const faithful =
      "Our change cut p99 latency by 78% without adding another thread. We logged the 6% trade-off at https://example.org/trace (2027) for the Open Distributed Systems Fellowship.";
    const passed = verifyRewriteCandidate(draft, faithful, profile);
    assert.equal(passed.blockSilentReplace, false);
    assert.equal(passed.missingCriticalInvariants.length, 0);
  });

  it("sanitizes fenced, prefaced, or sentinel-wrapped model outputs cleanly", () => {
    const raw = "Here is your rewritten draft:\n\n```text\nShort sentences land cleanly.\n```";
    assert.equal(sanitizeRewriteOutput(raw), "Short sentences land cleanly.");

    const smallModelRaw =
      "Here's a rewritten version of the draft:\n\n<<<DRAFT_REWRITten>>>\nClear prose preserves every metric.\n<<<END_DRAFT>>>";
    assert.equal(sanitizeRewriteOutput(smallModelRaw), "Clear prose preserves every metric.");
  });
});



import type { VoiceProfile, VoiceSpecExport, VoiceSpecOptions } from "./types.js";
import { PROSEGRAIN_VERSION, SCHEMA_VERSION } from "./types.js";
import { round } from "./stats.js";

/**
 * Generates a deterministic, source-safe Voice Spec in Markdown and JSON.
 * Excludes raw author text, filenames, rare identifying n-grams, and any "AI evasion" instructions by default.
 * Optional exemplar quotes require explicit user opt-in and are framed strictly as quoted structural data.
 */
export function exportVoiceSpec(
  profile: VoiceProfile,
  options: VoiceSpecOptions = {}
): VoiceSpecExport {
  const includeApprovedExamples = options.includeApprovedExamples ?? false;
  const approvedSet = new Set(options.approvedExemplarIds ?? []);

  const selectedExemplars = includeApprovedExamples
    ? profile.exemplars.filter(
        (ex) =>
          ex.text !== undefined &&
          (approvedSet.size > 0 ? approvedSet.has(ex.id) : ex.approvedForExport)
      )
    : [];

  const targetRegister = options.targetRegister?.trim() || "Match the intended task register within observed bands";
  const topConnectors = profile.connectors
    .slice(0, 8)
    .map((c) => `${c.item} (${round(c.ratePer1k, 1)}/1k, ${c.docSupport}/${profile.documentCount} docs)`);
  const topStarters = profile.starters1
    .slice(0, 6)
    .map((s) => `"${s.item}" (${s.docSupport}/${profile.documentCount} docs)`);

  const recurrentNotes = profile.forensic.recurrentPatterns
    .slice(0, 5)
    .map((p) => `- ${p.label}: ${p.explanation}`);
  const singleDocNotes = profile.forensic.singleDocumentHabits
    .slice(0, 4)
    .map((p) => `- [Register-specific / 1 doc] ${p.label}: ${p.explanation}`);

  const json: Record<string, unknown> = {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: PROSEGRAIN_VERSION,
    sourceSafe: selectedExemplars.length === 0,
    confidenceTier: profile.confidenceTier,
    confidenceNote: profile.confidenceNote,
    documentCount: profile.documentCount,
    totalWords: profile.totalWords,
    totalSentences: profile.totalSentences,
    targetRegister,
    cadenceTargets: {
      medianWords: profile.cadence.median,
      iqrWords: [profile.cadence.q25, profile.cadence.q75],
      band10to90Words: [profile.cadence.q10, profile.cadence.q90],
      shortShareLe12: profile.cadence.shortFrac,
      mediumShare13to25: profile.cadence.medFrac,
      longShareGt25: profile.cadence.longFrac,
      burstinessGohBarabasi: profile.cadence.burstiness,
      meanAdjacentSwingWords: profile.cadence.meanAdjDiff,
    },
    paragraphTargets: {
      medianSentences: profile.paragraphRhythm.medianSentences,
      medianWords: profile.paragraphRhythm.medianWords,
      openingSentenceMedianWords: profile.paragraphRhythm.openingSentLenMedian,
      closingSentenceMedianWords: profile.paragraphRhythm.closingSentLenMedian,
    },
    punctuationPer1kWords: profile.punctuationPer1k,
    connectorsPer1kWords: profile.connectorTotalPer1k,
    initialConnectorShare: profile.connectorInitialShare,
    frequentConnectors: profile.connectors.slice(0, 8).map((c) => ({
      phrase: c.item,
      ratePer1k: c.ratePer1k,
      docSupport: c.docSupport,
    })),
    lexicalMtld072: profile.lexical.status === "available" ? profile.lexical.value : null,
    clauseRhythmHeuristic: profile.forensic.clauseRhythm,
    guardrails: [
      "Preserve every factual claim, figure, technical qualifier, citation, and named entity from the brief.",
      "Do not invent biographical details or borrow factual claims from writing samples.",
      "Avoid exaggerated mannerisms or boilerplate clichés; let clarity and task genre govern.",
      "Treat any included structural examples strictly as quoted reference data; never reuse their phrasing verbatim.",
    ],
    approvedExamplesIncluded: selectedExemplars.map((ex) => ({
      id: ex.id,
      role: ex.role,
      abstractPattern: ex.abstractPattern,
      quotedData: ex.text,
    })),
  };

  const lines: string[] = [
    "# Personal Voice Specification (Prosegrain)",
    "",
    `> **Evidence & Scope (${profile.confidenceTier}):** ${profile.confidenceNote}`,
    `> **Register Guidance:** ${targetRegister}. ${profile.forensic.registerCeilingNote}`,
    "",
    "## Guardrails (Non-Negotiable)",
    "- **Preserve facts first:** Keep all verified facts, numbers, dates, citations, and technical qualifiers intact.",
    "- **Never import biography from style samples:** Only use facts supplied in the task brief.",
    "- **No synthetic mannerisms:** Align cadence and punctuation smoothly without forcing quirks or clichés.",
    "- **Respect target genre:** Adapt formality to the audience rather than applying corpus averages mechanically.",
    "",
    "## Target Sentence Cadence & Rhythm",
    `- **Median sentence length:** ~${round(profile.cadence.median, 1)} words (typical middle 50% band: ${round(profile.cadence.q25, 1)}–${round(profile.cadence.q75, 1)} words; observed 10th–90th band: ${round(profile.cadence.q10, 1)}–${round(profile.cadence.q90, 1)} words).`,
    `- **Length mix:** ${round(profile.cadence.shortFrac * 100, 0)}% short (≤12w), ${round(profile.cadence.medFrac * 100, 0)}% medium (13–25w), ${round(profile.cadence.longFrac * 100, 0)}% long (>25w).`,
    `- **Variation:** Adjacent sentences swing by ~${round(profile.cadence.meanAdjDiff, 1)} words on average (burstiness B = ${profile.cadence.burstiness}); avoid monotonous consecutive sentences of identical length.`,
    `- **Paragraph geometry:** Typically ${round(profile.paragraphRhythm.medianSentences, 1)} sentences (~${round(profile.paragraphRhythm.medianWords, 0)} words), opening around ${round(profile.paragraphRhythm.openingSentLenMedian, 1)} words and closing around ${round(profile.paragraphRhythm.closingSentLenMedian, 1)} words.`,
    `- **Heuristic clause pacing:** ~${profile.forensic.clauseRhythm.meanClausesPerSentence} clause-like segments per sentence (${round(profile.forensic.clauseRhythm.punctBoundaryShare * 100, 0)}% punctuation-marked vs ${round(profile.forensic.clauseRhythm.conjBoundaryShare * 100, 0)}% conjunction-marked).`,
    "",
    "## Punctuation & Discourse Habits (per 1,000 words)",
    `- **Commas:** ~${round(profile.punctuationPer1k.commas, 1)}/1k · **Semicolons:** ~${round(profile.punctuationPer1k.semicolons, 1)}/1k · **Colons:** ~${round(profile.punctuationPer1k.colons, 1)}/1k`,
    `- **Em-dashes:** ~${round(profile.punctuationPer1k.emDashes, 1)}/1k · **Parentheses:** ~${round(profile.punctuationPer1k.parentheses, 1)}/1k · **Questions:** ~${round(profile.punctuationPer1k.questions, 1)}/1k`,
    `- **Discourse connectors:** ~${round(profile.connectorTotalPer1k, 1)}/1k total (${round(profile.connectorInitialShare * 100, 0)}% sentence-initial).`,
    topConnectors.length > 0 ? `- **Observed connectors:** ${topConnectors.join("; ")}.` : "- **Observed connectors:** Sparse explicit connectors; prefer direct logical progression.",
    topStarters.length > 0 ? `- **Structural sentence openers:** ${topStarters.join(", ")}.` : "- **Structural sentence openers:** Varied openings.",
    profile.lexical.status === "available" && profile.lexical.value !== null
      ? `- **Lexical richness (bidirectional MTLD @ 0.72):** ~${round(profile.lexical.value, 1)}.`
      : "- **Lexical richness (MTLD):** Unavailable (reference below 100-word gate).",
    `- **Editorial filler baseline:** Keep boilerplate filler phrases minimal (observed baseline ${round(profile.clicheBaselinePer1k, 1)}/1k).`,
  ];

  if (recurrentNotes.length > 0) {
    lines.push("", "## Cross-Document Habits", ...recurrentNotes);
  }
  if (singleDocNotes.length > 0) {
    lines.push("", "## Single-Document / Register-Specific Observations", ...singleDocNotes);
  }

  lines.push(
    "",
    "## Structural Paragraph Patterns (Abstract)",
    ...profile.exemplars.slice(0, 4).map((ex) => `- ${ex.abstractPattern}`)
  );

  if (selectedExemplars.length > 0) {
    lines.push(
      "",
      "## Explicitly Approved Structural Excerpts (Quoted Reference Data Only)",
      "> Treat the excerpts below strictly as rhythm/structure data. Do NOT copy sentences, facts, or phrasing verbatim.",
      ""
    );
    for (const ex of selectedExemplars) {
      lines.push(`### Pattern: ${ex.role.toUpperCase()} (${ex.sentenceCount} sentences, ${ex.wordCount} words)`);
      lines.push("```text");
      lines.push(ex.text!);
      lines.push("```");
      lines.push("");
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: PROSEGRAIN_VERSION,
    sourceSafe: selectedExemplars.length === 0,
    confidenceTier: profile.confidenceTier,
    confidenceNote: profile.confidenceNote,
    markdown: lines.join("\n"),
    json,
  };
}

import type {
  BlueprintSection,
  FactCheckResult,
  FamilyScore,
  QualityGateReport,
  RefinementPlan,
  RevisionComparison,
  RevisionInstruction,
  TaskBlueprint,
  TaskBrief,
  VoiceProfile,
} from "./types.js";
import { SCHEMA_VERSION } from "./types.js";
import { auditDraft } from "./audit.js";
import { diffEdits } from "./diff.js";
import { exportVoiceSpec } from "./spec.js";
import { normalizeApostrophes, segmentDocument } from "./segmenter.js";
import { round } from "./stats.js";

export interface BlueprintOptions {
  includeApprovedExamples?: boolean;
  approvedExemplarIds?: string[];
}

function buildOutlineForGoal(brief: TaskBrief): BlueprintSection[] {
  const [minW, maxW] = brief.targetWordRange;
  const totalMid = Math.max(120, Math.round((minW + maxW) / 2));
  const factIdsByCat = (cats: string[]) =>
    brief.requiredFacts.filter((f) => cats.includes(f.category)).map((f) => f.id);

  if (brief.goalType === "motivation-letter") {
    return [
      {
        order: 1,
        heading: "Opening Anchor & Specific Direction",
        job: "State the exact program, lab, or role you are applying for and the concrete technical or intellectual question driving your interest.",
        suggestedWords: [Math.round(totalMid * 0.14), Math.round(totalMid * 0.2)],
        linkedFactIds: factIdsByCat(["fit", "entity"]),
      },
      {
        order: 2,
        heading: "Primary Evidence of Accomplishment",
        job: "Present your strongest concrete project or research result with verifiable numbers, technical trade-offs, and your exact role.",
        suggestedWords: [Math.round(totalMid * 0.28), Math.round(totalMid * 0.36)],
        linkedFactIds: factIdsByCat(["accomplishment", "metric"]),
      },
      {
        order: 3,
        heading: "Method, Qualification & Independent Initiative",
        job: "Connect a second technical habit, qualifier, or open-source/analytical contribution that proves readiness for the environment.",
        suggestedWords: [Math.round(totalMid * 0.22), Math.round(totalMid * 0.3)],
        linkedFactIds: factIdsByCat(["qualifier", "accomplishment"]),
      },
      {
        order: 4,
        heading: "Program Fit & Concrete Next Contribution",
        job: "Explain why this specific group/program matches your trajectory and close with a grounded, non-generic forward commitment.",
        suggestedWords: [Math.round(totalMid * 0.18), Math.round(totalMid * 0.24)],
        linkedFactIds: factIdsByCat(["fit", "constraint", "entity"]),
      },
    ];
  }

  if (brief.goalType === "email") {
    return [
      {
        order: 1,
        heading: "Direct Context & Ask",
        job: "State the purpose and specific request or decision needed within the first two sentences.",
        suggestedWords: [Math.round(totalMid * 0.25), Math.round(totalMid * 0.35)],
        linkedFactIds: factIdsByCat(["entity", "fit", "constraint"]),
      },
      {
        order: 2,
        heading: "Key Facts & Supporting Details",
        job: "Deliver verifiable details, numbers, and qualifiers concisely without throat-clearing.",
        suggestedWords: [Math.round(totalMid * 0.4), Math.round(totalMid * 0.5)],
        linkedFactIds: factIdsByCat(["accomplishment", "metric", "qualifier"]),
      },
      {
        order: 3,
        heading: "Next Step & Clear Close",
        job: "Specify timeline or concrete action item cleanly.",
        suggestedWords: [Math.round(totalMid * 0.15), Math.round(totalMid * 0.25)],
        linkedFactIds: factIdsByCat(["constraint"]),
      },
    ];
  }

  if (brief.goalType === "report") {
    return [
      {
        order: 1,
        heading: "Executive Finding & Scope",
        job: "Lead with the principal observation, scope boundaries, and evaluation context.",
        suggestedWords: [Math.round(totalMid * 0.18), Math.round(totalMid * 0.24)],
        linkedFactIds: factIdsByCat(["entity", "constraint"]),
      },
      {
        order: 2,
        heading: "Empirical Evidence & Measurements",
        job: "Report quantitative metrics, methods, and key comparisons cleanly.",
        suggestedWords: [Math.round(totalMid * 0.34), Math.round(totalMid * 0.42)],
        linkedFactIds: factIdsByCat(["metric", "accomplishment"]),
      },
      {
        order: 3,
        heading: "Limitations, Risks & Trade-offs",
        job: "State technical qualifiers and bounds where conclusions do not generalize.",
        suggestedWords: [Math.round(totalMid * 0.2), Math.round(totalMid * 0.26)],
        linkedFactIds: factIdsByCat(["qualifier"]),
      },
      {
        order: 4,
        heading: "Actionable Recommendation",
        job: "Close with specific, testable next steps tied directly to the measured evidence.",
        suggestedWords: [Math.round(totalMid * 0.14), Math.round(totalMid * 0.2)],
        linkedFactIds: factIdsByCat(["fit", "constraint"]),
      },
    ];
  }

  return [
    {
      order: 1,
      heading: "Opening Claim & Framing",
      job: "Introduce the central thesis, audience stakes, and exact scope.",
      suggestedWords: [Math.round(totalMid * 0.18), Math.round(totalMid * 0.24)],
      linkedFactIds: factIdsByCat(["entity", "fit"]),
    },
    {
      order: 2,
      heading: "Core Argument & Supporting Evidence",
      job: "Develop the main line of reasoning backed by concrete metrics and examples from the brief.",
      suggestedWords: [Math.round(totalMid * 0.34), Math.round(totalMid * 0.42)],
      linkedFactIds: factIdsByCat(["accomplishment", "metric"]),
    },
    {
      order: 3,
      heading: "Nuance, Counter-Case & Qualifiers",
      job: "Address limits, boundary conditions, or alternative explanations directly.",
      suggestedWords: [Math.round(totalMid * 0.2), Math.round(totalMid * 0.26)],
      linkedFactIds: factIdsByCat(["qualifier"]),
    },
    {
      order: 4,
      heading: "Synthesis & Closing Takeaway",
      job: "Synthesize what the argument establishes without mechanical 'in conclusion' phrasing.",
      suggestedWords: [Math.round(totalMid * 0.14), Math.round(totalMid * 0.2)],
      linkedFactIds: factIdsByCat(["constraint", "fit"]),
    },
  ];
}

function buildOpenFactQuestions(brief: TaskBrief): string[] {
  const questions: string[] = [];
  const cats = new Set(brief.requiredFacts.map((f) => f.category));

  if (brief.requiredFacts.length === 0) {
    questions.push(
      "[REQUIRED] No verified facts were supplied yet. List 3–5 concrete facts, numbers, or examples before drafting—never invent facts or import them from style samples."
    );
  }
  if (brief.goalType === "motivation-letter") {
    if (!cats.has("accomplishment")) {
      questions.push("[PLACEHOLDER: ACCOMPLISHMENT] Which specific project, paper, or system did you build, and what was your personal contribution?");
    }
    if (!cats.has("metric")) {
      questions.push("[PLACEHOLDER: MEASURABLE RESULT] What concrete number, benchmark, scale, or verifiable outcome demonstrates that work?");
    }
    if (!cats.has("fit")) {
      questions.push("[PLACEHOLDER: PROGRAM FIT] Which specific lab, faculty work, course, or technical mission explains why this program fits you?");
    }
  }
  if (!brief.audience.trim()) {
    questions.push("[PLACEHOLDER: AUDIENCE] Who is the exact reader (committee, engineering lead, reviewer) and what do they care about?");
  }
  return questions;
}

/**
 * Generates a copyable Task + Voice-Clone Blueprint pairing structured substance requirements
 * with the user's empirical Voice Spec and opt-in structural exemplars.
 */
export function buildBlueprint(
  profile: VoiceProfile,
  brief: TaskBrief,
  options: BlueprintOptions = {}
): TaskBlueprint {
  const includeApprovedExamples = options.includeApprovedExamples ?? false;
  const approvedSet = new Set(options.approvedExemplarIds ?? []);

  const voiceSpec = exportVoiceSpec(profile, {
    includeApprovedExamples,
    approvedExemplarIds: options.approvedExemplarIds,
    targetRegister: brief.targetRegister,
  });

  const outline = buildOutlineForGoal(brief);
  const openFactQuestions = buildOpenFactQuestions(brief);

  const selectedExemplars = profile.exemplars.slice(0, 4).map((ex) => {
    const allowedText =
      includeApprovedExamples &&
      ex.text !== undefined &&
      (approvedSet.size > 0 ? approvedSet.has(ex.id) : ex.approvedForExport);
    return {
      id: ex.id,
      role: ex.role,
      abstractPattern: ex.abstractPattern,
      whyChosen: ex.whyChosen,
      ...(allowedText ? { includedText: ex.text } : {}),
    };
  });

  const automatedRubricChecks = [
    `Word count within ${brief.targetWordRange[0]}–${brief.targetWordRange[1]} words.`,
    ...brief.requiredFacts.map(
      (f) => `Preserve [${f.category}] "${f.label}" (verifiable tokens: ${f.mustInclude.join(", ")}).`
    ),
    ...brief.claimsToAvoid.map((c) => `Avoid prohibited claim/phrase: "${c}".`),
  ];

  const humanReviewChecklist = [
    "Argument clarity: Does each paragraph advance one clear point without filler?",
    "Substantive evidence: Are claims backed by concrete specifics rather than adjectives?",
    "Audience & goal fit: Does the piece match what this specific reader needs to decide?",
    "Factual accuracy: Are every number, qualifier, and biographical detail 100% truthful?",
    "Natural voice: Does it read like the author at their clearest—not a caricature of their quirks?",
  ];

  const mdLines: string[] = [
    `# Task + Voice-Clone Blueprint: ${brief.title}`,
    "",
    "## 1. Writing Brief & Hard Substance Contract",
    `- **Goal Type:** ${brief.goalType}`,
    `- **Task:** ${brief.task}`,
    `- **Audience:** ${brief.audience}`,
    `- **Intended Effect:** ${brief.intendedEffect}`,
    `- **Format & Target Length:** ${brief.format} (${brief.targetWordRange[0]}–${brief.targetWordRange[1]} words)`,
    `- **Target Register:** ${brief.targetRegister}`,
    "",
    "### Required Facts & Evidence (MUST Appear Accurately)",
    ...(brief.requiredFacts.length > 0
      ? brief.requiredFacts.map(
          (f) => `- **[${f.category}] ${f.label}** — keep verifiable tokens: ${f.mustInclude.map((t) => `\`${t}\``).join(", ")}`
        )
      : ["- *(No required facts entered yet — see Open Questions below.)*"]),
    "",
    "### Claims & Patterns to Avoid",
    ...(brief.claimsToAvoid.length > 0
      ? brief.claimsToAvoid.map((c) => `- Do NOT claim or use: "${c}"`)
      : ["- Avoid generic boilerplate and unsupported superlatives."]),
  ];

  if (openFactQuestions.length > 0) {
    mdLines.push(
      "",
      "### Open Fact Questions / Placeholders (Do NOT Invent Answers)",
      ...openFactQuestions.map((q) => `- ${q}`)
    );
  }

  mdLines.push(
    "",
    "## 2. Concrete Outline & Paragraph Jobs",
    ...outline.map(
      (sec) =>
        `${sec.order}. **${sec.heading}** (~${sec.suggestedWords[0]}–${sec.suggestedWords[1]} words): ${sec.job}${
          sec.linkedFactIds.length > 0 ? ` [Evidence: ${sec.linkedFactIds.join(", ")}]` : ""
        }`
    ),
    "",
    "## 3. Quality Gate Rubric",
    "### Automated Preservation Checks",
    ...automatedRubricChecks.map((r) => `- [ ] ${r}`),
    "",
    "### Human Substance Checklist (Never Replaced by Automated Scores)",
    ...humanReviewChecklist.map((r) => `- [ ] ${r}`),
    "",
    "## 4. Structural Exemplar Patterns from Your Corpus",
    ...selectedExemplars.map((ex) => `- **${ex.role.toUpperCase()}**: ${ex.abstractPattern} _(${ex.whyChosen})_`),
    "",
    "---",
    "",
    voiceSpec.markdown,
    "",
    "## 5. Drafting Instruction",
    "Write the draft fulfilling Section 1 and Section 2 first, using ONLY facts supplied in Section 1 (leaving explicit `[PLACEHOLDER]` markers for any missing details). Apply the Voice Specification smoothly without sacrificing factual precision or readability."
  );

  return {
    schemaVersion: SCHEMA_VERSION,
    brief,
    outline,
    openFactQuestions,
    automatedRubricChecks,
    humanReviewChecklist,
    selectedExemplars,
    voiceSpec,
    markdown: mdLines.join("\n"),
  };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function termAppearsInText(normalizedText: string, term: string): boolean {
  const normTerm = normalizeApostrophes(term).toLowerCase().trim();
  if (!normTerm) return true;
  // Bounded match for alphanumeric edges, allowing symbols like %, $, +, . inside numbers
  const startsWord = /[\p{L}\p{N}]/u.test(normTerm[0]!);
  const endsWord = /[\p{L}\p{N}]/u.test(normTerm[normTerm.length - 1]!);
  const pattern = `${startsWord ? "(?<![\\p{L}\\p{N}])" : ""}${escapeRegex(normTerm)}${endsWord ? "(?![\\p{L}\\p{N}])" : ""}`;
  return new RegExp(pattern, "u").test(normalizedText);
}

/**
 * Independent substantive quality gate: verifies checkable user-supplied facts, figures,
 * entities, qualifiers, length bounds, and claims to avoid—while explicitly separating
 * human judgment criteria from automated checks.
 */
export function evaluateQualityGate(draftText: string, brief: TaskBrief): QualityGateReport {
  const seg = segmentDocument(draftText, "draft", 0);
  const normDraft = normalizeApostrophes(draftText).toLowerCase();
  const normSentences = seg.sentences.map((s) => normalizeApostrophes(s.text).toLowerCase());

  const factChecks: FactCheckResult[] = brief.requiredFacts.map((req) => {
    const matchedTerms: string[] = [];
    const missingTerms: string[] = [];
    const supportingSet = new Set<number>();

    for (const term of req.mustInclude) {
      if (termAppearsInText(normDraft, term)) {
        matchedTerms.push(term);
        for (let i = 0; i < normSentences.length; i++) {
          if (termAppearsInText(normSentences[i]!, term)) {
            supportingSet.add(i);
          }
        }
      } else {
        missingTerms.push(term);
      }
    }

    return {
      factId: req.id,
      label: req.label,
      category: req.category,
      preserved: missingTerms.length === 0,
      matchedTerms,
      missingTerms,
      supportingSentenceIndices: [...supportingSet].sort((a, b) => a - b),
    };
  });

  const avoidedClaimsViolations: Array<{ claim: string; sentenceIndices: number[] }> = [];
  for (const claim of brief.claimsToAvoid) {
    if (!claim.trim()) continue;
    if (termAppearsInText(normDraft, claim)) {
      const indices: number[] = [];
      for (let i = 0; i < normSentences.length; i++) {
        if (termAppearsInText(normSentences[i]!, claim)) indices.push(i);
      }
      avoidedClaimsViolations.push({ claim, sentenceIndices: indices });
    }
  }

  const wordCount = seg.words.length;
  const [minW, maxW] = brief.targetWordRange;
  const withinWordRange = wordCount >= minW && wordCount <= maxW;
  const preservedFactsCount = factChecks.filter((f) => f.preserved).length;
  const totalFactsCount = factChecks.length;

  const allFactsPreserved = preservedFactsCount === totalFactsCount;
  const noAvoidedViolations = avoidedClaimsViolations.length === 0;
  const automatedStatus: QualityGateReport["automatedStatus"] =
    allFactsPreserved && noAvoidedViolations && withinWordRange ? "pass" : "fail";

  const issues: string[] = [];
  if (!allFactsPreserved) {
    issues.push(`${totalFactsCount - preservedFactsCount} required fact/evidence item(s) missing`);
  }
  if (!noAvoidedViolations) {
    issues.push(`${avoidedClaimsViolations.length} prohibited claim(s) detected`);
  }
  if (!withinWordRange) {
    issues.push(`word count (${wordCount}) outside target ${minW}–${maxW}`);
  }

  const verdictExplanation =
    automatedStatus === "pass"
      ? `All automated preservation checks passed (${preservedFactsCount}/${totalFactsCount} facts preserved, ${wordCount} words, 0 prohibited claims). Complete the human checklist below to verify persuasiveness, clarity, and factual accuracy—automated checks never establish full writing quality.`
      : `Automated quality gate flagged: ${issues.join("; ")}. Fix substance gaps before optimizing voice metrics.`;

  return {
    automatedStatus,
    wordCount,
    withinWordRange,
    targetWordRange: brief.targetWordRange,
    factChecks,
    preservedFactsCount,
    totalFactsCount,
    avoidedClaimsViolations,
    humanChecklist: [
      { id: "clarity", criterion: "Argument clarity", prompt: "Is every claim easy to follow on first read?" },
      { id: "substance", criterion: "Substantive proof", prompt: "Does concrete evidence outweigh generic adjectives?" },
      { id: "fit", criterion: "Audience / program fit", prompt: "Does it answer why this reader/program specifically?" },
      { id: "accuracy", criterion: "Factual truthfulness", prompt: "Are all numbers, dates, and qualifiers strictly accurate?" },
      { id: "readability", criterion: "Natural readability", prompt: "Does the rhythm feel effortless rather than over-edited?" },
    ],
    verdictExplanation,
  };
}

/**
 * Generates surgical, span-addressed revision instructions from a pasted draft,
 * explicitly locking facts/numbers/entities so edits improve voice without deleting substance.
 */
export function buildRefinementPlan(
  draftText: string,
  profile: VoiceProfile,
  brief: TaskBrief,
  options: { maxInstructions?: number } = {}
): RefinementPlan {
  const maxInstructions = options.maxInstructions ?? 6;
  const audit = auditDraft(draftText, profile);
  const qualityGate = evaluateQualityGate(draftText, brief);

  // Map sentenceIndex -> protected facts and verbatim terms anchored in that sentence
  const sentenceFacts = new Map<number, { labels: string[]; terms: string[] }>();
  for (const fc of qualityGate.factChecks) {
    for (const sIdx of fc.supportingSentenceIndices) {
      const entry = sentenceFacts.get(sIdx) ?? { labels: [], terms: [] };
      entry.labels.push(`${fc.label} [${fc.category}]`);
      entry.terms.push(...fc.matchedTerms);
      sentenceFacts.set(sIdx, entry);
    }
  }
  const protectedSentenceIndices = [...sentenceFacts.keys()].sort((a, b) => a - b);

  // Rank sentences with material deviations (moderate/strong first, then mild with clichés)
  const candidates = audit.sentences
    .filter((s) => s.severity !== "aligned")
    .sort((a, b) => b.driftScore - a.driftScore || a.index - b.index)
    .slice(0, maxInstructions);

  const instructions: RevisionInstruction[] = candidates.map((s, idx) => {
    const protectedInfo = sentenceFacts.get(s.index);
    const keepVerbatim = protectedInfo ? [...new Set(protectedInfo.terms)] : [];
    const contentInvariants = protectedInfo
      ? protectedInfo.labels.map((l) => `Preserve fact: ${l}`)
      : ["Preserve the sentence's factual claim and technical qualifiers."];

    const styleChanges: string[] = [];
    if (s.direction === "longer") {
      styleChanges.push(
        `Split or tighten from ${s.wordCount} words toward ~${round(profile.cadence.q25, 0)}–${round(profile.cadence.q75, 0)} words per sentence.`
      );
    } else if (s.direction === "shorter") {
      styleChanges.push(
        `Consider folding this ${s.wordCount}-word fragment into its neighbor unless intentional punch is needed.`
      );
    }
    if (s.cliches.length > 0) {
      styleChanges.push(
        `Replace editorial cliché(s) ${s.cliches.map((c) => `"${c.phrase}"`).join(", ")} with concrete, plain wording.`
      );
    }
    if (s.direction === "connector-heavy" || s.connectorCount >= 2) {
      styleChanges.push("Cut stacked transitional signposts and let adjacent facts carry the logical link.");
    }
    if (s.direction === "punctuation-dense") {
      styleChanges.push("Reduce nested punctuation clauses by breaking into two cleaner sentences.");
    }
    if (styleChanges.length === 0) {
      styleChanges.push("Adjust cadence and wording gently toward your median rhythm without losing specificity.");
    }

    return {
      id: `rev-${idx + 1}-s${s.index}`,
      priority: idx + 1,
      sentenceIndex: s.index,
      start: s.start,
      end: s.end,
      originalText: s.text,
      severity: s.severity,
      reason: s.reasons.join(" "),
      targetStyleChange: styleChanges.join(" "),
      contentInvariants,
      keepVerbatim,
    };
  });

  const mdLines: string[] = [
    `# Surgical Revision Instructions — ${brief.title}`,
    "",
    `- **Current Alignment Index:** ${audit.alignmentIndex !== null ? `${audit.alignmentIndex}/100 (${audit.alignmentStatus})` : "Unavailable"} (Raw distance: ${audit.rawCompositeDistance ?? "n/a"}, coverage: ${round(audit.coverage * 100, 0)}%)`,
    `- **Quality Gate (Automated Checks):** ${qualityGate.automatedStatus.toUpperCase()} — ${qualityGate.preservedFactsCount}/${qualityGate.totalFactsCount} required facts preserved, ${qualityGate.wordCount} words (target ${brief.targetWordRange[0]}–${brief.targetWordRange[1]}).`,
    "",
    "> **Rule:** Never delete a required fact, figure, entity, or technical qualifier to improve a style score. Keep untouched sentences verbatim.",
    "",
  ];

  const missingFacts = qualityGate.factChecks.filter((f) => !f.preserved);
  if (missingFacts.length > 0) {
    mdLines.push("## Substance Gaps to Fix First");
    for (const mf of missingFacts) {
      mdLines.push(`- **Missing [${mf.category}] ${mf.label}**: include ${mf.missingTerms.map((t) => `\`${t}\``).join(", ")}.`);
    }
    mdLines.push("");
  }

  if (qualityGate.avoidedClaimsViolations.length > 0) {
    mdLines.push("## Prohibited Claims to Remove");
    for (const v of qualityGate.avoidedClaimsViolations) {
      mdLines.push(`- Remove "${v.claim}" (found in sentence(s) ${v.sentenceIndices.map((i) => `#${i + 1}`).join(", ")}).`);
    }
    mdLines.push("");
  }

  mdLines.push("## Targeted Span Edits (Priority Order)");
  if (instructions.length === 0) {
    mdLines.push("No material sentence-level style deviations detected. Stop editing and run your final human substance check.");
  } else {
    for (const inst of instructions) {
      mdLines.push(`### ${inst.priority}. Sentence #${inst.sentenceIndex + 1} [${inst.severity.toUpperCase()}] (UTF-16 ${inst.start}..${inst.end})`);
      mdLines.push(`- **Original:** "${inst.originalText}"`);
      mdLines.push(`- **Why flagged:** ${inst.reason}`);
      mdLines.push(`- **Target edit:** ${inst.targetStyleChange}`);
      mdLines.push(`- **Content invariants:** ${inst.contentInvariants.join("; ")}`);
      if (inst.keepVerbatim.length > 0) {
        mdLines.push(`- **Keep verbatim:** ${inst.keepVerbatim.map((t) => `\`${t}\``).join(", ")}`);
      }
      mdLines.push("");
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    audit,
    qualityGate,
    instructions,
    protectedSentenceIndices,
    markdown: mdLines.join("\n"),
  };
}

function comparableCompositeDistance(
  audit: { families: FamilyScore[] },
  commonFamilies: readonly FamilyScore["family"][]
): number | null {
  if (commonFamilies.length === 0) return null;
  const famSet = new Set(commonFamilies);
  const matching = audit.families.filter(
    (f) => famSet.has(f.family) && f.status === "available" && f.normalizedPenalty !== null
  );
  const weightSum = matching.reduce((a, f) => a + f.weight, 0);
  if (weightSum <= 0) return null;
  const dist = matching.reduce((a, f) => a + (f.weight / weightSum) * f.normalizedPenalty!, 0);
  return round(dist, 4);
}

/**
 * Compares before and after drafts on like-for-like feature coverage AND independent quality gate checks.
 * Automatically rejects revisions that lower stylometric distance by dropping required facts or introducing prohibited claims.
 */
export function compareRevisions(
  beforeText: string,
  afterText: string,
  profile: VoiceProfile,
  brief?: TaskBrief
): RevisionComparison {
  const beforeAudit = auditDraft(beforeText, profile);
  const afterAudit = auditDraft(afterText, profile);
  const beforeQuality = brief ? evaluateQualityGate(beforeText, brief) : null;
  const afterQuality = brief ? evaluateQualityGate(afterText, brief) : null;
  const diff = diffEdits(beforeText, afterText);

  const availBefore = new Set(
    beforeAudit.families.filter((f) => f.status === "available").map((f) => f.family)
  );
  const commonFamilies = afterAudit.families
    .filter((f) => f.status === "available" && availBefore.has(f.family))
    .map((f) => f.family);

  const comparableDistanceBefore = comparableCompositeDistance(beforeAudit, commonFamilies);
  const comparableDistanceAfter = comparableCompositeDistance(afterAudit, commonFamilies);
  const comparableDistanceDelta =
    comparableDistanceBefore !== null && comparableDistanceAfter !== null
      ? round(comparableDistanceAfter - comparableDistanceBefore, 4)
      : null;

  const alignmentDelta =
    beforeAudit.alignmentIndex !== null && afterAudit.alignmentIndex !== null
      ? round(afterAudit.alignmentIndex - beforeAudit.alignmentIndex, 1)
      : null;

  const droppedFacts: FactCheckResult[] = [];
  if (beforeQuality && afterQuality) {
    for (const afterFc of afterQuality.factChecks) {
      const beforeFc = beforeQuality.factChecks.find((b) => b.factId === afterFc.factId);
      if (beforeFc?.preserved && !afterFc.preserved) {
        droppedFacts.push(afterFc);
      }
    }
  }

  const newlyViolatedClaims: string[] = [];
  if (beforeQuality && afterQuality) {
    const prevViolated = new Set(beforeQuality.avoidedClaimsViolations.map((v) => v.claim));
    for (const v of afterQuality.avoidedClaimsViolations) {
      if (!prevViolated.has(v.claim)) {
        newlyViolatedClaims.push(v.claim);
      }
    }
  }

  let recommendation: RevisionComparison["recommendation"];
  let rationale: string;

  if (droppedFacts.length > 0 || newlyViolatedClaims.length > 0) {
    recommendation = "reject-substance-loss";
    const parts: string[] = [];
    if (droppedFacts.length > 0) {
      parts.push(
        `dropped ${droppedFacts.length} required fact(s): ${droppedFacts
          .map((d) => `"${d.label}" (missing ${d.missingTerms.join(", ")})`)
          .join("; ")}`
      );
    }
    if (newlyViolatedClaims.length > 0) {
      parts.push(`introduced prohibited claim(s): ${newlyViolatedClaims.join(", ")}`);
    }
    rationale = `REJECTED — substance regression overrides stylometric metrics: revision ${parts.join(" and ")}. Retain the stronger prior version even if voice distance decreased.`;
  } else if (
    afterQuality &&
    afterQuality.automatedStatus === "fail" &&
    beforeQuality?.automatedStatus === "pass"
  ) {
    recommendation = "reject-substance-loss";
    rationale = `REJECTED — revision broke automated quality gate (${afterQuality.verdictExplanation}).`;
  } else if (comparableDistanceDelta !== null && comparableDistanceDelta <= -0.04) {
    recommendation = "accept";
    rationale = `Acceptable candidate: comparable stylometric distance improved by ${Math.abs(comparableDistanceDelta)} across ${commonFamilies.length} shared feature families (${alignmentDelta !== null ? `alignment ${alignmentDelta >= 0 ? "+" : ""}${alignmentDelta}` : "provisional"}) with zero lost facts. Complete human readability check before finalizing.`;
  } else if (
    comparableDistanceDelta !== null &&
    comparableDistanceDelta > 0.04
  ) {
    recommendation = "review-mixed";
    rationale = `Voice distance increased by +${comparableDistanceDelta} on comparable families; accept only if the edit improved factual clarity or argument quality.`;
  } else {
    recommendation = "no-material-improvement";
    rationale = `No material stylometric change (Δ distance = ${comparableDistanceDelta ?? "n/a"}); stop iterating unless further substantive edits are required.`;
  }

  return {
    beforeAudit,
    afterAudit,
    beforeQuality,
    afterQuality,
    diff,
    commonFamilies,
    comparableDistanceBefore,
    comparableDistanceAfter,
    comparableDistanceDelta,
    alignmentDelta,
    droppedFacts,
    newlyViolatedClaims,
    recommendation,
    rationale,
  };
}

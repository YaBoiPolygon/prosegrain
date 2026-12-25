export const PROSEGRAIN_VERSION = "0.1.0";
export const SCHEMA_VERSION = "1.0.0";

export type InputFormat = "txt" | "md" | "docx" | "pdf" | "paste";

export interface DocumentInput {
  id: string;
  title: string;
  text: string;
  format?: InputFormat;
  genre?: string;
  purpose?: string;
  warnings?: string[];
}

export interface PunctuationCounts {
  commas: number;
  semicolons: number;
  colons: number;
  emDashes: number;
  parentheses: number;
  questions: number;
  exclamations: number;
}

export type PunctuationKey = keyof PunctuationCounts;

export interface SentenceSpan {
  index: number;
  docId: string;
  paragraphIndex: number;
  text: string;
  start: number;
  end: number;
  words: string[];
  wordCount: number;
  punctuation: PunctuationCounts;
  starter1: string;
  starter2: string;
  endingWord: string;
  connectors: string[];
  initialConnectors: string[];
  clauseBoundaries: number;
  punctClauseBoundaries: number;
  conjClauseBoundaries: number;
}

export interface ParagraphVector {
  sentenceCount: number;
  wordCount: number;
  meanSentLen: number;
  sentLenStd: number;
  shortFrac: number;
  longFrac: number;
  commaPer1k: number;
  complexPunctPer1k: number;
  connectorPer1k: number;
  functionWordRatio: number;
}

export type ParagraphRole = "opening" | "argument" | "evidence" | "transition" | "closing";

export interface ParagraphSpan {
  id: string;
  index: number;
  docId: string;
  docIndex: number;
  text: string;
  start: number;
  end: number;
  sentences: SentenceSpan[];
  wordCount: number;
  sentenceCount: number;
  role: ParagraphRole;
  vector: ParagraphVector;
}

export interface SegmentationResult {
  paragraphs: ParagraphSpan[];
  sentences: SentenceSpan[];
  words: string[];
  warnings: string[];
  truncated: boolean;
  originalBytes: number;
}

export interface CadenceStats {
  sentenceCount: number;
  mean: number;
  median: number;
  stdDev: number;
  mad: number;
  q10: number;
  q25: number;
  q75: number;
  q90: number;
  iqr: number;
  min: number;
  max: number;
  /** Coefficient of variation: SD / mean, range [0, Infinity). */
  cv: number;
  /** Goh-Barabasi burstiness: (SD - mean) / (SD + mean), range [-1, 1]. */
  burstiness: number;
  /** Mean absolute difference between consecutive sentence lengths, in words. */
  meanAdjDiff: number;
  shortFrac: number;
  medFrac: number;
  longFrac: number;
  /** Fixed length-bin probability distribution for Jensen-Shannon diagnostics. */
  lengthBins: number[];
  /** Sorted empirical lengths (subsampled if > 2000) for exact W1 computation. */
  empiricalLengths: number[];
}

export interface ParagraphRhythmStats {
  paragraphCount: number;
  meanSentences: number;
  medianSentences: number;
  meanWords: number;
  medianWords: number;
  openingSentLenMedian: number;
  closingSentLenMedian: number;
}

export interface MtldResult {
  status: "available" | "unavailable";
  reason?: string;
  threshold: number;
  minTokens: number;
  tokenCount: number;
  forward: number | null;
  backward: number | null;
  value: number | null;
}

export interface FrequencyEntry {
  item: string;
  count: number;
  ratePer1k: number;
  docSupport: number;
  perDocCounts: Record<string, number>;
}

export interface FunctionWordProfile {
  vocabVersion: string;
  vocabulary: string[];
  /** Equal-document-weighted rates per 1,000 words. */
  ratesPer1k: number[];
  /** Window-level means and robust SDs for single-author Delta adaptation. */
  windowMeans: number[];
  windowSds: number[];
  windowVectors: number[][];
  windowDocIds: string[];
  windowWordCounts: number[];
  status: "available" | "unavailable";
  reason?: string;
  adaptationLabel: string;
}

export interface DocumentSummary {
  id: string;
  title: string;
  format: InputFormat;
  genre?: string;
  purpose?: string;
  wordCount: number;
  sentenceCount: number;
  paragraphCount: number;
  cadence: CadenceStats;
  mtld: MtldResult;
  punctuationPer1k: Record<PunctuationKey, number>;
  connectorRatePer1k: number;
  clicheRatePer1k: number;
  registerBand: "concise-direct" | "balanced-analytical" | "formal-elaborate";
  warnings: string[];
}

export interface RegisterObservation {
  documentId: string;
  documentTitle: string;
  band: "concise-direct" | "balanced-analytical" | "formal-elaborate";
  medianSentenceLength: number;
  q90SentenceLength: number;
  complexPunctPer1k: number;
  connectorPer1k: number;
  note: string;
}

export interface ForensicPattern {
  id: string;
  category: "cadence" | "punctuation" | "connector" | "starter" | "clause" | "paragraph";
  label: string;
  explanation: string;
  docSupport: number;
  totalDocuments: number;
  observedValue: string;
  supportingDocs: string[];
}

export interface LodoCheck {
  heldOutDocId: string;
  heldOutTitle: string;
  trainDocIds: string[];
  cadenceW1: number;
  jsDistance: number;
  burrowsDelta: number | null;
  cosineDelta: number | null;
  punctuationMeanAbsZ: number | null;
  alignmentIndex: number | null;
  note: string;
}

export interface ForensicReport {
  mode: "single-document" | "two-document-forensic" | "multi-document";
  crossGenreStability: "unverified" | "divergent-registers" | "consistent-within-sample";
  stabilitySummary: string;
  registerCeilingNote: string;
  registerObservations: RegisterObservation[];
  clauseRhythm: {
    heuristicLabel: string;
    meanClausesPerSentence: number;
    punctBoundaryShare: number;
    conjBoundaryShare: number;
    consecutiveAlternationRate: number;
    uniformRunRate: number;
  };
  recurrentPatterns: ForensicPattern[];
  singleDocumentHabits: ForensicPattern[];
  unsupportedFeatures: Array<{ feature: string; reason: string }>;
  lodoSensitivity: {
    status: "available" | "unavailable";
    reason?: string;
    checks: LodoCheck[];
    cadenceW1Spread: number | null;
    deltaSpread: number | null;
    instabilityFlag: boolean;
    summary: string;
  };
}

export interface ExemplarCard {
  id: string;
  docId: string;
  docTitle: string;
  paragraphIndex: number;
  role: ParagraphRole;
  wordCount: number;
  sentenceCount: number;
  meanSentLen: number;
  whyChosen: string;
  abstractPattern: string;
  crossDocSupportNote: string;
  /** Raw text is omitted in source-safe exports unless explicitly opted in. */
  text?: string;
  approvedForExport: boolean;
}

export interface StoredParagraphVector {
  id: string;
  docId: string;
  docTitle: string;
  docIndex: number;
  paragraphIndex: number;
  role: ParagraphRole;
  vector: ParagraphVector;
  textHash: string;
  /** Present only when profile was built with includeText: true. */
  text?: string;
}

export interface CalibrationBaseline {
  status: "calibrated" | "provisional" | "unavailable";
  basis: string;
  referenceWindowCount: number;
  cadenceW1Median: number | null;
  cadenceW1Iqr: number | null;
  deltaMedian: number | null;
  deltaIqr: number | null;
  compositeRawMedian: number | null;
  compositeRawIqr: number | null;
}

export interface VoiceProfile {
  schemaVersion: string;
  engineVersion: string;
  createdAt: string;
  label: string;
  sourceSafe: boolean;
  documentCount: number;
  totalWords: number;
  totalSentences: number;
  totalParagraphs: number;
  confidenceTier: "insufficient" | "single-document" | "two-document-forensic" | "multi-document";
  confidenceNote: string;
  documents: DocumentSummary[];
  cadence: CadenceStats;
  paragraphRhythm: ParagraphRhythmStats;
  lexical: MtldResult;
  punctuationPer1k: Record<PunctuationKey, number>;
  punctuationScale: Record<PunctuationKey, { median: number; mad: number; floor: number }>;
  punctuationCooccurrences: Array<{ pair: string; ratePer1kSentences: number; docSupport: number }>;
  functionWords: FunctionWordProfile;
  starters1: FrequencyEntry[];
  starters2: FrequencyEntry[];
  endings1: FrequencyEntry[];
  connectors: FrequencyEntry[];
  connectorInitialShare: number;
  connectorTotalPer1k: number;
  clicheBaselinePer1k: number;
  /** Descriptive structural bigrams only when sourceSafe=true; general bigrams only if explicitly requested. */
  descriptiveNgrams: FrequencyEntry[];
  forensic: ForensicReport;
  exemplars: ExemplarCard[];
  paragraphVectors: StoredParagraphVector[];
  calibration: CalibrationBaseline;
}

export interface BuildProfileOptions {
  label?: string;
  includeText?: boolean;
  maxExemplars?: number;
  includeDescriptiveNgrams?: boolean;
}

export interface FeatureDeviation {
  key: string;
  family: "cadence" | "function-words" | "punctuation" | "connectors" | "lexical";
  label: string;
  unit: string;
  observed: number | null;
  referenceCenter: number | null;
  referenceRange: [number, number] | null;
  signedZ: number | null;
  status: "available" | "unavailable";
  reason?: string;
}

export interface ClicheFlag {
  phrase: string;
  start: number;
  end: number;
  sentenceIndex: number;
  explanation: string;
}

export interface SentenceAudit {
  index: number;
  paragraphIndex: number;
  text: string;
  start: number;
  end: number;
  wordCount: number;
  severity: "aligned" | "mild" | "moderate" | "strong";
  driftScore: number;
  direction: "aligned" | "longer" | "shorter" | "punctuation-dense" | "connector-heavy" | "cliche-flag";
  reasons: string[];
  cliches: ClicheFlag[];
  lengthZ: number | null;
  punctDensityZ: number | null;
  connectorCount: number;
}

export interface FamilyScore {
  family: "cadence" | "function-words" | "punctuation" | "connectors" | "lexical";
  label: string;
  status: "available" | "unavailable";
  reason?: string;
  weight: number;
  effectiveWeight: number;
  rawDistance: number | null;
  normalizedPenalty: number | null;
  summary: string;
}

export interface AuditReport {
  schemaVersion: string;
  engineVersion: string;
  wordCount: number;
  sentenceCount: number;
  paragraphCount: number;
  /** Non-probability stylometric alignment score (0 = high drift, 100 = closely aligned). */
  alignmentIndex: number | null;
  alignmentStatus: "calibrated" | "provisional" | "unavailable";
  alignmentDisclaimer: string;
  rawCompositeDistance: number | null;
  coverage: number;
  supportedFamilies: number;
  totalFamilies: number;
  cadenceW1: number | null;
  cadenceJsDistance: number | null;
  burrowsDelta: number | null;
  cosineDelta: number | null;
  deltaAdaptationNote: string;
  draftCadence: CadenceStats;
  draftMtld: MtldResult;
  draftPunctuationPer1k: Record<PunctuationKey, number>;
  families: FamilyScore[];
  featureDeviations: FeatureDeviation[];
  sentences: SentenceAudit[];
  clicheFlags: ClicheFlag[];
  clicheRatePer1k: number;
  feedbackApplied: {
    applied: boolean;
    sampleCount: number;
    shrinkageWeight: number;
    note: string;
  };
  warnings: string[];
}

export interface AuditOptions {
  feedbackProfile?: FeedbackProfile | null;
  includeClicheInComposite?: boolean;
}

export interface ParagraphMatch {
  id: string;
  docId: string;
  docTitle: string;
  paragraphIndex: number;
  role: ParagraphRole;
  distance: number;
  similarityScore: number;
  reasons: [string, string];
  missingDimensions: string[];
  vector: ParagraphVector;
  text?: string;
  snippetUnavailableReason?: string;
}

export interface MatchOptions {
  topK?: number;
  excludeIdentical?: boolean;
}

export interface DiffBlock {
  action: "equal" | "replace" | "delete" | "insert";
  beforeSentences: string[];
  afterSentences: string[];
}

export interface StyleShiftSummary {
  wordCountDelta: number;
  sentenceCountDelta: number;
  meanSentenceLenDelta: number;
  burstinessDelta: number;
  commaPer1kDelta: number;
  semicolonPer1kDelta: number;
  emDashPer1kDelta: number;
  connectorPer1kDelta: number;
  clicheCountDelta: number;
}

export interface EditDiffReport {
  schemaVersion: string;
  sentenceSimilarityPct: number;
  unchangedSentences: number;
  changedBlocks: number;
  blocks: DiffBlock[];
  styleShifts: StyleShiftSummary;
  /** Content-free signature for deduplicating aggregate feedback updates. */
  pairSignature: string;
}

export interface FeedbackProfile {
  schemaVersion: string;
  engineVersion: string;
  updatedAt: string;
  sourceSafe: true;
  sampleCount: number;
  minSamplesToApply: number;
  shrinkageK: number;
  seenSignatures: string[];
  /** Raw directional observations stored as numbers only (no text or paths). */
  observations: {
    meanSentenceLenDelta: number[];
    commaPer1kDelta: number[];
    semicolonPer1kDelta: number[];
    emDashPer1kDelta: number[];
    connectorPer1kDelta: number[];
  };
  /** Shrunk robust target adjustments = median(obs) * n/(n+k) when n >= minSamples. */
  shrunkAdjustments: {
    meanSentenceLenDelta: number;
    commaPer1kDelta: number;
    semicolonPer1kDelta: number;
    emDashPer1kDelta: number;
    connectorPer1kDelta: number;
  };
  provenanceNote: string;
}

export interface VoiceSpecOptions {
  includeApprovedExamples?: boolean;
  approvedExemplarIds?: string[];
  targetRegister?: string;
}

export interface VoiceSpecExport {
  schemaVersion: string;
  engineVersion: string;
  sourceSafe: boolean;
  confidenceTier: VoiceProfile["confidenceTier"];
  confidenceNote: string;
  markdown: string;
  json: Record<string, unknown>;
}

export type GoalType = "motivation-letter" | "essay" | "email" | "report" | "custom";

export interface FactRequirement {
  id: string;
  label: string;
  /** Required literal tokens, figures, or named phrases that must remain in the draft. */
  mustInclude: string[];
  category: "accomplishment" | "metric" | "entity" | "qualifier" | "fit" | "constraint";
}

export interface TaskBrief {
  title: string;
  goalType: GoalType;
  task: string;
  audience: string;
  intendedEffect: string;
  format: string;
  targetWordRange: [number, number];
  requiredFacts: FactRequirement[];
  claimsToAvoid: string[];
  targetRegister: string;
}

export interface BlueprintSection {
  order: number;
  heading: string;
  job: string;
  suggestedWords: [number, number];
  linkedFactIds: string[];
}

export interface TaskBlueprint {
  schemaVersion: string;
  brief: TaskBrief;
  outline: BlueprintSection[];
  openFactQuestions: string[];
  automatedRubricChecks: string[];
  humanReviewChecklist: string[];
  selectedExemplars: Array<{
    id: string;
    role: ParagraphRole;
    abstractPattern: string;
    whyChosen: string;
    includedText?: string;
  }>;
  voiceSpec: VoiceSpecExport;
  markdown: string;
}

export interface FactCheckResult {
  factId: string;
  label: string;
  category: FactRequirement["category"];
  preserved: boolean;
  matchedTerms: string[];
  missingTerms: string[];
  supportingSentenceIndices: number[];
}

export interface QualityGateReport {
  automatedStatus: "pass" | "fail";
  wordCount: number;
  withinWordRange: boolean;
  targetWordRange: [number, number];
  factChecks: FactCheckResult[];
  preservedFactsCount: number;
  totalFactsCount: number;
  avoidedClaimsViolations: Array<{ claim: string; sentenceIndices: number[] }>;
  humanChecklist: Array<{ id: string; criterion: string; prompt: string }>;
  verdictExplanation: string;
}

export interface RevisionInstruction {
  id: string;
  priority: number;
  sentenceIndex: number;
  start: number;
  end: number;
  originalText: string;
  severity: SentenceAudit["severity"];
  reason: string;
  targetStyleChange: string;
  contentInvariants: string[];
  keepVerbatim: string[];
}

export interface RefinementPlan {
  schemaVersion: string;
  audit: AuditReport;
  qualityGate: QualityGateReport;
  instructions: RevisionInstruction[];
  protectedSentenceIndices: number[];
  markdown: string;
}

export interface RevisionComparison {
  beforeAudit: AuditReport;
  afterAudit: AuditReport;
  beforeQuality: QualityGateReport | null;
  afterQuality: QualityGateReport | null;
  diff: EditDiffReport;
  commonFamilies: FamilyScore["family"][];
  comparableDistanceBefore: number | null;
  comparableDistanceAfter: number | null;
  comparableDistanceDelta: number | null;
  alignmentDelta: number | null;
  droppedFacts: FactCheckResult[];
  newlyViolatedClaims: string[];
  recommendation: "accept" | "review-mixed" | "reject-substance-loss" | "no-material-improvement";
  rationale: string;
}

import type { AuditReport, FeatureDeviation, VoiceProfile } from "@prosegrain/core";

/** Same thresholds the engine uses for its own severity bands. */
const DRIFT = 1.1;

export type FindingKind = "length" | "connectors" | "phrases" | "punctuation" | "small-words";

export interface Finding {
  kind: FindingKind;
  title: string;
  measures: string;
  sure: string;
  /** Why there is nothing to draw, in the engine's words. */
  missing: string | null;
  weight: number;
}

const n0 = (n: number) => Math.round(n).toLocaleString("en");
const n1 = (n: number) => (n >= 10 ? n0(n) : String(Math.round(n * 10) / 10));
const plural = (n: number, one: string, many = `${one}s`) => `${n0(n)} ${n === 1 ? one : many}`;

export function feature(audit: AuditReport, key: string): FeatureDeviation | null {
  const d = audit.featureDeviations.find((f) => f.key === key);
  return d && d.status === "available" && d.signedZ !== null ? d : null;
}

function sureness(profile: VoiceProfile, audit: AuditReport): string {
  const basis = `${plural(profile.totalSentences, "sentence")} of yours against ${plural(audit.sentenceCount, "sentence")} of draft`;
  if (profile.documentCount === 1) return `Tentative. ${basis}, all from one sample, so a habit and a topic look the same here.`;
  if (audit.alignmentStatus !== "calibrated") return `Provisional. ${basis}, from ${plural(profile.documentCount, "sample")}. That shows what these pieces share, not how you always write.`;
  return `Fairly sure. ${basis}, checked across ${plural(profile.documentCount, "sample")}.`;
}

const tier = (profile: VoiceProfile, audit: AuditReport) =>
  profile.documentCount === 1 ? "Tentative" : audit.alignmentStatus === "calibrated" ? "Fairly sure" : "Provisional";

export function buildFindings(profile: VoiceProfile, audit: AuditReport): Finding[] {
  if (profile.documentCount === 0 || audit.wordCount === 0) return [];
  const sure = sureness(profile, audit);
  const level = tier(profile, audit);
  const seen = (per1k: number) => Math.round((per1k * profile.totalWords) / 1000);
  const why = (family: string) =>
    audit.featureDeviations.find((f) => f.family === family && f.status === "unavailable")?.reason ??
    audit.families.find((f) => f.family === family)?.reason ??
    "Not enough text to compare.";
  const out: Finding[] = [];

  const len = feature(audit, "cadence.median");
  const [mine, theirs] = [profile.cadence.median, audit.draftCadence.median];
  out.push({
    kind: "length",
    title: !len
      ? "Too few sentences to compare length"
      : Math.abs(len.signedZ!) < DRIFT
        ? `Sentence length matches: about ${n0(theirs)} words, as in your samples`
        : `You usually stop after ${n0(mine)} words. The draft goes on for ${n0(theirs)}.`,
    measures: "Words in each sentence. The shape is your samples, and each dot is one sentence of the draft.",
    sure,
    missing: len ? null : why("cadence"),
    weight: len ? Math.abs(len.signedZ!) : -1,
  });

  const con = feature(audit, "connectors.rate");
  out.push({
    kind: "connectors",
    title: !con
      ? "Not enough text to count connecting words"
      : Math.abs(con.signedZ!) < DRIFT
        ? "Connecting words turn up about as often as in your samples"
        : con.signedZ! > 0
          ? "The draft announces its turns. You mostly just take them."
          : "You signpost more than this draft does",
    measures: "Words such as “furthermore” and “however”, counted for every 1,000 words of text.",
    sure: `${level}. Your samples hold ${plural(seen(profile.connectorTotalPer1k), "such word")} in ${n0(profile.totalWords)}, so one more or less would move this.`,
    missing: con ? null : why("connectors"),
    weight: con ? Math.abs(con.signedZ!) - 0.3 : -1,
  });

  const flags = audit.clicheFlags.length;
  out.push({
    kind: "phrases",
    title: flags === 0 ? "No stock phrases found" : `${plural(flags, "stock phrase")} in ${n0(audit.wordCount)} words${profile.clicheBaselinePer1k === 0 ? ". Your samples have none." : ""}`,
    measures: "Matches against a fixed list of worn phrases. Each mark shows where one falls between the first word and the last.",
    sure: "Certain that the words are there. Whether they are wrong for this piece is your call.",
    missing: null,
    weight: flags === 0 ? 0 : Math.min(3.5, 1 + audit.clicheRatePer1k / 15),
  });

  const punct = audit.featureDeviations.filter((f) => f.family === "punctuation" && f.signedZ !== null);
  const top = [...punct].sort((a, b) => Math.abs(b.signedZ!) - Math.abs(a.signedZ!))[0];
  out.push({
    kind: "punctuation",
    title: !top
      ? "Not enough text to compare punctuation"
      : Math.abs(top.signedZ!) < DRIFT
        ? "Punctuation sits close to yours"
        : top.signedZ! < 0
          ? `${top.observed === 0 ? "None" : "Few"} of your ${top.label.toLowerCase().replace("em-dashes", "dashes")} made it into the draft`
          : `The draft uses more ${top.label.toLowerCase().replace("em-dashes", "dashes")} than you do`,
    measures: "Each mark, counted for every 1,000 words. The line joins your rate to the draft’s.",
    sure: `${level}. Your samples hold ${plural(seen(profile.punctuationPer1k.commas), "comma")}, but the rarer marks rest on a handful of cases.`,
    missing: top ? null : why("punctuation"),
    weight: top ? Math.abs(top.signedZ!) - 0.02 : -1,
  });

  const small = feature(audit, "functionWords.burrowsDelta");
  const inside = small && small.observed! <= small.referenceRange![1];
  out.push({
    kind: "small-words",
    title: !small ? "Too short to compare the small words" : inside ? "The small words still sound like you" : "The small words have shifted too",
    measures: "How far the mix of words like “the”, “of” and “but” is from yours (Burrows’ Delta). The band is how far your own samples sit from each other.",
    sure: `${level}. This measure steadies at a few thousand words, and you have given it ${n0(profile.totalWords)}.`,
    missing: small ? null : why("function-words"),
    weight: small ? Math.abs(small.signedZ!) : -1,
  });

  return out.sort((a, b) => b.weight - a.weight);
}

const join = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** One sentence about the samples, one about the draft. Says so when there is too little to go on. */
export function buildVerdict(profile: VoiceProfile, audit: AuditReport): string {
  if (profile.documentCount === 0) return "Add something you wrote, and this page will describe how you write.";
  const m = profile.cadence.median;
  const traits = [
    m < 14 ? "short sentences" : m < 21 ? "middling sentences" : "long sentences",
    profile.connectorTotalPer1k < 8 ? "few connecting words" : "plenty of connecting words",
  ];
  const samples = profile.documentCount === 1 ? `Your sample has ${join(traits)}.` : `Your samples share ${join(traits)}.`;
  if (profile.confidenceTier === "insufficient") return "There isn’t enough of your writing here to describe a voice yet.";
  if (audit.wordCount === 0) return `${samples} Add a draft to compare.`;

  const len = feature(audit, "cadence.median");
  const con = feature(audit, "connectors.rate");
  const drift: string[] = [];
  if (len && Math.abs(len.signedZ!) >= DRIFT) drift.push(len.signedZ! > 0 ? "runs long" : "runs shorter than you do");
  if (con && Math.abs(con.signedZ!) >= DRIFT) drift.push(con.signedZ! > 0 ? "signposts every turn" : "skips your signposts");
  if (audit.clicheFlags.length >= 3 && audit.clicheRatePer1k > profile.clicheBaselinePer1k + 5) drift.push("leans on stock phrases");
  if (drift.length) return `${samples} The draft ${join(drift)}.`;
  if (!len) return `${samples} The draft is too short to judge against them.`;
  return `${samples} The draft keeps close to both.`;
}

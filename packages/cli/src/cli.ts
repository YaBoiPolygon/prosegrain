#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  PROSEGRAIN_VERSION,
  auditDraft,
  buildBlueprint,
  buildProfile,
  buildRefinementPlan,
  compareRevisions,
  diffEdits,
  exportVoiceSpec,
  matchParagraphs,
  toSourceSafeProfile,
  updateFeedbackProfile,
  validateProfile,
  type DocumentInput,
  type FeedbackProfile,
  type GoalType,
  type TaskBrief,
  type VoiceProfile,
} from "@prosegrain/core";
import { extractDocumentFromBytes } from "@prosegrain/core/extract";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  const command = argv[0] ?? "help";

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        flags.set(arg.slice(2, eqIdx), arg.slice(eqIdx + 1));
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, true);
        }
      }
    } else if (arg === "-v") {
      flags.set("version", true);
    } else if (arg === "-h") {
      flags.set("help", true);
    } else {
      positionals.push(arg);
    }
  }

  return { command, positionals, flags };
}

function getStringFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function getBoolFlag(flags: Map<string, string | boolean>, key: string): boolean {
  return flags.get(key) === true || flags.get(key) === "true";
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readInputFileAsText(filePath: string): Promise<{ title: string; text: string; format: DocumentInput["format"]; warnings: string[] }> {
  if (filePath === "-") {
    const text = await readStdinText();
    return { title: "stdin", text, format: "paste", warnings: [] };
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const bytes = fs.readFileSync(resolved);
  const baseName = path.basename(resolved);
  const ext = path.extname(baseName).toLowerCase();
  if (ext === ".txt" || ext === ".md" || ext === ".markdown" || ext === ".docx" || ext === ".pdf") {
    const outcome = await extractDocumentFromBytes(baseName, new Uint8Array(bytes));
    if (!outcome.ok) {
      throw new Error(`${baseName}: ${outcome.error} ${outcome.guidance}`);
    }
    return {
      title: baseName,
      text: outcome.text,
      format: outcome.format,
      warnings: outcome.warnings,
    };
  }
  // Fallback for extensionless UTF-8 text files
  return {
    title: baseName,
    text: bytes.toString("utf8"),
    format: "txt",
    warnings: [],
  };
}

function loadProfileFromFile(profilePath: string): VoiceProfile {
  const resolved = path.resolve(profilePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Profile file not found: ${profilePath}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8")) as unknown;
  const validated = validateProfile(raw);
  if (!validated.ok) {
    throw new Error(`Invalid profile JSON (${profilePath}): ${validated.error}`);
  }
  return validated.profile;
}

function loadFeedbackFromFile(feedbackPath: string | undefined): FeedbackProfile | null {
  if (!feedbackPath) return null;
  const resolved = path.resolve(feedbackPath);
  if (!fs.existsSync(resolved)) return null;
  return JSON.parse(fs.readFileSync(resolved, "utf8")) as FeedbackProfile;
}

function loadBriefFromFlagsOrFile(flags: Map<string, string | boolean>): TaskBrief {
  const briefPath = getStringFlag(flags, "brief");
  if (briefPath) {
    const resolved = path.resolve(briefPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Brief file not found: ${briefPath}`);
    }
    return JSON.parse(fs.readFileSync(resolved, "utf8")) as TaskBrief;
  }

  const lengthFlag = getStringFlag(flags, "length") ?? "250-400";
  const parts = lengthFlag.split(/[-,]/).map((s) => Number.parseInt(s.trim(), 10));
  const minW = Number.isFinite(parts[0]) ? parts[0]! : 250;
  const maxW = Number.isFinite(parts[1]) ? parts[1]! : 400;

  const factsRaw = getStringFlag(flags, "facts");
  let requiredFacts: TaskBrief["requiredFacts"] = [];
  if (factsRaw) {
    requiredFacts = JSON.parse(factsRaw) as TaskBrief["requiredFacts"];
  }

  const avoidRaw = getStringFlag(flags, "avoid");
  const claimsToAvoid = avoidRaw ? avoidRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];

  const goal = (getStringFlag(flags, "goal") ?? "motivation-letter") as GoalType;
  return {
    title: getStringFlag(flags, "title") ?? "Writing Task",
    goalType: goal,
    task: getStringFlag(flags, "task") ?? "Draft a clear, evidence-backed piece in the author's voice.",
    audience: getStringFlag(flags, "audience") ?? "Technical or academic reviewers",
    intendedEffect: getStringFlag(flags, "effect") ?? "Communicate concrete evidence clearly without boilerplate",
    format: getStringFlag(flags, "format") ?? "Structured prose",
    targetWordRange: [minW, maxW],
    requiredFacts,
    claimsToAvoid,
    targetRegister: getStringFlag(flags, "register") ?? "Balanced analytical prose",
  };
}

function writeOutput(content: string, outPath?: string): void {
  if (outPath) {
    fs.writeFileSync(path.resolve(outPath), content, "utf8");
  } else {
    process.stdout.write(content.endsWith("\n") ? content : content + "\n");
  }
}

function printHelp(): void {
  const help = `Prosegrain v${PROSEGRAIN_VERSION} — Local computational stylometry & personal voice alignment CLI

Usage:
  prosegrain profile <files...> [--out profile.json] [--include-text] [--label name] [--json]
  prosegrain audit <draft|-> --profile <profile.json> [--feedback feedback.json] [--json]
  prosegrain match <draft|-> --profile <profile.json> [--top 5] [--json]
  prosegrain diff <before> <after> [--record-feedback feedback.json --confirm-style] [--json]
  prosegrain export <profile.json> [--format md|json] [--include-examples] [--out spec.md]
  prosegrain blueprint --profile <profile.json> [--brief brief.json | --task "..." --audience "..."] [--include-examples] [--out blueprint.md] [--json]
  prosegrain refine <draft|-> --profile <profile.json> --brief <brief.json> [--out instructions.md] [--json]
  prosegrain verify-revision <before> <after> --profile <profile.json> [--brief brief.json] [--json]

Notes:
  - Supports .txt, .md, .docx, and text-based .pdf inputs locally with zero API keys or network calls.
  - Exported profiles and feedback files are source-safe by default (no raw text or local paths).
  - Exit codes: 0 = success, 1 = error, 2 = substance regression rejected by quality gate.
`;
  process.stdout.write(help);
}

export async function runCli(argv: string[]): Promise<number> {
  try {
    if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
      printHelp();
      return 0;
    }
    if (argv[0] === "--version" || argv[0] === "-v") {
      process.stdout.write(`prosegrain ${PROSEGRAIN_VERSION}\n`);
      return 0;
    }

    const { command, positionals, flags } = parseArgs(argv);
    if (getBoolFlag(flags, "help")) {
      printHelp();
      return 0;
    }
    const asJson = getBoolFlag(flags, "json");
    const outPath = getStringFlag(flags, "out");

    switch (command) {
      case "profile": {
        if (positionals.length === 0) {
          throw new Error("Usage: prosegrain profile <files...> (pass '-' for stdin)");
        }
        const docs: DocumentInput[] = [];
        for (let i = 0; i < positionals.length; i++) {
          const loaded = await readInputFileAsText(positionals[i]!);
          docs.push({
            id: `doc-${i + 1}`,
            title: loaded.title,
            text: loaded.text,
            format: loaded.format,
            warnings: loaded.warnings,
          });
        }
        const includeText = getBoolFlag(flags, "include-text");
        const built = buildProfile(docs, {
          label: getStringFlag(flags, "label"),
          includeText,
        });
        const outputProfile = includeText ? built : toSourceSafeProfile(built);
        const serialized = JSON.stringify(outputProfile, null, 2);

        if (outPath) {
          writeOutput(serialized, outPath);
        }
        if (asJson || !outPath) {
          writeOutput(serialized);
        } else {
          process.stdout.write(
            `Built ${outputProfile.confidenceTier} profile from ${outputProfile.documentCount} doc(s) (${outputProfile.totalWords} words, ${outputProfile.totalSentences} sentences).\n` +
              `Source-safe: ${outputProfile.sourceSafe ? "yes (no raw text or paths)" : "no (text included)"}\n` +
              `Saved to ${outPath}\n`
          );
        }
        return 0;
      }

      case "audit": {
        const draftArg = positionals[0];
        const profileArg = getStringFlag(flags, "profile");
        if (!draftArg || !profileArg) {
          throw new Error("Usage: prosegrain audit <draft|-> --profile <profile.json> [--feedback file.json] [--json]");
        }
        const profile = loadProfileFromFile(profileArg);
        const feedback = loadFeedbackFromFile(getStringFlag(flags, "feedback"));
        const draft = await readInputFileAsText(draftArg);
        const report = auditDraft(draft.text, profile, { feedbackProfile: feedback });

        if (asJson) {
          writeOutput(JSON.stringify(report, null, 2), outPath);
          return 0;
        }

        const lines = [
          `Prosegrain Draft Audit (${draft.title})`,
          `  Alignment Index: ${report.alignmentIndex !== null ? `${report.alignmentIndex}/100 (${report.alignmentStatus})` : "Unavailable"}`,
          `  Raw Composite Distance: ${report.rawCompositeDistance ?? "n/a"} (coverage: ${report.supportedFamilies}/${report.totalFamilies} families)`,
          `  Cadence: W1 = ${report.cadenceW1 ?? "n/a"} words, JS = ${report.cadenceJsDistance ?? "n/a"} (draft median ${report.draftCadence.median}w vs ref ${profile.cadence.median}w)`,
          `  Function-Word Delta: Burrows = ${report.burrowsDelta ?? "n/a"}, Cosine = ${report.cosineDelta ?? "n/a"}`,
          `  Lexical MTLD (0.72): ${report.draftMtld.value ?? "unavailable"}`,
          `  Editorial Cliché Flags: ${report.clicheFlags.length} (${report.clicheRatePer1k}/1k words)`,
          `  Disclaimer: ${report.alignmentDisclaimer}`,
        ];
        const flagged = report.sentences.filter((s) => s.severity === "strong" || s.severity === "moderate");
        if (flagged.length > 0) {
          lines.push("", `Top Flagged Sentences (${flagged.length}):`);
          for (const s of flagged.slice(0, 5)) {
            lines.push(`  [S${s.index + 1} · ${s.severity}] ${s.reasons[0]}`);
            lines.push(`    "${s.text}"`);
          }
        }
        writeOutput(lines.join("\n"), outPath);
        return 0;
      }

      case "match": {
        const draftArg = positionals[0];
        const profileArg = getStringFlag(flags, "profile");
        if (!draftArg || !profileArg) {
          throw new Error("Usage: prosegrain match <draft|-> --profile <profile.json> [--top 5] [--json]");
        }
        const profile = loadProfileFromFile(profileArg);
        const draft = await readInputFileAsText(draftArg);
        const topK = Number.parseInt(getStringFlag(flags, "top") ?? "5", 10) || 5;
        const matches = matchParagraphs(draft.text, profile, { topK });

        if (asJson) {
          writeOutput(JSON.stringify(matches, null, 2), outPath);
          return 0;
        }

        const lines = [`Top ${matches.length} Structural Paragraph Matches:`];
        for (let i = 0; i < matches.length; i++) {
          const m = matches[i]!;
          lines.push(
            `\n[${i + 1}] ${m.docTitle} · paragraph #${m.paragraphIndex + 1} (${m.role}) — structural distance ${m.distance} (sim ${m.similarityScore})`,
            `    - ${m.reasons[0]}`,
            `    - ${m.reasons[1]}`,
            m.text ? `    "${m.text}"` : `    (${m.snippetUnavailableReason})`
          );
        }
        writeOutput(lines.join("\n"), outPath);
        return 0;
      }

      case "diff": {
        const beforeArg = positionals[0];
        const afterArg = positionals[1];
        if (!beforeArg || !afterArg) {
          throw new Error("Usage: prosegrain diff <before> <after> [--record-feedback file.json --confirm-style] [--json]");
        }
        const before = await readInputFileAsText(beforeArg);
        const after = await readInputFileAsText(afterArg);
        const report = diffEdits(before.text, after.text);

        const fbPath = getStringFlag(flags, "record-feedback");
        let fbOutcome: { recorded: boolean; reason: string; sampleCount: number } | null = null;
        if (fbPath) {
          const existing = loadFeedbackFromFile(fbPath);
          const updated = updateFeedbackProfile(existing, report, {
            confirmStyleOnly: getBoolFlag(flags, "confirm-style"),
          });
          if (updated.recorded) {
            fs.writeFileSync(path.resolve(fbPath), JSON.stringify(updated.profile, null, 2) + "\n", "utf8");
          }
          fbOutcome = {
            recorded: updated.recorded,
            reason: updated.reason,
            sampleCount: updated.profile.sampleCount,
          };
        }

        if (asJson) {
          writeOutput(JSON.stringify({ diff: report, feedback: fbOutcome }, null, 2), outPath);
          return 0;
        }

        const lines = [
          `Prosegrain Edit Diff (${before.title} -> ${after.title})`,
          `  Sentence similarity: ${report.sentenceSimilarityPct}% (${report.unchangedSentences} unchanged, ${report.changedBlocks} change block(s))`,
          `  Word delta: ${report.styleShifts.wordCountDelta >= 0 ? "+" : ""}${report.styleShifts.wordCountDelta}`,
          `  Mean sentence length delta: ${report.styleShifts.meanSentenceLenDelta >= 0 ? "+" : ""}${report.styleShifts.meanSentenceLenDelta} words`,
          `  Punctuation delta (/1k): commas ${report.styleShifts.commaPer1kDelta}, semicolons ${report.styleShifts.semicolonPer1kDelta}, em-dashes ${report.styleShifts.emDashPer1kDelta}`,
          `  Connector delta (/1k): ${report.styleShifts.connectorPer1kDelta}, cliché delta: ${report.styleShifts.clicheCountDelta}`,
        ];
        if (fbOutcome) {
          lines.push(`  Feedback profile: ${fbOutcome.reason}`);
        }
        writeOutput(lines.join("\n"), outPath);
        return 0;
      }

      case "export": {
        const profileArg = positionals[0];
        if (!profileArg) {
          throw new Error("Usage: prosegrain export <profile.json> [--format md|json] [--include-examples] [--out file]");
        }
        const profile = loadProfileFromFile(profileArg);
        const fmt = (getStringFlag(flags, "format") ?? "md").toLowerCase();
        const spec = exportVoiceSpec(profile, {
          includeApprovedExamples: getBoolFlag(flags, "include-examples"),
          targetRegister: getStringFlag(flags, "register"),
        });
        if (fmt === "json" || asJson) {
          writeOutput(JSON.stringify(spec.json, null, 2), outPath);
        } else {
          writeOutput(spec.markdown, outPath);
        }
        return 0;
      }

      case "blueprint": {
        const profileArg = getStringFlag(flags, "profile");
        if (!profileArg) {
          throw new Error("Usage: prosegrain blueprint --profile <profile.json> [--brief brief.json] [--out file] [--json]");
        }
        const profile = loadProfileFromFile(profileArg);
        const brief = loadBriefFromFlagsOrFile(flags);
        const bp = buildBlueprint(profile, brief, {
          includeApprovedExamples: getBoolFlag(flags, "include-examples"),
        });
        if (asJson) {
          writeOutput(JSON.stringify(bp, null, 2), outPath);
        } else {
          writeOutput(bp.markdown, outPath);
        }
        return 0;
      }

      case "refine": {
        const draftArg = positionals[0];
        const profileArg = getStringFlag(flags, "profile");
        if (!draftArg || !profileArg) {
          throw new Error("Usage: prosegrain refine <draft|-> --profile <profile.json> [--brief brief.json] [--out file] [--json]");
        }
        const profile = loadProfileFromFile(profileArg);
        const brief = loadBriefFromFlagsOrFile(flags);
        const draft = await readInputFileAsText(draftArg);
        const plan = buildRefinementPlan(draft.text, profile, brief);
        if (asJson) {
          writeOutput(JSON.stringify(plan, null, 2), outPath);
        } else {
          writeOutput(plan.markdown, outPath);
        }
        return 0;
      }

      case "verify-revision": {
        const beforeArg = positionals[0];
        const afterArg = positionals[1];
        const profileArg = getStringFlag(flags, "profile");
        if (!beforeArg || !afterArg || !profileArg) {
          throw new Error("Usage: prosegrain verify-revision <before> <after> --profile <profile.json> [--brief brief.json] [--json]");
        }
        const profile = loadProfileFromFile(profileArg);
        const brief = flags.has("brief") ? loadBriefFromFlagsOrFile(flags) : undefined;
        const before = await readInputFileAsText(beforeArg);
        const after = await readInputFileAsText(afterArg);
        const cmp = compareRevisions(before.text, after.text, profile, brief);

        if (asJson) {
          writeOutput(JSON.stringify(cmp, null, 2), outPath);
        } else {
          const lines = [
            `Prosegrain Revision Verification: ${cmp.recommendation.toUpperCase()}`,
            `  Comparable distance (${cmp.commonFamilies.length} families): ${cmp.comparableDistanceBefore ?? "n/a"} -> ${cmp.comparableDistanceAfter ?? "n/a"} (delta ${cmp.comparableDistanceDelta ?? "n/a"})`,
            `  Alignment index: ${cmp.beforeAudit.alignmentIndex ?? "n/a"} -> ${cmp.afterAudit.alignmentIndex ?? "n/a"}`,
            `  Dropped facts: ${cmp.droppedFacts.length}`,
            `  Rationale: ${cmp.rationale}`,
          ];
          writeOutput(lines.join("\n"), outPath);
        }
        return cmp.recommendation === "reject-substance-loss" ? 2 : 0;
      }

      default:
        throw new Error(`Unknown command "${command}". Run "prosegrain --help" for available commands.`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`prosegrain error: ${msg}\n`);
    return 1;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  (import.meta.url === `file://${path.resolve(process.argv[1])}` ||
    import.meta.url === `file://${process.argv[1]}`);

if (isMain) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code));
}

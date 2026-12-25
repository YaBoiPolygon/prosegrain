#!/usr/bin/env node
/**
 * Prosegrain Stdio MCP Server (@prosegrain/mcp)
 *
 * Security & privacy contract:
 * - Zero arbitrary file reads in tool arguments. Tools accept either inline
 *   validated profile JSON or use ONE explicitly pinned local profile passed
 *   via `--profile <file>` at server launch.
 * - Zero network calls, zero LLM calls, zero telemetry.
 * - Strict stdio hygiene: JSON-RPC traffic exclusively on stdout; diagnostics
 *   go strictly to stderr.
 */
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  PROSEGRAIN_VERSION,
  auditDraft,
  buildProfile,
  compareRevisions,
  exportVoiceSpec,
  matchParagraphs,
  validateProfile,
  type TaskBrief,
  type VoiceProfile,
} from "@prosegrain/core";

const MAX_INLINE_TEXT_CHARS = 250_000;
const MAX_PROFILE_JSON_BYTES = 2_000_000;

function parseStartupProfilePath(argv: string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--profile") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing path after --profile");
      }
      return path.resolve(next);
    }
  }
  return null;
}

function loadPinnedProfile(profilePath: string): VoiceProfile {
  const stat = fs.statSync(profilePath);
  if (!stat.isFile()) {
    throw new Error(`--profile target is not a regular file: ${profilePath}`);
  }
  if (stat.size > MAX_PROFILE_JSON_BYTES) {
    throw new Error(`Profile exceeds ${MAX_PROFILE_JSON_BYTES} byte cap.`);
  }
  const raw = JSON.parse(fs.readFileSync(profilePath, "utf8")) as unknown;
  const check = validateProfile(raw);
  if (!check.ok) {
    throw new Error(`Invalid Prosegrain profile: ${check.error}`);
  }
  return check.profile;
}

function resolveProfile(
  inlineProfile: unknown,
  pinnedProfile: VoiceProfile | null
): { ok: true; profile: VoiceProfile } | { ok: false; error: string } {
  if (inlineProfile !== undefined) {
    const check = validateProfile(inlineProfile);
    if (!check.ok) {
      return {
        ok: false,
        error: `Invalid inline profile JSON: ${check.error}`,
      };
    }
    return { ok: true, profile: check.profile };
  }
  if (pinnedProfile) {
    return { ok: true, profile: pinnedProfile };
  }
  return {
    ok: false,
    error:
      "No voice profile available. Pass inline `profile` JSON or launch prosegrain-mcp with `--profile <path-to-profile.json>`.",
  };
}

const FactRequirementSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(240),
  mustInclude: z.array(z.string().min(1).max(120)).min(1).max(12),
  category: z.enum(["accomplishment", "metric", "entity", "qualifier", "fit", "constraint"]),
});

const TaskBriefSchema = z.object({
  title: z.string().min(1).max(200),
  goalType: z.enum(["motivation-letter", "essay", "email", "report", "custom"]),
  task: z.string().min(1).max(1000),
  audience: z.string().min(1).max(400),
  intendedEffect: z.string().min(1).max(400),
  format: z.string().min(1).max(200),
  targetWordRange: z.tuple([z.number().int().min(10), z.number().int().max(50000)]),
  requiredFacts: z.array(FactRequirementSchema).max(40),
  claimsToAvoid: z.array(z.string().min(1).max(160)).max(30),
  targetRegister: z.string().min(1).max(120),
});

async function main(): Promise<void> {
  const startupProfilePath = parseStartupProfilePath(process.argv.slice(2));
  const pinnedProfile = startupProfilePath ? loadPinnedProfile(startupProfilePath) : null;

  const server = new McpServer({
    name: "prosegrain",
    version: PROSEGRAIN_VERSION,
  });

  // 1. Build a source-safe voice profile from inline prose documents
  server.tool(
    "prosegrain_build_profile",
    "Build a deterministic computational stylometry VoiceProfile from inline reference documents (source-safe by default; zero file reads or external calls).",
    {
      documents: z
        .array(
          z.object({
            id: z.string().min(1).max(80),
            title: z.string().min(1).max(200),
            text: z.string().min(1).max(MAX_INLINE_TEXT_CHARS),
            genre: z.string().max(120).optional(),
            purpose: z.string().max(300).optional(),
          })
        )
        .min(1)
        .max(12),
      label: z.string().max(120).optional(),
      includeText: z.boolean().optional().default(false),
    },
    async ({ documents, label, includeText }) => {
      const profile = buildProfile(documents, { label, includeText });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(profile, null, 2),
          },
        ],
      };
    }
  );

  // 2. Audit a draft against a voice profile
  server.tool(
    "prosegrain_audit_draft",
    "Audit an inline draft against a VoiceProfile (pinned via --profile or passed inline). Returns alignment index, raw distances, sentence-level drift spans, and editorial cliché flags. Never an AI detector or authorship probability.",
    {
      draft: z.string().min(1).max(MAX_INLINE_TEXT_CHARS),
      profile: z.record(z.unknown()).optional(),
    },
    async ({ draft, profile: inlineProfile }) => {
      const resolved = resolveProfile(inlineProfile, pinnedProfile);
      if (!resolved.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: resolved.error }],
        };
      }
      const report = auditDraft(draft, resolved.profile);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(report, null, 2),
          },
        ],
      };
    }
  );

  // 3. Structural paragraph retrieval
  server.tool(
    "prosegrain_match_paragraphs",
    "Retrieve closest structural reference paragraphs from a VoiceProfile by cadence, punctuation, and function-word structure (not keyword overlap).",
    {
      draft: z.string().min(1).max(MAX_INLINE_TEXT_CHARS),
      profile: z.record(z.unknown()).optional(),
      topK: z.number().int().min(1).max(10).optional().default(3),
      excludeIdentical: z.boolean().optional().default(true),
    },
    async ({ draft, profile: inlineProfile, topK, excludeIdentical }) => {
      const resolved = resolveProfile(inlineProfile, pinnedProfile);
      if (!resolved.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: resolved.error }],
        };
      }
      const matches = matchParagraphs(draft, resolved.profile, { topK, excludeIdentical });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ matchCount: matches.length, matches }, null, 2),
          },
        ],
      };
    }
  );

  // 4. Deterministic source-safe Voice Spec export
  server.tool(
    "prosegrain_export_voice_spec",
    "Export a deterministic, source-safe Voice Specification (Markdown or JSON) from a VoiceProfile.",
    {
      profile: z.record(z.unknown()).optional(),
      format: z.enum(["markdown", "json"]).optional().default("markdown"),
      includeApprovedExamples: z.boolean().optional().default(false),
      targetRegister: z.string().max(120).optional(),
    },
    async ({ profile: inlineProfile, format, includeApprovedExamples, targetRegister }) => {
      const resolved = resolveProfile(inlineProfile, pinnedProfile);
      if (!resolved.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: resolved.error }],
        };
      }
      const spec = exportVoiceSpec(resolved.profile, {
        includeApprovedExamples,
        targetRegister,
      });
      return {
        content: [
          {
            type: "text",
            text: format === "json" ? JSON.stringify(spec.json, null, 2) : spec.markdown,
          },
        ],
      };
    }
  );

  // 5. Quality-gated before/after revision verification
  server.tool(
    "prosegrain_verify_revision",
    "Compare a before/after draft revision on like-for-like stylometric coverage AND independently enforce substantive Quality Gate checks against a TaskBrief. Rejects substance loss even when style improves.",
    {
      beforeDraft: z.string().min(1).max(MAX_INLINE_TEXT_CHARS),
      afterDraft: z.string().min(1).max(MAX_INLINE_TEXT_CHARS),
      brief: TaskBriefSchema,
      profile: z.record(z.unknown()).optional(),
    },
    async ({ beforeDraft, afterDraft, brief, profile: inlineProfile }) => {
      const resolved = resolveProfile(inlineProfile, pinnedProfile);
      if (!resolved.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: resolved.error }],
        };
      }
      const comparison = compareRevisions(
        beforeDraft,
        afterDraft,
        resolved.profile,
        brief as TaskBrief
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(comparison, null, 2),
          },
        ],
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[prosegrain-mcp] Ready on stdio (v${PROSEGRAIN_VERSION}, pinned profile: ${pinnedProfile ? "loaded" : "none"}).`
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[prosegrain-mcp] Fatal startup error: ${message}`);
  process.exit(1);
});

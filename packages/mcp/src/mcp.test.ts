import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SYNTHETIC_TWO_DOC_DEMO, buildProfile } from "@prosegrain/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_BIN = path.resolve(__dirname, "server.js");

describe("@prosegrain/mcp stdio protocol & security verification", () => {
  it("lists schema-validated tools with zero file-path parameters and executes audit, match, spec, verify-revision, and build-profile via a temporary MCP client registration config", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prosegrain-mcp-test-"));
    try {
      // 1. Write a source-safe local profile and a temporary T3/provider MCP registration config
      const profile = buildProfile(SYNTHETIC_TWO_DOC_DEMO.documents, { includeText: false });
      const profilePath = path.join(tmpDir, "voice-profile.json");
      fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), "utf8");

      const tempMcpConfig = {
        mcpServers: {
          prosegrain: {
            command: process.execPath,
            args: [SERVER_BIN, "--profile", profilePath],
          },
        },
      };
      const configPath = path.join(tmpDir, "mcp-config.json");
      fs.writeFileSync(configPath, JSON.stringify(tempMcpConfig, null, 2), "utf8");

      // Parse the temporary config back as a client/provider harness would
      const loadedConfig = JSON.parse(fs.readFileSync(configPath, "utf8")) as typeof tempMcpConfig;
      const entry = loadedConfig.mcpServers.prosegrain;

      const transport = new StdioClientTransport({
        command: entry.command,
        args: entry.args,
        stderr: "pipe",
      });

      const client = new Client(
        { name: "prosegrain-mcp-verifier", version: "0.1.0" },
        { capabilities: {} }
      );

      await client.connect(transport);
      try {
        // 2. Verify tools/list and verify NO tool exposes arbitrary path parameters
        const { tools } = await client.listTools();
        const names = tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
          "prosegrain_audit_draft",
          "prosegrain_build_profile",
          "prosegrain_export_voice_spec",
          "prosegrain_match_paragraphs",
          "prosegrain_verify_revision",
        ]);

        for (const tool of tools) {
          const propSchemas = (tool.inputSchema.properties as Record<string, { type?: string }>) ?? {};
          for (const [p, schema] of Object.entries(propSchemas)) {
            assert.ok(
              !/path|filepath|filename|\bfile\b|dir|url/i.test(p),
              `Tool ${tool.name} must not expose arbitrary filesystem/URL parameter "${p}"`
            );
            if (p === "profile") {
              assert.equal(schema?.type, "object", `Tool ${tool.name} profile must be inline JSON object`);
            }
          }
        }

        // 3. Call prosegrain_audit_draft using the startup-pinned profile
        const auditRes = await client.callTool({
          name: "prosegrain_audit_draft",
          arguments: { draft: SYNTHETIC_TWO_DOC_DEMO.driftedDraft },
        });
        assert.notEqual(auditRes.isError, true);
        const auditPayload = JSON.parse(
          ((auditRes.content as Array<{ type: string; text: string }>)[0]!).text
        );
        assert.equal(auditPayload.alignmentIndex, 40.8);
        assert.ok(auditPayload.clicheFlags.length > 0);

        // 4. Call prosegrain_match_paragraphs
        const matchRes = await client.callTool({
          name: "prosegrain_match_paragraphs",
          arguments: { draft: SYNTHETIC_TWO_DOC_DEMO.faithfulDraft, topK: 2 },
        });
        assert.notEqual(matchRes.isError, true);
        const matchPayload = JSON.parse(
          ((matchRes.content as Array<{ type: string; text: string }>)[0]!).text
        );
        assert.equal(matchPayload.matchCount, 2);

        // 5. Call prosegrain_export_voice_spec (source-safe by default)
        const specRes = await client.callTool({
          name: "prosegrain_export_voice_spec",
          arguments: { format: "markdown" },
        });
        assert.notEqual(specRes.isError, true);
        const specText = ((specRes.content as Array<{ type: string; text: string }>)[0]!).text;
        assert.ok(specText.includes("Voice Specification"));
        assert.ok(!specText.includes("Most storage bugs hide"));

        // 6. Call prosegrain_verify_revision on substance-dropping candidate -> must REJECT
        const rejectRes = await client.callTool({
          name: "prosegrain_verify_revision",
          arguments: {
            beforeDraft: SYNTHETIC_TWO_DOC_DEMO.driftedDraft,
            afterDraft: SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate,
            brief: SYNTHETIC_TWO_DOC_DEMO.brief,
          },
        });
        assert.notEqual(rejectRes.isError, true);
        const rejectPayload = JSON.parse(
          ((rejectRes.content as Array<{ type: string; text: string }>)[0]!).text
        );
        assert.equal(rejectPayload.recommendation, "reject-substance-loss");
        assert.ok(rejectPayload.droppedFacts.length >= 3);

        // 7. Call prosegrain_build_profile with inline prose -> source-safe profile
        const buildRes = await client.callTool({
          name: "prosegrain_build_profile",
          arguments: {
            documents: SYNTHETIC_TWO_DOC_DEMO.documents.map((d) => ({
              id: d.id,
              title: d.title,
              text: d.text,
            })),
          },
        });
        assert.notEqual(buildRes.isError, true);
        const builtProfile = JSON.parse(
          ((buildRes.content as Array<{ type: string; text: string }>)[0]!).text
        );
        assert.equal(builtProfile.sourceSafe, true);
        assert.equal(builtProfile.confidenceTier, "two-document-forensic");
      } finally {
        await client.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

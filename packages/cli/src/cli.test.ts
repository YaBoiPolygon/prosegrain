import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SYNTHETIC_TWO_DOC_DEMO } from "@prosegrain/core";
import { runCli } from "./cli.js";

describe("@prosegrain/cli end-to-end", () => {
  it("runs version and help cleanly", async () => {
    assert.equal(await runCli(["--version"]), 0);
    assert.equal(await runCli(["--help"]), 0);
  });

  it("executes full profile -> audit -> match -> diff -> export -> blueprint -> refine -> verify-revision workflow", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prosegrain-cli-"));
    try {
      const doc1 = path.join(tmp, "doc1.md");
      const doc2 = path.join(tmp, "doc2.txt");
      const briefFile = path.join(tmp, "brief.json");
      const drifted = path.join(tmp, "drifted.txt");
      const faithful = path.join(tmp, "faithful.txt");
      const dropped = path.join(tmp, "dropped.txt");
      const profileFile = path.join(tmp, "profile.json");
      const specFile = path.join(tmp, "spec.md");
      const bpFile = path.join(tmp, "blueprint.md");
      const refineFile = path.join(tmp, "refine.md");
      const fbFile = path.join(tmp, "feedback.json");

      fs.writeFileSync(doc1, SYNTHETIC_TWO_DOC_DEMO.documents[0]!.text, "utf8");
      fs.writeFileSync(doc2, SYNTHETIC_TWO_DOC_DEMO.documents[1]!.text, "utf8");
      fs.writeFileSync(briefFile, JSON.stringify(SYNTHETIC_TWO_DOC_DEMO.brief, null, 2), "utf8");
      fs.writeFileSync(drifted, SYNTHETIC_TWO_DOC_DEMO.driftedDraft, "utf8");
      fs.writeFileSync(faithful, SYNTHETIC_TWO_DOC_DEMO.faithfulDraft, "utf8");
      fs.writeFileSync(dropped, SYNTHETIC_TWO_DOC_DEMO.substanceDropCandidate, "utf8");

      assert.equal(await runCli(["profile", doc1, doc2, "--out", profileFile]), 0);
      const savedProfile = JSON.parse(fs.readFileSync(profileFile, "utf8"));
      assert.equal(savedProfile.sourceSafe, true);
      assert.equal(savedProfile.documentCount, 2);
      // Verify source-safe export contains no raw text or absolute paths
      const profileRaw = fs.readFileSync(profileFile, "utf8");
      assert.ok(!profileRaw.includes(tmp), "Profile must not contain local directory paths");
      assert.ok(!profileRaw.includes("Most storage bugs hide"), "Source-safe profile must not contain raw text");

      assert.equal(await runCli(["audit", drifted, "--profile", profileFile, "--json", "--out", path.join(tmp, "audit.json")]), 0);
      assert.equal(await runCli(["match", faithful, "--profile", profileFile, "--top", "3", "--out", path.join(tmp, "match.txt")]), 0);
      assert.equal(await runCli(["diff", drifted, faithful, "--record-feedback", fbFile, "--confirm-style", "--out", path.join(tmp, "diff.txt")]), 0);
      assert.ok(fs.existsSync(fbFile));
      const fbRaw = fs.readFileSync(fbFile, "utf8");
      assert.ok(!fbRaw.includes(tmp), "Feedback profile must not contain file paths");

      assert.equal(await runCli(["export", profileFile, "--format", "md", "--out", specFile]), 0);
      assert.ok(fs.readFileSync(specFile, "utf8").includes("Personal Voice Specification"));

      assert.equal(await runCli(["blueprint", "--profile", profileFile, "--brief", briefFile, "--out", bpFile]), 0);
      assert.ok(fs.readFileSync(bpFile, "utf8").includes("Task + Voice-Clone Blueprint"));

      assert.equal(await runCli(["refine", drifted, "--profile", profileFile, "--brief", briefFile, "--out", refineFile]), 0);
      assert.ok(fs.readFileSync(refineFile, "utf8").includes("Surgical Revision Instructions"));

      // Faithful revision accepted (exit 0)
      assert.equal(
        await runCli(["verify-revision", drifted, faithful, "--profile", profileFile, "--brief", briefFile, "--out", path.join(tmp, "verify-ok.txt")]),
        0
      );

      // Substance-dropping revision rejected with exit code 2!
      assert.equal(
        await runCli(["verify-revision", faithful, dropped, "--profile", profileFile, "--brief", briefFile, "--out", path.join(tmp, "verify-reject.txt")]),
        2
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

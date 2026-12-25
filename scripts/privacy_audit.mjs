#!/usr/bin/env node
/**
 * Privacy & Hygiene Firewall Audit before every public push.
 * Scans all tracked/unignored text files for forbidden local paths, tokens,
 * or private prototype references.
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const FORBIDDEN_PATTERNS = [
  { name: "home directory path", regex: /\/home\/[a-zA-Z0-9._-]+\// },
  { name: "private prototype directory", regex: /SW-Program/i },
  { name: "private IB samples path", regex: /samples\/extracted_text/i },
  { name: "private chem script", regex: /build_chem_|generate_ia_data/i },
  { name: "GitHub OAuth token", regex: /gh[opsu]_[A-Za-z0-9]{20,}/ },
  { name: "API key prefix", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
];

const TEXT_EXTS = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".txt", ".css", ".html", ".yml", ".yaml", ".svg", ".py",
]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(ROOT);
const violations = [];

for (const file of files) {
  const rel = path.relative(ROOT, file);
  if (rel === "scripts/privacy_audit.mjs") continue;
  // Verify scripts/verify_studio.mjs only mentions "/home/" as an assertion guard
  const ext = path.extname(file).toLowerCase();
  if (!TEXT_EXTS.has(ext)) continue;

  const content = fs.readFileSync(file, "utf8");
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.regex.test(line)) {
        // Allow verify_studio's assertion `dlRaw.includes("/home/")` — wait, pattern requires `/home/<user>/` so it won't even match!
        violations.push(`${rel}:${i + 1} [${pat.name}]: ${line.trim().slice(0, 120)}`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error("PRIVACY AUDIT FAILED:\n" + violations.join("\n"));
  process.exit(1);
}

// Verify git status doesn't include env or raw files
const status = execSync("git status --short", { cwd: ROOT, encoding: "utf8" });
if (/\.env\b|bench\/raw\//.test(status)) {
  console.error("PRIVACY AUDIT FAILED: forbidden files present in git status.");
  process.exit(1);
}

console.log(`Privacy audit PASSED across ${files.length} repository files (0 paths, 0 tokens, 0 private references).`);

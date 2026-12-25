#!/usr/bin/env node
/**
 * Fetches the pre-registered public-domain Project Gutenberg works,
 * strips archive headers, license text, tables of contents, chapter headings,
 * and edition markers, extracts a bounded clean prose excerpt (~22,000 words per work)
 * suitable for offline reproducible benchmarking, and records SHA-256 checksums in bench/PROVENANCE.json.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(__dirname, "manifest.json");
const outDir = path.join(__dirname, "corpora");
const provenancePath = path.join(__dirname, "PROVENANCE.json");

const MAX_WORDS_PER_WORK = 22_000;

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function stripGutenbergBoilerplate(raw) {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const startMatch = normalized.match(/\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*\*\*/i);
  const endMatch = normalized.match(/\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*\*\*/i);

  let body = normalized;
  if (startMatch && startMatch.index !== undefined) {
    body = body.slice(startMatch.index + startMatch[0].length);
  }
  if (endMatch && endMatch.index !== undefined) {
    const endIdx = body.search(/\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK/i);
    if (endIdx !== -1) body = body.slice(0, endIdx);
  }

  // Split into paragraphs and drop front-matter, illustrations, TOCs, chapter headings, and short stage/title lines
  const rawParas = body.split(/\n[ \t]*\n+/);
  const kept = [];
  let wordCount = 0;

  for (const rawPara of rawParas) {
    const cleaned = rawPara.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    // Strip chapter headings, stave headers, contents lists, illustration markers, transcriber notes
    if (/^(?:CHAPTER|STAVE|VOLUME|BOOK|PART|PREFACE|CONTENTS|ILLUSTRATIONS|TRANSCRIBER|PRODUCED BY|E-TEXT)/i.test(cleaned)) {
      continue;
    }
    if (/^\[Illustration/i.test(cleaned)) continue;
    if (/^_?Project Gutenberg/i.test(cleaned)) continue;
    // Skip uppercase-only titles/headings
    if (cleaned.length < 90 && cleaned === cleaned.toUpperCase()) continue;
    // Remove underscore italics markup used in plain-text editions
    const deItalic = cleaned.replace(/_([^_]+)_/g, "$1");
    const words = deItalic.split(/\s+/).filter(Boolean);
    // Require substantive narrative prose paragraphs (>= 25 words) to avoid TOC / front-matter noise
    if (words.length < 25) continue;

    kept.push(deItalic);
    wordCount += words.length;
    if (wordCount >= MAX_WORDS_PER_WORK) break;
  }

  return { text: kept.join("\n\n"), paragraphCount: kept.length, wordCount };
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  fs.mkdirSync(outDir, { recursive: true });

  const records = [];
  const retrievedAt = new Date().toISOString();

  for (const work of manifest.works) {
    process.stdout.write(`Fetching ${work.id} (${work.url})... `);
    const res = await fetch(work.url, {
      headers: { "User-Agent": "ProsegrainBenchmarkPrep/0.1 (public-domain academic research)" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${work.url}`);
    }
    const raw = await res.text();
    const rawHash = sha256(raw);
    const cleaned = stripGutenbergBoilerplate(raw);
    const cleanHash = sha256(cleaned.text);

    const outFile = path.join(outDir, `${work.id}.txt`);
    fs.writeFileSync(outFile, cleaned.text + "\n", "utf8");

    records.push({
      id: work.id,
      author: work.author,
      title: work.title,
      year: work.year,
      gutenbergId: work.gutenbergId,
      sourceUrl: work.url,
      publicDomainStatus: work.publicDomainStatus,
      primarySplit: work.primarySplit,
      retrievedAt,
      preprocessingVersion: manifest.preprocessingVersion,
      rawSha256: rawHash,
      cleanSha256: cleanHash,
      cleanWordCount: cleaned.wordCount,
      cleanParagraphCount: cleaned.paragraphCount,
      localFile: `bench/corpora/${work.id}.txt`,
    });
    process.stdout.write(`OK (${cleaned.wordCount} words, ${cleaned.paragraphCount} paragraphs)\n`);
  }

  fs.writeFileSync(
    provenancePath,
    JSON.stringify(
      {
        manifestVersion: manifest.manifestVersion,
        preprocessingVersion: manifest.preprocessingVersion,
        generatedAt: retrievedAt,
        note: "Public-domain literary excerpts with Project Gutenberg headers, license text, TOCs, and chapter headings stripped before feature extraction.",
        works: records,
      },
      null,
      2
    ) + "\n",
    "utf8"
  );
  console.log(`Wrote provenance to ${provenancePath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

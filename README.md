# Prosegrain

**Make any draft sound like you — local-first voice measurement, fact-preserving rewriting, and transparent computational stylometry across browser Studio, CLI, Node library, and stdio MCP server.**

[**Launch Live Studio →**](https://yaboipolygon.github.io/prosegrain/) · [Methodology & Math](docs/METHODS.md) · [Architecture](docs/ARCHITECTURE.md) · [Empirical Benchmark Report](bench/REPORT.md) · [Engineering Decisions](DECISIONS.md)

![Prosegrain Studio: a sheet of paper at the edge of a pool, with the draft editor on it](docs/assets/studio-intake.png)

> **Not an "AI detector" black box.** Prosegrain never outputs an authorship probability or AI-misconduct score. Every number is an auditable statistical distance (Burrows' & Cosine Delta, 1D Wasserstein-1 cadence distance, base-2 Jensen–Shannon distance, bidirectional MTLD @ 0.72, punctuation & connector rates) measuring alignment against *your own* reference prose.

---

## Studio Workflow

1. **Add your writing samples (`.txt`, `.md`, `.docx`, or text-based `.pdf`, or paste):** Extracted 100% locally in browser memory via Mammoth raw-text mode and bundled PDF.js with a local worker (zero CDN, zero upload). Two samples automatically enable two-document forensic profiling with equal document weighting, recurrent vs. single-document habit separation, and Leave-One-Document-Out (LODO) sensitivity checks.
2. **Paste your draft and press `Rewrite in my voice`:** Choose your preferred rewrite path explicitly—no hidden telemetry, no silent prompt-copying, no preloaded demo clutter:
   - **Run in browser (opt-in):** Runs a pinned Apache-2.0 ONNX model (`Qwen2.5-0.5B-Instruct` `q4f16` on WebGPU, or `SmolLM2-360M-Instruct` `int8` on CPU/WebAssembly) inside a lazily-loaded Web Worker (`@huggingface/transformers@3.8.1`). Zero model bytes load before opt-in, and zero user prose appears in model asset fetches.
   - **Copy & paste (no key needed):** Copy the measured voice-guided rewrite prompt to your own AI chat and paste the rewritten draft back for local fact verification and side-by-side comparison.
   - **Connect API provider (optional BYOK):** Connect an OpenAI-compatible endpoint with an in-memory-only API key (never stored in browser storage, URLs, or logs), exact outbound payload preview, and an explicit consent checkbox.
3. **Fact-preserving verification & secondary `Analysis` view:** Every rewrite candidate is checked locally against the original draft's numbers, percentages, dates, URLs, named entities, and qualifiers—blocking silent replacement when substance drops. Open **Analysis** for a written report: one plain verdict, up to five findings with a chart and a note on how sure each one is, and your draft with its drift underlined. The numbers sit behind **Show the math**, followed by leave-one-out checks, the revision check and source-safe profile import/export.

![The Analysis report: a verdict sentence, then findings with charts](docs/assets/studio-analysis-desktop.png)

The water is a small WebGL2 simulation that answers to the pointer. It rests while you write or while a rewrite runs, holds still under `prefers-reduced-motion`, and stays a picture on machines without a GPU ([ADR-013 and 014](DECISIONS.md)).

---

## Empirical Proof (`npm run bench`)

All benchmarks run **100% offline** from checksummed public-domain texts ([`bench/PROVENANCE.json`](bench/PROVENANCE.json)) and freshly authored synthetic fixtures, regenerating [`bench/results.json`](bench/results.json), [`bench/REPORT.md`](bench/REPORT.md), and both SVG figures from one source of truth.

### Pilot 1 — Cross-Work Authorship Alignment (Whole-Work Split, Zero Leakage)

- **Corpus:** 6 independent 19th-century novels (2 authors × 3 works: Austen's *Pride and Prejudice*, *Emma*, *Sense and Sensibility*; Dickens's *Great Expectations*, *Oliver Twist*, *A Christmas Carol*). All Archive headers, licenses, TOCs, and chapter headings stripped prior to feature extraction.
- **Strict Split:** 1 whole novel per author for train, validation (threshold frozen here), and holdout test (evaluated once), plus a 3-fold whole-work rotation with all scalers and thresholds fit strictly inside each fold. Paragraph-aligned ~400–600 word windows equalized at 24 per work (96 balanced holdout pairs; positive label = `same-author`).

| Model / Ablation | Val ROC-AUC | Holdout ROC-AUC | Holdout F1 | Confusion (TP/FP/TN/FN) |
|---|---:|---:|---:|---|
| **`cosine-delta-only`** *(80 function words)* | 0.9301 | **0.8615** | **0.7879** | 39 / 12 / 36 / 9 |
| `full-minus-cadence` | 0.8255 | **0.8537** | **0.7835** | 38 / 11 / 37 / 10 |
| **`full-model`** *(5 weighted families)* | 0.7131 | **0.7591** | **0.7000** | 35 / 17 / 31 / 13 |
| `word-overlap-baseline` *(prototype Jaccard)* | 0.6862 | 0.7478 | 0.6329 | 25 / 6 / 42 / 23 |
| `burrows-delta-only` | 0.7470 | 0.6671 | 0.5843 | 26 / 15 / 33 / 22 |
| `full-minus-function-words` | 0.4792 | 0.5920 | 0.6423 | 44 / 45 / 3 / 4 |
| `cadence-only` *(W₁ + JS)* | 0.5258 | 0.5113 | 0.6471 | 44 / 44 / 4 / 4 |
| `length-only` *(median sentence length)* | 0.5030 | 0.5024 | 0.6667 | 48 / 48 / 0 / 0 |

- **3-Fold Whole-Work Rotation (Full Model):** Holdout ROC-AUC range `0.7010–0.7591` (mean `0.7357`), outperforming raw word overlap on every fold (`0.5911–0.7478`, mean `0.6452`).
- **Honest negative finding & constraint:** On 19th-century novels where brisk dialogue chapters alternate sharply with long narrative chapters, `cadence-only` performs near chance (`0.5113`) while function-word **Cosine Delta** remains strongly invariant across unseen works (`0.8615` AUC). Removing function words drops the composite model from `0.7591` to `0.5920`. With 6 independent novels, window-level confidence intervals are intentionally omitted because windows within a novel are correlated.

![Cross-Work Holdout Ablation](docs/assets/bench-ablation.svg)

![Length Sensitivity Sweep](docs/assets/bench-length-sensitivity.svg)

### Pilot 2 — Subtle Style-Shift Detection (Explicitly Labeled Rule-Based Rewrites)

Held-out *Sense and Sensibility* windows vs. subtle same-topic transformations (selective punctuation smoothing, occasional connector insertion, and light filler substitution without trivially doubling sentence lengths; 24 holdout windows):

- Underpowered `lengthOnly` baseline: **ROC-AUC `0.5382`**, F1 `0.6667`
- **`fullNoCliche`** *(stylometry WITHOUT cliché dictionary)*: **ROC-AUC `0.9097`**, F1 `0.7619` (8 TP / 1 FP / 11 TN / 4 FN)
- `fullWithCliche` *(ablation adding editorial clichés)*: **ROC-AUC `1.0000`**, F1 `1.0000` (clichés remain excluded from default composite distance and shown strictly as editorial flags)

### Pilot 3 — Two-Document Forensic & Motivation-Letter Acceptance

- **Two-document same-author vs. mixed-register sensitivity:** Same-author synthetic pair yields LODO max $W_1 = 2.60$ words; pairing a concise technical note with formal literary prose spikes LODO max $W_1 = 27.19$ words and trips `instabilityFlag = true`, preserving both observed register bands.
- **Structural retrieval beats topic overlap:** A gardening paragraph matching sentence/punctuation cadence ranks at distance `0.0724`, beating a same-topic compiler paragraph with mismatched cadence (`3.6452`).
- **Motivation-letter end-to-end verification:**
  - Drifted draft → Faithful revision: comparable stylometric distance `1.8679 → 1.1322` (`Δ −0.7357`), Voice Alignment `40.8 → 61.1`, `5/5` required facts preserved → **`ACCEPT`**.
  - **Negative control (drops 4 required metrics/accomplishments):** automatically flagged **`REJECT-SUBSTANCE-LOSS`** (CLI exit code `2`) — proving style never overrides substance.

---

## Architecture

```mermaid
flowchart LR
  Inputs[".txt / .md / .docx / .pdf / Paste"] --> Extract["@prosegrain/core/extract<br/>(Mammoth Raw + Local PDF.js + Caps)"]
  Extract --> Core["@prosegrain/core<br/>(Segmenter · Profile · Audit · Match · Diff · Blueprint · Quality Gate · Runner)"]
  Core --> CLI["@prosegrain/cli<br/>(Node 24 Binary)"]
  Core --> MCP["@prosegrain/mcp<br/>(Stdio MCP Server)"]
  Core --> Studio["apps/studio<br/>(Zero-Backend Static Web Workbench)"]
  Core --> Bench["bench/<br/>(Offline Reproducible Proof)"]
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/METHODS.md`](docs/METHODS.md) for mathematical definitions, gating thresholds, and single-author Delta calibration details.

---

## Quickstart (CLI, Node Library & MCP Server)

Requires **Node.js ≥ 22** (tested on Node 24).

```bash
git clone https://github.com/YaBoiPolygon/prosegrain.git
cd prosegrain
npm ci
npm run build
npm test
npm run bench
```

### CLI Examples

```bash
# 1. Build a source-safe voice profile from two local files (.txt, .md, .docx, or .pdf)
npm run prosegrain -- profile essay1.docx essay2.pdf --out profile.json

# 2. Audit any draft (file or stdin '-') with JSON output
npm run prosegrain -- audit draft.md --profile profile.json --json

# 3. Retrieve closest structural reference paragraphs
npm run prosegrain -- match draft.md --profile profile.json --top 3

# 4. Generate a Task + Voice-Clone Blueprint
npm run prosegrain -- blueprint --profile profile.json --brief brief.json --out blueprint.md

# 5. Generate span-addressed surgical revision instructions
npm run prosegrain -- refine draft.md --profile profile.json --brief brief.json --out refine.md

# 6. Verify revised draft (exits 2 if required facts/metrics were dropped!)
npm run prosegrain -- verify-revision draft.md revised.md --profile profile.json --brief brief.json

# 7. Diff edits & optionally log aggregate-only style deltas (zero raw text or paths)
npm run prosegrain -- diff draft.md revised.md --record-feedback feedback.json --confirm-style

# 8. Export a clean Voice Specification (.md or .json)
npm run prosegrain -- export profile.json --format md --out voice-spec.md
```

### Stdio MCP Server (Claude Code / Codex / T3 Code / Antigravity)

`@prosegrain/mcp` exposes 5 schema-validated tools over stdio (`prosegrain_build_profile`, `prosegrain_audit_draft`, `prosegrain_match_paragraphs`, `prosegrain_export_voice_spec`, `prosegrain_verify_revision`) built on `@modelcontextprotocol/sdk`. Tools accept only inline text/profile JSON or a single profile explicitly pinned at startup via `--profile` — **zero arbitrary filesystem reads**.

```json
{
  "mcpServers": {
    "prosegrain": {
      "command": "node",
      "args": ["/path/to/prosegrain/packages/mcp/dist/server.js", "--profile", "/path/to/profile.json"]
    }
  }
}
```

### Node / TypeScript Library

```ts
import { buildProfile, auditDraft, runBoundedRefinement } from "@prosegrain/core";

const profile = buildProfile([
  { id: "doc-1", title: "Design Note", text: doc1Text },
  { id: "doc-2", title: "Field Notes", text: doc2Text },
]);

const report = auditDraft(draftText, profile);
console.log(report.alignmentIndex, report.cadenceW1, report.burrowsDelta);
```

`@prosegrain/core` also exports `runBoundedRefinement()` and `applySpanPatches()` — a strictly separated `draft → audit → targeted patch → verify → accept/revert` runner that enforces hard iteration caps, fails closed on stale/overlapping UTF-16 spans, and automatically reverts any candidate that drops required facts or fails to improve alignment (verified with deterministic mock generators; live external adapters remain opt-in outside the Studio).

---

## Privacy & Security Model

- **Zero off-device transmission:** The Studio runs 100% in browser memory as a static bundle. Zero analytics, zero hosted fonts, zero CDN workers, zero external model calls, and zero URL/localStorage persistence of author text. Verified offline in Playwright (`context.setOffline(true)`).
- **Bounded local extraction:** `.docx` uses Mammoth raw text only (no HTML rendering, no external file reads). `.pdf` uses bundled `pdfjs-dist` with a local static worker (`useWorkerFetch: false`, `disableAutoFetch: true`). Hard limits cap file count (12), size (10 MB), expanded text (2 MB), PDF pages (150), and parse time (15s).
- **Source-safe defaults:** Exported profiles (`sourceSafe: true`), Voice Specs, and feedback profiles exclude raw prose, file paths, and rare topic n-grams unless you explicitly opt in per exemplar snippet.

---

## References & License

- Burrows, J. (2002). *Delta: a measure of stylistic difference and a guide to likely authorship.* Literary and Linguistic Computing, 17(3), 267–287.
- Evert, S. et al. (2017). *Understanding and explaining Delta measures for authorship attribution.* Digital Scholarship in the Humanities, 32(suppl_2), ii4–ii16.
- McCarthy, P. M., & Jarvis, S. (2010). *MTLD, vocd-D, and HD-D: A validation study of sophisticated approaches to lexical diversity assessment.* Behavior Research Methods, 42(2), 381–392.
- Stamatatos, E. (2017). *Authorship attribution using text distortion.* EACL 2017.

Original code is licensed under the [MIT License](LICENSE). Third-party software notices and public-domain corpus attributions are documented in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

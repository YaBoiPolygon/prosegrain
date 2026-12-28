# Prosegrain — Build Progress & Release Verification

## Environment & Clock
- Started: 2026-12-25 12:29 EET (10:29 UTC)
- Hard cutoff: 2026-12-25 14:39 EET (12:39 UTC) · Handback buffer: 14:24 EET
- Machine: NixOS 26.11, i5-4300U (4 threads), 8 GB RAM, Node v24.22.3, npm 11.19.1, Python 3.14.10
- Public Repository: `https://github.com/YaBoiPolygon/prosegrain`
- Deployed Live Studio: `https://yaboipolygon.github.io/prosegrain/`
- Social Preview Asset: `docs/assets/social-preview.png` (1280×640 PNG; upload via GitHub Settings → General → Social preview)

## Completed Milestones

### Phase 0: Scaffold, Public Repo & Actions Pages
- [x] Verified clean workspace (`~/Projects/prosegrain`) and absent `YaBoiPolygon/prosegrain` before creation
- [x] Initialized strict TypeScript npm workspaces monorepo (`packages/core`, `packages/cli`, `packages/mcp`, `apps/studio`) with committed lockfile (`package-lock.json`)
- [x] Configured GitHub Actions CI (`.github/workflows/ci.yml`) and GitHub Pages deployment (`.github/workflows/pages.yml`, `build_type: workflow`, HTTPS enforced)

### Phase 1: Deterministic Stylometry Engine, Document Extractors, CLI, Runner & MCP
- [x] Deterministic Unicode-aware prose segmenter preserving exact UTF-16 spans across CRLF, emoji surrogate pairs, abbreviations, decimals, dialogue, and fenced Markdown code (bit-for-bit Node/Chromium parity)
- [x] Full transparent metrics: cadence ($W_1$ in words, base-2 JS distance, CV, Goh–Barabási burstiness $B$, sequential swing), bidirectional MTLD @ 0.72 (gated at ≥100 words), Burrows' & Cosine Delta over versioned 80-item function-word vocabulary (`en-fw-80-v1`) with single-author window-relative adaptation, punctuation/1k, starters, connectors, and literal editorial cliché flags (excluded from composite distance by default)
- [x] Two-document forensic profiling with equal document weighting, recurrent vs. single-document habit separation, Leave-One-Document-Out (LODO) sensitivity, observed register ceilings, and explicit sample-count uncertainty
- [x] Structural paragraph matcher (verified to rank structurally matching out-of-topic paragraph above mismatched same-topic paragraph)
- [x] Bounded sentence diff and source-safe aggregate feedback learning (`median * n/(n+k)` shrinkage, duplicate rejection, zero raw text or paths)
- [x] Task + Voice-Clone Blueprint, span-addressed Surgical Refinement Plan, independent substantive Quality Gate, and before/after Revision Verifier (`reject-substance-loss` when facts/metrics are dropped even if style improves)
- [x] Shared local `.txt`, `.md`, `.docx` (Mammoth raw text only), and text-based `.pdf` (bundled PDF.js + local worker, zero CDN) extractors with hard file/byte/page/timeout caps
- [x] CLI (`@prosegrain/cli`): `profile`, `audit`, `match`, `diff`, `export`, `blueprint`, `refine`, `verify-revision`
- [x] Bounded `draft → audit → targeted patch → verify → accept/revert` runner (`runBoundedRefinement`, `applySpanPatches`) with verified deterministic mock tests (accept, substance-loss rollback, fail-closed invalid/overlapping span rejection)
- [x] Official TypeScript SDK stdio MCP server (`@prosegrain/mcp`) exposing 5 schema-validated tools with zero arbitrary filesystem reads (inline JSON or startup-pinned `--profile` only), verified over stdio JSON-RPC via temporary client registration config

### Phase 2: Zero-Backend Static Web Studio (GitHub Pages)
- [x] First-viewport "Drop your writing" four-format uploader + paste + keyboard file chooser + editable extraction preview + "Build my voice profile"
- [x] Warm-paper editorial workbench (`#F6F3EC`) with serif prose, compact sans/monospace evidence, desktop two-column heatmap + inspector, SVG cadence overlay & diverging z-score chart, and single-column mobile layout
- [x] Full free rewrite loop in Studio (Brief → Blueprint → Paste-back Audit → Surgical Rewrite Instructions → Before/After Quality-Gated Review with negative substance-drop control)
- [x] Verified zero console errors, zero 404s, zero external requests, zero typing-triggered fetches, 100% offline operation (`context.setOffline(true)`), and live `/prosegrain/` subpath + PDF.js worker verification on GitHub Pages

### Phase 3: Offline Empirical Benchmarks & Numerical Cross-Checks
- [x] Pre-registered manifest (`bench/manifest.json`) and SHA-256 provenance (`bench/PROVENANCE.json`) over 6 stripped public-domain novels (Austen × 3, Dickens × 3)
- [x] **Pilot 1 — Whole-Work Cross-Author Holdout (96 pairs, 24 windows/work, zero leakage):**
  - `cosine-delta-only`: Val AUC `0.9301`, Holdout ROC-AUC **`0.8615`**, F1 **`0.7879`** (`TP=39, FP=12, TN=36, FN=9`)
  - `full-minus-cadence`: Holdout ROC-AUC **`0.8537`**, F1 **`0.7835`**
  - `full-model` (5 weighted families): Holdout ROC-AUC **`0.7591`**, F1 **`0.7000`** (`TP=35, FP=17, TN=31, FN=13`)
  - `word-overlap-baseline`: Holdout ROC-AUC `0.7478`, F1 `0.6329`
  - `full-minus-function-words`: Holdout ROC-AUC `0.5920` · `cadence-only`: `0.5113` · `length-only`: `0.5024`
  - **3-Fold Whole-Work Rotation (Full Model):** Holdout ROC-AUC range `0.7010–0.7591` (mean `0.7357`) vs. word overlap `0.5911–0.7478` (mean `0.6452`)
- [x] **Pilot 2 — Synthetic Style-Shift (explicitly labeled rule-based rewrites, 24 holdout windows):**
  - `lengthOnly`: ROC-AUC `0.5382` · `fullNoCliche` (no cliché list): ROC-AUC **`0.9097`**, F1 `0.7619` · `fullWithCliche`: `1.0000`
- [x] **Pilot 3 — Two-Document Forensic & Motivation-Letter Acceptance:**
  - Same-author synthetic pair LODO max $W_1 = 2.604$w vs. mixed-register LODO max $W_1 = 27.188$w (`instabilityFlag = true`)
  - Structural retrieval distance `0.0724` (cadence match, different topic) beats `3.6452` (same topic, mismatched cadence)
  - Motivation-letter faithful revision: comparable distance `1.8679 → 1.1322`, Alignment `40.8 → 61.1`, `5/5` facts → `accept`; substance-drop negative control (4 dropped facts) → `reject-substance-loss` (CLI exit `2`)
- [x] Independent Python cross-check (`bench/verify_math.py`): exact agreement to 10 decimal places on all 7 primitives (`w1`, `jsd`, `jsdist`, `mtld`, `burrows`, `cosine`, `auc`)

### Phase 4: Visual Assets, Clean-Clone Verification & Privacy Audit
- [x] Real Playwright screenshots (`studio-intake.png`, `studio-audit-desktop.png`, `studio-workflow.png`, `studio-mobile.png`), workflow demo GIF (`prosegrain-demo.gif`), and 1280×640 social preview (`social-preview.png`) visually inspected
- [x] Fresh clean clone from `https://github.com/YaBoiPolygon/prosegrain.git` verified (`npm ci`, `typecheck`, `build`, `test`, `bench`, `verify:math`)
- [x] Privacy firewall audit (`node scripts/privacy_audit.mjs`): PASSED across repository files (0 home paths, 0 tokens, 0 private references)

### Phase 5: Single-Screen Studio Redesign & Opt-In Browser-Local Generation (v0.2 Studio)
- [x] **Milestone 1 (`6271a2b`):** Redesigned Studio into one calm ink-black/midnight writing surface (`Make this draft / sound like you.`) with pristine empty start, understated `Try an example` (explicit Example mode), compact 4-format sample strip (`.txt`, `.md`, `.docx`, `.pdf` + `Paste a sample`), generous `Draft to rewrite` editor, `Rewrite in my voice` CTA, same-surface `Your rewrite` (`Copy rewrite`, `View original`, `Edit inputs`), Canvas 2D shallow-ripple perspective water grid (DPR/FPS capped, pauses on hidden tab & generation, honors `prefers-reduced-motion: reduce`, toggleable via `Hide grid`), and full secondary `Analysis` view (`← Back to editor`).
- [x] **Voice-Guided Prompting & Substance-Preserving Verifier (`packages/core/src/rewrite.ts`):** Automatic invariant extraction (numbers, percentages, multipliers, dates, URLs, citations, quotes, named entities, qualifiers), evidence-weighted two-document forensic guidance, sanitizer for small-model preambles/sentinels, and fail-closed `verifyRewriteCandidate()` that blocks silent replacement whenever facts or qualifiers drop.
- [x] **Milestone 2 (`825c275`):** Hardware & local-model compatibility spike on Intel i5-4300U / HD 4400 / 8 GB RAM (`navigator.gpu.requestAdapter() === null` on Haswell Linux; measured `onnx-community/Qwen2.5-0.5B-Instruct` `q4f16` 467.3 MB, 73.4s cold / 11.48s warm, 1.1–2.0 GB RSS, 172.2s CPU gen; measured `HuggingFaceTB/SmolLM2-360M-Instruct` `int8` 349.7 MB, 38.9s cold / 4.25s warm, 0.9–1.5 GB RSS, 70.9s Concise Technical [median 28w→14w] vs 74.0s Formal Literary [median 28w→24w]).
- [x] Integrated lazily-loaded ES module Web Worker (`apps/studio/src/workers/localRewrite.worker.ts`) using pinned `@huggingface/transformers@3.8.1` (zero initial bundle bytes, zero fetches prior to explicit user opt-in, Apache-2.0 disclosure, live progress, immediate terminate-on-Cancel, zero user text in model asset fetches) alongside honest **Copy rewrite prompt / Paste rewritten draft** fallback and optional **BYOK OpenAI-compatible provider** (memory-only API key, payload preview, explicit consent checkbox).
- [x] **Milestone 3:** Updated `DECISIONS.md`, `PROGRESS.md`, `README.md`, `THIRD_PARTY_NOTICES.md`, visual assets (`studio-intake.png`, `studio-filled.png`, `studio-result-desktop.png`, `studio-compare-desktop.png`, `studio-analysis-desktop.png`, `studio-mobile.png`, `social-preview.png`), verified full suite + live GitHub Pages deployment at `https://yaboipolygon.github.io/prosegrain/`.

### Phase 6: Paper at the Edge of a Pool (Studio remake, ADR-013 to 015)
- [x] Removed the Hide grid button and the midnight theme. New type, palette and layout with a static poster (`DECISIONS.md` ADR-013, mockups in `docs/design/`).
- [x] Interactive water in three.js (`apps/studio/src/pool/`): 171 KB gzip, loaded in idle time after first paint, plus a 32 KB baked type block, 26 KB of textures and 45 KB of posters.
- [x] Analysis rewritten as a report: verdict, up to five findings, marked-up draft, numbers behind disclosures.
- [x] Measured on this laptop (i5-4300U, HD 4400, Chromium 159, 1280x800) with `scripts/measure_pool.mjs`. **The machine was busy with other work (load average 19 to 21 on 4 threads), so an idle machine should do better:**
  - Pool: 27.5 and 21.6 frames per second in two runs (capped at 30).
  - Key press to paint, median / 95th percentile: 72 / 144 ms with the pointer over the pool, 64 / 104 ms with the pool resting, 72 / 208 ms with it off. Before the first key stopped the water, the first figure was 120 / 208 ms.
  - Under heavier load (25 and up) the watchdog settled on a still frame, as intended. It tries again after 20 s, at most twice.
- The Blender bake (512 px, 20 samples) runs with `tools/blender/type_block.py`; posters are rephotographed with `tools/pool-posters.mjs`.
- `npm run verify:studio` now needs a real GPU. Set `VERIFY_NO_GPU=1` to check the poster fallback without one.

## Tested Commands
- `npm run typecheck` (all 4 workspaces)
- `npm run build` (`@prosegrain/core`, `@prosegrain/cli`, `@prosegrain/mcp`, `@prosegrain/studio`)
- `npm test` (22/22 tests: 19 core + 2 CLI + 1 MCP stdio integration)
- `npm run bench` (offline benchmark + SVG figure generation)
- `npm run verify:math` (Python independent cross-check)
- `npm run verify:studio` (headless Chromium verification at `/prosegrain/`: pristine empty start, 4-format upload, opt-in local worker asset-privacy & fallback, BYOK mock provider consent/memory-only key, cancellation, substance-drop block, contrasting voices, Analysis Node/Chromium parity, offline mode, 390px & 200% zoom reflow, reduced motion, Hide grid, social preview)
- `node scripts/privacy_audit.mjs`

## Known Limits & Outstanding Items
- **Language scope:** English prose v1 (function-word vocabulary `en-fw-80-v1` and cliché list are English-only; non-Latin / very short texts degrade honestly to `unavailable` / `provisional`).
- **Two-document cross-genre uncertainty:** Two documents reveal within-work habits and LODO variance, not cross-genre stability; global alignment remains explicitly marked `provisional`.
- **Corpus size:** Offline literary pilot covers 6 independent 19th-century novels (2 authors × 3 works); window-level confidence intervals are intentionally omitted due to within-novel correlation.
- **Browser-local LLM hardware trade-off:** WebGPU-capable browsers run `Qwen2.5-0.5B-Instruct` (`q4f16`, ~467 MB, Apache-2.0) on GPU; CPU-only / non-WebGPU browsers fall back to `SmolLM2-360M-Instruct` (`int8`, ~350 MB, Apache-2.0) which takes ~1–2 min and ~1.5 GB RAM on older CPUs (so non-WebGPU devices default the rewrite sheet to **Copy & paste** with an explicit CPU warning).
- **GitHub Social Preview upload:** `docs/assets/social-preview.png` (1280×640) is committed in the repo and can be uploaded in GitHub Repository Settings → General → Social preview.


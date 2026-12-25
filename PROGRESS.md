# Prosegrain — Build Progress

## Environment & Clock
- Started: 2026-12-25 12:29 EET (10:29 UTC)
- Hard cutoff: 2026-12-25 14:39 EET (12:39 UTC) · Handback buffer starts: 14:24 EET
- Machine: NixOS 26.11, i5-4300U (4 threads), 8 GB RAM, Node v24.22.3, npm 11.19.1, Python 3.14.10
- Target repo: `YaBoiPolygon/prosegrain` (verified absent before init)

## Milestones

### Phase 0: Scaffold, Public Repo, Actions Pages (In Progress)
- [x] Verified clean workspace and absent `YaBoiPolygon/prosegrain`
- [x] Initialized git repo and root workspace files (`package.json`, `tsconfig.base.json`, `LICENSE`, `VISION.md`, `DECISIONS.md`)
- [ ] Install dependencies & lockfile
- [ ] Push initial scaffold and enable GitHub Actions Pages
- [ ] Verify early Pages deployment

### Phase 1: Core Stylometry Engine, Document Extractors & CLI
- [ ] Deterministic segmenter, tokenizer, UTF-16 span preservation
- [ ] Full metrics: cadence ($W_1$, JS), burstiness, MTLD (bidirectional 0.72), Burrows'/Cosine Delta, punctuation/1k, starters, connectors, clichés
- [ ] Two-document forensic profiling & LODO sensitivity
- [ ] Paragraph structural matcher, bounded diff & aggregate feedback learning
- [ ] Voice Spec exporter, Task + Voice-Clone Blueprint, Quality Gate, Surgical Refinement & Revision Verifier
- [ ] Shared `.txt`/`.md`/`.docx`/`.pdf` extraction adapters with hard caps
- [ ] CLI (`profile`, `audit`, `match`, `diff`, `export`, `blueprint`, `refine`)
- [ ] Unit tests + analytical cross-checks (Node + Python verification)

### Phase 2: Studio Web Workbench & GitHub Pages
- [ ] First-viewport four-format uploader + editable preview + warnings
- [ ] Corpus & Forensic 2-doc Profile view
- [ ] Draft Audit, inline sentence heatmap, selection inspector, SVG cadence & z-score charts
- [ ] Full Blueprint -> Paste-back -> Audit -> Surgical Rewrite -> Before/After Quality-Gated Review loop
- [ ] Diff & Source-Safe Export view
- [ ] Zero-network offline verification + subpath `/prosegrain/` verification

### Phase 3: Empirical Benchmark & Acceptance Experiments
- [ ] Pre-registered manifest & provenance (`bench/manifest.json`, `bench/PROVENANCE.md`)
- [ ] Public-domain Austen & Dickens corpus preparation (clean stripped excerpts, checksums)
- [ ] Cross-work pilot, ablations, length sensitivity, synthetic shift experiment
- [ ] Two-document 4-format + motivation-letter acceptance experiments (including negative fact-drop rejection)
- [ ] Generated `bench/results.json`, `bench/REPORT.md`, and SVG figures

### Phase 4: Polish, Screenshots/GIF, Clean-Clone Verification & Handback
- [ ] Playwright desktop/mobile screenshots + short demo GIF + 1280x640 social preview
- [ ] Comprehensive `README.md`, `docs/ARCHITECTURE.md`, `docs/METHODS.md`, `THIRD_PARTY_NOTICES.md`
- [ ] Clean-clone build/test/bench verification
- [ ] Privacy audit (no private data, paths, or secrets in git/assets)
- [ ] Green GitHub Actions CI + live Pages verification + Atlas handback

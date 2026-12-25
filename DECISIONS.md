# Engineering & Methodological Decisions

## ADR-001: TypeScript Monorepo for Shared Core, CLI, and Zero-Backend Studio
- **Decision:** Build Prosegrain as an npm workspaces monorepo (`packages/core`, `packages/cli`, `apps/studio`) in strict TypeScript (Node 24 / ESM).
- **Rationale:** Guarantees bit-for-bit identical stylometric math, segmentation, and UTF-16 span offsets across the CLI, Node library, and static browser Studio with zero duplicated algorithms and zero runtime backend.
- **Verification:** Shared fixtures are tested in Node (`node --test`) and verified in headless Chromium via `playwright-core`.

## ADR-002: Deterministic Custom Prose Segmenter (Not Relying on ICU Variability)
- **Decision:** Implement a deterministic, Unicode-aware prose segmenter in `@prosegrain/core` instead of delegating sentence splitting to `Intl.Segmenter`.
- **Rationale:** `Intl.Segmenter` depends on host ICU builds (which can differ between Node/V8 and Chromium/OS versions) and struggles with domain abbreviations (`e.g.`, `i.e.`, `et al.`, `Fig.`, `Dr.`, `vs.`), decimals (`3.14`), and quoted dialogue endings. A single deterministic rule-based state machine guarantees exact Node/Chromium parity and preserves exact UTF-16 character offsets across CRLF, Markdown, and astral-plane Unicode (emoji).

## ADR-003: Single-Author Delta Adaptation & Transparent Uncertainty
- **Decision:** Compute Burrows' Delta and Cosine Delta over a fixed, versioned 80-item English function-word vocabulary. In multi-author benchmark mode, z-standardization fits mean and SD strictly on the training corpus; in single-author profile mode, the engine fits per-window mean and robust SD across length-matched reference windows (with documented scale floors) and evaluates draft distance against held-out / leave-one-document-out reference windows, explicitly labeling it as a **single-author window-relative adaptation** and returning `unavailable` when support or vector norm is insufficient.
- **Rationale:** Standardizing an author's centroid on itself yields a zero vector. Comparing against reference windows with leave-one-document-out (LODO) calibration avoids self-comparison artifacts and makes two-document uncertainty visible rather than fabricated.

## ADR-004: Bidirectional MTLD at Threshold 0.72 with Minimum Token Gate
- **Decision:** Implement bidirectional Measure of Textual Lexical Diversity (MTLD, McCarthy & Jarvis 2010) at TTR threshold `0.72` with partial factor handling (`(1 - ttr) / (1 - 0.72)`) and a minimum token gate of `100` words. Report `unavailable` below the gate or when effective factors equal zero.
- **Rationale:** Standard TTR collapses as text length grows; bidirectional MTLD substantially reduces length bias while remaining simple to verify analytically. Residual length sensitivity is measured and reported in `bench/`.

## ADR-005: Separate Style Alignment and Substance Quality Gate
- **Decision:** Keep stylometric alignment (`Voice Fidelity / Drift`) strictly separate from substantive quality (`QualityGateReport`).
- **Rationale:** A rewrite can lower stylometric distance by deleting technical qualifiers, numbers, or accomplishments. Automated checks verify explicit user-supplied invariants (required facts, figures, named entities, claims to avoid, length bounds), while subjective criteria (clarity, persuasiveness, fit) remain an explicit user checklist—never relabeled as an automated quality verdict.

## ADR-006: Local-Only Document Extraction with Strict Resource Caps
- **Decision:** Support `.txt`, `.md`, `.docx` (via `mammoth` raw text extraction without HTML rendering or external resource access), and text-based `.pdf` (via bundled `pdfjs-dist` with a local static worker URL, never a CDN). Enforce hard caps on file count, input bytes, expanded text bytes, PDF page count, and parse timeout.
- **Rationale:** Meets the zero-network privacy firewall while supporting the four document formats writers actually have on disk. Scanned/encrypted PDFs or empty extractions fail transparently with actionable paste guidance.

## ADR-007: Source-Safe Profile & Feedback Exports by Default
- **Decision:** Exported voice profiles and learned edit-feedback files contain only aggregate statistical distributions, structural feature vectors, and schema metadata—never raw reference prose, file paths, or identifying content n-grams unless the user explicitly opts in (`includeText: true` or per-snippet exemplar opt-in).
- **Rationale:** Prevents accidental leakage of private drafts or local filesystem paths when sharing a voice profile or committing project artifacts.

## ADR-008: Empirical Weighting & Validation-Guarded Threshold Policy
- **Decision:** Keep all five stylometric feature families capped (`normalizedPenalty <= 3.0`), prioritize Function-Word Cosine Delta (`Evert et al., 2017`) alongside Burrows' Delta for cross-work invariance, and select benchmark validation thresholds by maximizing `0.5 * F1 + 0.5 * BalancedAccuracy` (strictly on validation works, frozen before single holdout evaluation).
- **Rationale:** Initial whole-work benchmark runs exposed two real findings: (1) an uncapped cadence penalty on dialogue-heavy 19th-century novel windows allowed outlier sentence-length swings to swamp function-word signals, and (2) raw F1 maximization on weak single-feature baselines collapsed to degenerate predict-all-positive thresholds (`FP = 48, TN = 0, F1 = 0.667`). Capping cadence parity with `auditDraft()` and guarding threshold selection on validation immediately restored balanced confusion matrices and exposed the genuine scientific contrast: `cosine-delta-only` reaches `0.8615` holdout ROC-AUC (`F1 = 0.7879`) across unseen novels, while `cadence-only` stays near chance (`0.5113`) when dialogue and narration alternate across chapters.

## ADR-009: Zero-Arbitrary-File-Read Stdio MCP Server (`@prosegrain/mcp`)
- **Decision:** Expose 5 schema-validated MCP tools via the official `@modelcontextprotocol/sdk` over stdio (`prosegrain_build_profile`, `prosegrain_audit_draft`, `prosegrain_match_paragraphs`, `prosegrain_export_voice_spec`, `prosegrain_verify_revision`) that accept only inline text/profile JSON or a single local profile explicitly pinned at server startup via `--profile <path>`.
- **Rationale:** Prevents prompt-injected agents from reading arbitrary files off disk through MCP tool arguments while letting coding agents (Claude Code, Codex, Antigravity, T3 Code) audit drafts and enforce substantive quality gates automatically using the exact same `@prosegrain/core` math.

## ADR-010: Fail-Closed Span-Addressed Bounded Refinement Runner
- **Decision:** Implement `runBoundedRefinement()` and `applySpanPatches()` in `@prosegrain/core` with a strictly separated `DraftPatchGenerator` interface, hard caps on iterations and patches, exact UTF-16 `expectedPriorText` validation, and automatic rollback on `reject-substance-loss` or non-material improvement.
- **Rationale:** Ensures optional automated refinement loops outside the Studio can never silently corrupt offsets, overshoot iteration budgets, or delete factual accomplishments in pursuit of lower stylometric distance. Verified deterministically via mock generators before any external live adapter is configured.

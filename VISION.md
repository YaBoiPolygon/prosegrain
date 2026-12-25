# Prosegrain — Vision

Prosegrain is a transparent, local-first computational stylometry and personal voice alignment workbench.

## What Prosegrain Is

- **Interpretable stylometry, not a black-box AI detector.** Every voice score is broken down into auditable statistical quantities: Burrows' / Cosine Delta over function words, Wasserstein-1 ($W_1$) and Jensen–Shannon cadence distances on empirical sentence-length distributions, bidirectional MTLD lexical diversity, punctuation rates per 1,000 words, discourse-connector distributions, and structural paragraph geometry.
- **First-class two-document forensic profiling.** Most writers do not have a 50-essay corpus ready to hand. Prosegrain extracts micro-patterns, clause-like rhythm heuristics, per-document attributions, leave-one-document-out (LODO) sensitivity, and curated structural exemplars from as few as two uploaded works (`.txt`, `.md`, `.docx`, or text-based `.pdf`), while keeping sample-count uncertainty explicit.
- **Quality-first voice alignment loop.** Style never overrides substance. Prosegrain pairs a structured **Task + Voice-Clone Blueprint** with sentence-level drift diagnostics, surgical revision instructions, and an independent **Quality Gate** that checks preserved facts, numbers, entities, and claims before accepting any revision.
- **Zero-backend privacy.** The exact same deterministic TypeScript engine runs in the CLI, Node library, and 100% client-side browser Studio. No API keys, no remote model calls, no analytics, no hosted fonts, and no raw author prose exported by default.

## Non-Goals

- Prosegrain is **never** an authorship probability estimator, plagiarism detector, or AI misconduct detector.
- Prosegrain never silently uploads user text, imports biographical facts from style samples, or deletes substantive evidence to chase a lower stylometric distance.

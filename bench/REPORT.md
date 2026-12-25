# Prosegrain Empirical Benchmark Report

Generated offline from checksummed public-domain texts (`bench/PROVENANCE.json`) and freshly authored synthetic fixtures.
Independent works: **6** (2 authors × 3 novels; zero sections or windows cross splits).

## 1. Pilot 1 — Cross-Work Authorship Alignment (Primary Whole-Work Split)

- **Train:** *Pride and Prejudice* (Austen), *Great Expectations* (Dickens)
- **Validation (threshold frozen here):** *Emma* (Austen), *Oliver Twist* (Dickens) — 96 pairs
- **Holdout Test (evaluated once):** *Sense and Sensibility* (Austen), *A Christmas Carol* (Dickens) — 96 pairs (48 same-author, 48 different-author; mean window 545 ± 61.1 words)
- **Positive label:** `same-author = true`

| Model / Ablation | Val AUC | Frozen Threshold | Test AUC | Test F1 | Confusion (TP/FP/TN/FN) |
|---|---:|---:|---:|---:|---|
| `length-only` | 0.5030 | -38.5 | **0.5024** | **0.6667** | 48/48/0/0 |
| `word-overlap-baseline` | 0.6862 | 0.05828 | **0.7478** | **0.6329** | 25/6/42/23 |
| `cadence-only` | 0.5258 | -2.2462 | **0.5113** | **0.6471** | 44/44/4/4 |
| `burrows-delta-only` | 0.7470 | -0.77989 | **0.6671** | **0.5843** | 26/15/33/22 |
| `cosine-delta-only` | 0.9301 | -0.97462 | **0.8615** | **0.7879** | 39/12/36/9 |
| `full-model` | 0.7131 | -0.98213 | **0.7591** | **0.7000** | 35/17/31/13 |
| `full-minus-cadence` | 0.8255 | -0.88268 | **0.8537** | **0.7835** | 38/11/37/10 |
| `full-minus-function-words` | 0.4792 | -1.18828 | **0.5920** | **0.6423** | 44/45/3/4 |
| `full-minus-punctuation` | 0.7174 | -0.98212 | **0.7487** | **0.7033** | 32/11/37/16 |
| `full-minus-connectors` | 0.7179 | -1.0563 | **0.7483** | **0.6667** | 32/16/32/16 |
| `full-minus-lexical` | 0.7535 | -1.0154 | **0.7266** | **0.6346** | 33/23/25/15 |

### 3-Fold Whole-Work Rotation (All Fitting Strictly Inside Each Fold)

| Fold | Train Works | Holdout Works | Full AUC | Full F1 | Word-Overlap AUC |
|---|---|---|---:|---:|---:|
| Fold 1 | austen-pride / dickens-expectations | austen-sense / dickens-carol | 0.7591 | 0.7000 | 0.7478 |
| Fold 2 | austen-emma / dickens-oliver | austen-pride / dickens-expectations | 0.7010 | 0.6939 | 0.5911 |
| Fold 3 | austen-sense / dickens-carol | austen-emma / dickens-oliver | 0.7470 | 0.6735 | 0.5968 |

- **Work-level range (Full Model across 3 folds):** ROC-AUC `0.7010–0.7591` (mean `0.7357`), F1 `0.6735–0.7000`.
- **Caveat:** With 6 independent novels (2 authors), window-level confidence intervals are intentionally omitted because windows within a novel are correlated. Cross-topic and cross-era shifts (Stamatatos, 2017) can reduce single-feature separation.

## 2. Length Sensitivity Sweep (Holdout Novels)

| Target Window | Pairs | Full ROC-AUC | Austen MTLD (0.72) | Dickens MTLD (0.72) |
|---|---:|---:|---|---|
| ~120w (actual 178.4w) | 64 | 0.5850 | 90.99 ± 22.78 | 78.2 ± 17.11 |
| ~250w (actual 300w) | 64 | 0.6172 | 95.12 ± 13.33 | 91.21 ± 21.95 |
| ~450w (actual 518.3w) | 64 | 0.6855 | 96.91 ± 12.91 | 92.84 ± 16.81 |
| ~800w (actual 854.8w) | 64 | 0.6836 | 96.08 ± 13.62 | 89.48 ± 14.21 |

Notice that bidirectional MTLD (0.72) remains substantially steadier across 250–800 word windows than raw TTR, while still exhibiting measurable residual length variance at 120 words—confirming why Prosegrain gates MTLD at ≥100 words and flags short drafts as provisional.

## 3. Pilot 2 — Synthetic Style-Shift Experiment (Rule-Based LLM-Style Rewrites)

> **Explicit provenance label:** Rule-based same-topic transformations applied to held-out *Sense and Sensibility* windows (cadence flattening, connector inflation, punctuation smoothing, cliché injection). Kept strictly distinct from cross-author attribution.

- Validation windows: 16 · Holdout test windows: 24
- Editorial clichés per window: original `0` vs. shifted `2.17`

| Scorer | Frozen Threshold | Test AUC | Test F1 | Confusion (TP/FP/TN/FN) |
|---|---:|---:|---:|---|
| `lengthOnly` | 0 | 0.5382 | 0.6667 | 12/12/0/0 |
| `fullNoCliche` | 0.7654 | 0.9097 | 0.7619 | 8/1/11/4 |
| `fullWithCliche` | 1.1856 | 1.0000 | 1.0000 | 12/0/12/0 |

## 4. Pilot 3 — Two-Document Forensic & Motivation-Letter Acceptance

- **Two-document synthetic corpus:** 581 words, 43 sentences across 2 works (`two-document-forensic`), 4 recurrent habits, 4 single-doc habits, LODO max $W_1 = 2.604$ words.
- **Mixed-register sensitivity test:** LODO max $W_1 = 27.188$ words, instability flag `true`, observed register bands: `concise-direct, balanced-analytical`.
- **Structural match beats topic overlap:** `true` (top distance `0.0724` vs runner-up `3.6452`).
- **Empty/corrupt extraction rejected:** `true`.
- **Motivation-letter full loop:**
  - Blueprint source-safe by default: `true`
  - Comparable stylometric distance: `1.8679` → `1.1322` (Δ `-0.7357`)
  - Voice Alignment Index: `40.8` → `61.1`
  - Required facts preserved: `5/5` → recommendation `accept`
  - **Negative control (candidate drops key metrics/accomplishments):** `4` dropped facts → recommendation `reject-substance-loss` (rejected: `true`).

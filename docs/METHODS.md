# Computational Stylometry Methods & Mathematical Formulations

Prosegrain is designed for **transparent, auditable, zero-API stylometry**. Every metric reported in the Studio and CLI has a closed-form mathematical definition, explicit minimum-sample gate, and unit-appropriate scale floor.

## 1. Deterministic Prose Segmentation & UTF-16 Span Preservation

- Prosegrain uses a single deterministic state-machine segmenter implemented in [`packages/core/src/segmenter.ts`](../packages/core/src/segmenter.ts) rather than host-dependent `Intl.Segmenter` ICU tables, ensuring identical splits and UTF-16 offsets between Node 24 and Chromium.
- Fenced Markdown code blocks (` ``` ` / `~~~`) are masked with equal-length spaces prior to paragraph splitting so code syntax never contaminates prose statistics while exact UTF-16 `start`/`end` indices remain valid slices of the original input string (including across CRLF `\r\n` and astral-plane Unicode surrogate pairs).
- Abbreviations (`e.g.`, `i.e.`, `et al.`, `Dr.`, `Fig.`, `vs.`, `U.S.`, initials), decimal numbers (`3.14`), URLs/filenames, and lowercase dialogue attributions (`"Wait!" she said.`) are protected from false splits.
- N-grams, adjacent sentence swings, and reference windows never cross document boundaries.

## 2. Sentence Cadence & Distributional Distances

Let $X = (x_1, \dots, x_n)$ be reference sentence word lengths and $Y = (y_1, \dots, y_m)$ be draft sentence word lengths.

- **Robust center & spread:** Median, $Q_{10}$, $Q_{25}$, $Q_{75}$, $Q_{90}$, $\text{IQR} = Q_{75} - Q_{25}$, and normal-consistent $\text{MAD}_{\text{scaled}} = 1.4826 \times \text{median}(|x_i - \text{median}(X)|)$.
- **Coefficient of Variation:** $\text{CV} = \sigma / \mu \in [0, \infty)$.
- **Goh–Barabási Burstiness:** $B = (\sigma - \mu)/(\sigma + \mu) \in [-1, 1]$, where $B \to -1$ indicates regular uniform sentence lengths and higher $B$ reflects alternating short/long bursts.
- **Sequential variation:** Mean absolute adjacent difference $\frac{1}{n-1}\sum_{i=1}^{n-1} |x_{i+1} - x_i|$ computed strictly within document boundaries.
- **1D Wasserstein-1 ($W_1$) Cadence Distance (in words):**
  $$W_1(X, Y) = \int_{-\infty}^{\infty} |F_X(t) - F_Y(t)|\,dt$$
  where $F_X, F_Y$ are the empirical CDFs. In multi-document profiles, each work contributes equal quantile mass so one long essay cannot drown out a shorter second work.
- **Base-2 Jensen–Shannon Distance:** Computed on 8 fixed sentence-length bins (`1–5, 6–10, 11–15, 16–20, 21–25, 26–32, 33–42, 43+`):
  $$D_{\text{JS}}(P, Q) = \sqrt{\frac{1}{2} D_{\text{KL}}(P \parallel M) + \frac{1}{2} D_{\text{KL}}(Q \parallel M)}, \quad M = \frac{1}{2}(P + Q)$$
  with base-2 logarithms and explicit $0 \log_2 0 = 0$, giving $D_{\text{JS}} \in [0, 1]$.

## 3. Lexical Diversity: Bidirectional MTLD (Threshold 0.72)

Following McCarthy & Jarvis (2010), Measure of Textual Lexical Diversity (MTLD) scans tokens sequentially, resetting a type-token ratio (TTR) counter whenever $\text{TTR} \le 0.72$ (incrementing factor count by 1). Remaining trailing tokens add a partial factor $(1 - \text{TTR}_{\text{rem}}) / (1 - 0.72)$. Bidirectional MTLD averages the forward and reverse passes:
$$\text{MTLD} = \frac{1}{2}\left(\frac{N}{F_{\text{fwd}}} + \frac{N}{F_{\text{rev}}}\right)$$
- **Minimum gate:** $N \ge 100$ lexical tokens. Inputs below 100 tokens or with $F = 0$ (TTR never falls below 1.0) return `status: "unavailable"`.

## 4. Function-Word Delta (Burrows' & Cosine Delta)

Relative frequencies (per 1,000 words) are computed over a fixed, versioned 80-item English function-word vocabulary (`en-fw-80-v1`), keeping topic words out of default distance.

- **Multi-author evaluation (`bench/`):** Per-feature mean $\mu_j$ and SD $\sigma_j$ (floored at `1.5/1k`) are fit strictly on training works.
- **Single-author workbench adaptation (`auditDraft`):** Because an author's centroid standardized on itself collapses to $\mathbf{0}$, Prosegrain segments reference works into paragraph-aligned windows ($\ge 80$ words), standardizes each window using window-level $\mu_j, \max(\sigma_j, 1.5)$, and averages distances from the draft vector $z_{\text{draft}}$ to all reference windows $z_w$ (excluding self-pairs during calibration/LODO):
  $$\Delta_{\text{Burrows}}(z_a, z_b) = \frac{1}{V} \sum_{j=1}^{V} |z_{a,j} - z_{b,j}|, \qquad \Delta_{\text{Cosine}}(z_a, z_b) = 1 - \frac{z_a \cdot z_b}{\|z_a\|_2 \|z_b\|_2}$$
  Cosine Delta returns `unavailable` if either standardized vector has zero norm ($\|z\|_2 \le 10^{-12}$).

## 5. Two-Document Forensic Profiling & LODO Calibration

When a writer uploads exactly two works (e.g., two essays or an Extended Essay and an IA):
- Both works receive **equal weight** in cadence, punctuation, and function-word profiles.
- **Recurrent patterns** (present in 2/2 works) are separated from **single-document habits** (1/2 works) and **unsupported features**.
- **Leave-One-Document-Out (LODO) sensitivity** trains on Document A to score Document B, and vice versa. Divergent LODO scores or distinct observed register bands set an explicit instability flag and mark global alignment scores `provisional`.
- **Observed register ceiling** reports the upper observed band with document attribution and never acts as a hard stylistic prohibition.
- **Clause-like rhythm** counts punctuation and conjunction boundaries as an explicitly labeled heuristic (not a syntactic parse tree).

## 6. Composite Alignment Index, Editorial Clichés & Separate Quality Gate

- Five feature families (`cadence 0.32`, `function-words 0.28`, `punctuation 0.18`, `connectors 0.12`, `lexical 0.10`) are gated individually, outlier-capped at $|z| \le 4.0$, and renormalized **only across supported families** with coverage explicitly displayed.
- The 0–100 **Voice Alignment Index** is a monotone transform of calibrated composite distance — explicitly **not** an authorship probability or AI-detection score.
- **Editorial clichés** are literal, case-insensitive, bounded phrase flags excluded from default composite distance and never used in authorship claims.
- **Substantive Quality Gate** operates independently of style distance: any revision that drops a user-approved fact, figure, entity, or qualifier—or introduces a claim to avoid—is flagged `reject-substance-loss` regardless of how much stylometric distance decreases.

## References

- Burrows, J. (2002). "Delta: a measure of stylistic difference and a guide to likely authorship." *Literary and Linguistic Computing*, 17(3), 267–287.
- Evert, S., Proisl, T., Jannidis, F., Reger, I., Pielström, S., Schöch, C., & Vitt, T. (2017). "Understanding and explaining Delta measures for authorship attribution." *Digital Scholarship in the Humanities*, 32(suppl_2), ii4–ii16.
- McCarthy, P. M., & Jarvis, S. (2010). "MTLD, vocd-D, and HD-D: A validation study of sophisticated approaches to lexical diversity assessment." *Behavior Research Methods*, 42(2), 381–392.
- Stamatatos, E. (2017). "Authorship attribution using text distortion." *EACL 2017* (cross-topic caveats).

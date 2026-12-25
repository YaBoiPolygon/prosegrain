# Prosegrain Architecture

Prosegrain is structured as a strict TypeScript npm workspace so the **exact same deterministic stylometry math, segmentation, UTF-16 span tracking, and document extraction caps** run across the Node CLI, Node library, offline benchmark harness, and zero-backend browser Studio.

```mermaid
flowchart LR
  subgraph Inputs["Local User Inputs (In-Memory Only)"]
    F1[".txt / .md / .docx / .pdf"]
    F2["Pasted Reference Prose"]
    F3["Task Brief & Required Facts"]
    F4["Draft & Revised Draft"]
  end

  subgraph Extract["Shared Local Extractor (@prosegrain/core/extract)"]
    E1["TXT/MD UTF-8 Decoder"]
    E2["Mammoth Raw Text (No HTML)"]
    E3["Bundled PDF.js + Local Worker"]
    E4["Byte / Page / Timeout Caps"]
  end

  subgraph Core["Pure Deterministic Engine (@prosegrain/core)"]
    S1["Unicode Segmenter (UTF-16 Spans)"]
    S2["Voice Profile & 2-Doc Forensic LODO"]
    S3["Draft Auditor & Sentence Heatmap"]
    S4["Structural Paragraph Matcher"]
    S5["Task Blueprint + Separate Quality Gate"]
    S6["Bounded Diff & Aggregate Feedback"]
  end

  subgraph Surfaces["Execution Surfaces"]
    CLI["CLI (@prosegrain/cli)"]
    WEB["Static Browser Studio (apps/studio)"]
    BENCH["Offline Benchmark (bench/)"]
  end

  Inputs --> Extract --> Core
  Core --> CLI
  Core --> WEB
  Core --> BENCH
```

## Key Design Boundaries

1. **Zero duplicated math:** `apps/studio` and `packages/cli` both import pure functions from `@prosegrain/core`. Neither re-implements cadence, Delta, MTLD, segmentation, or quality-gate logic.
2. **I/O isolated in adapters:** `packages/core/src/*` (except `extract/`) contains zero filesystem, DOM, or network calls. File reading lives in `packages/cli` (Node `fs`) and `apps/studio` (`File.arrayBuffer()`).
3. **Strict client-side privacy:** `apps/studio` ships as a static Vite bundle under `/prosegrain/`. All document extraction (`mammoth`, bundled `pdfjs-dist` + static local `pdf.worker.min.mjs`) and stylometric scoring execute in local browser memory. Zero remote requests occur after initial asset load.
4. **Source-safe persistence by default:** `toSourceSafeProfile()` strips raw prose snippets and document text; `FeedbackProfile` stores only clamped scalar deltas and content-free pair signatures—never paths or draft sentences.
5. **Independent style and substance planes:** `auditDraft()` computes stylometric alignment; `evaluateQualityGate()` independently verifies required facts, metrics, entities, and claims to avoid; `compareRevisions()` rejects substance loss even when stylometric distance improves.

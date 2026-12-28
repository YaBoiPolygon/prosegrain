# Third-Party Notices & Public-Domain Data Attribution

## Software Licenses
Original code in Prosegrain is licensed under the MIT License (`LICENSE`).

Runtime dependencies included in builds:
- **React & React DOM** — MIT License (Meta Platforms, Inc.)
- **Mammoth** (`mammoth`) — BSD-2-Clause License (Michael Williamson) — used strictly for local raw-text DOCX extraction (`extractRawText`), without HTML rendering or external resource loading.
- **PDF.js** (`pdfjs-dist`) — Apache License 2.0 (Mozilla Foundation) — bundled locally with its worker script for offline text-based PDF extraction; no CDN or remote worker is loaded.
- **Model Context Protocol TypeScript SDK** (`@modelcontextprotocol/sdk`) & **Zod** (`zod`) — MIT License — used exclusively by the optional local stdio server (`@prosegrain/mcp`) for JSON-RPC transport and input schema validation.
- **Transformers.js** (`@huggingface/transformers@3.8.1`) — Apache License 2.0 (Hugging Face) & **ONNX Runtime Web** (`onnxruntime-web`) — MIT License (Microsoft) — lazily bundled inside an opt-in Web Worker (`localRewrite.worker.ts`) for optional in-browser rewriting. Zero runtime or weight bytes download on initial load.

Optional opt-in browser-local model weights (downloaded directly from Hugging Face Hub into browser cache only after explicit user consent; never shipped inside this repository):
- **`onnx-community/Qwen2.5-0.5B-Instruct`** (base `Qwen/Qwen2.5-0.5B-Instruct`, ONNX `q4f16`, ~467 MB) — Apache License 2.0 (WebGPU default).
- **`HuggingFaceTB/SmolLM2-360M-Instruct`** (ONNX `int8`, ~350 MB) — Apache License 2.0 (CPU/WebAssembly fallback).

## Fonts & Assets
All of these are served from the site itself. No font CDN, icon CDN or analytics script is loaded.
- **three.js** (`three`), MIT License. Includes `GLTFLoader` and the **meshoptimizer** decoder (MIT, Arseny Kapoulkine).
- **Besley** (Owen Earl, indestructible type*) and **Schibsted Grotesk** (Schibsted, Bakken & Bæck), SIL Open Font License 1.1, via Fontsource. The letter on the 3D type block is Besley's "P".
- **Kloofendal 48d Partly Cloudy (Pure Sky)** HDRI and **Marble 01** texture, [Poly Haven](https://polyhaven.com), CC0. Reduced by `tools/blender/pool_textures.py` to `sky.webp` and `stone.webp`.
- **`type-block.glb`** was modelled and baked for this project by `tools/blender/type_block.py`.

## Public-Domain Literary Corpora (`bench/corpora/` & Literary Demo)
Public-domain literary excerpts used for empirical benchmarking and the optional literary demo are derived from out-of-copyright 19th-century works sourced from Project Gutenberg plain UTF-8 texts, with all Project Gutenberg headers, footers, license notices, tables of contents, and chapter markers stripped prior to analysis:
- Jane Austen, *Pride and Prejudice* (1813) — source edition PG #1342
- Jane Austen, *Emma* (1815) — source edition PG #158
- Jane Austen, *Sense and Sensibility* (1811) — source edition PG #161
- Charles Dickens, *Great Expectations* (1861) — source edition PG #1400
- Charles Dickens, *Oliver Twist* (1838) — source edition PG #730
- Charles Dickens, *A Christmas Carol* (1843) — source edition PG #46

Full retrieval timestamps, source URLs, and SHA-256 checksums are recorded in [`bench/PROVENANCE.json`](bench/PROVENANCE.json). All synthetic demo texts (`packages/core/src/demos.ts`) were freshly authored for Prosegrain under the MIT License.

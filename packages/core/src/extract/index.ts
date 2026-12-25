import type { InputFormat } from "../types.js";

export const EXTRACTION_LIMITS = {
  maxFiles: 12,
  maxFileBytes: 10 * 1024 * 1024, // 10 MB per file
  maxExpandedBytes: 2 * 1024 * 1024, // 2 MB extracted UTF-8 text
  maxPdfPages: 150,
  parseTimeoutMs: 15_000,
} as const;

export interface ExtractOptions {
  /** Local static URL to bundled pdf.worker.min.mjs (required in browser; never a CDN URL). */
  pdfWorkerSrc?: string;
  maxFileBytes?: number;
  maxExpandedBytes?: number;
  maxPdfPages?: number;
  parseTimeoutMs?: number;
}

export interface ExtractedDocument {
  ok: true;
  fileName: string;
  format: Exclude<InputFormat, "paste">;
  text: string;
  byteLength: number;
  expandedBytes: number;
  pageCount?: number;
  warnings: string[];
}

export interface RejectedDocument {
  ok: false;
  fileName: string;
  format: Exclude<InputFormat, "paste"> | "unknown";
  error: string;
  guidance: string;
}

export type ExtractionOutcome = ExtractedDocument | RejectedDocument;

export function detectFileFormat(fileName: string): Exclude<InputFormat, "paste"> | "unknown" {
  const lower = fileName.toLowerCase().trim();
  if (lower.endsWith(".txt")) return "txt";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "md";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pdf")) return "pdf";
  return "unknown";
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms.`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function normalizeExtractedText(raw: string, maxExpandedBytes: number): {
  text: string;
  expandedBytes: number;
  truncated: boolean;
} {
  // Strip UTF-8 BOM and null bytes, normalize excessive blank lines while preserving paragraph breaks
  let cleaned = raw.replace(/^\uFEFF/, "").replace(/\u0000/g, "");
  cleaned = cleaned.replace(/[ \t]+(\r?\n)/g, "$1").replace(/(\r?\n){3,}/g, "\n\n").trim();

  const encoder = new TextEncoder();
  const bytes = encoder.encode(cleaned).length;
  if (bytes > maxExpandedBytes) {
    cleaned = cleaned.slice(0, Math.floor(maxExpandedBytes * 0.9)).trim();
    return {
      text: cleaned,
      expandedBytes: encoder.encode(cleaned).length,
      truncated: true,
    };
  }
  return { text: cleaned, expandedBytes: bytes, truncated: false };
}

async function extractDocxBytes(bytes: Uint8Array): Promise<{ text: string; warnings: string[] }> {
  const mammothMod = await import("mammoth");
  const extractRawText =
    mammothMod.extractRawText ??
    (mammothMod as unknown as { default?: { extractRawText?: typeof mammothMod.extractRawText } }).default
      ?.extractRawText;

  if (typeof extractRawText !== "function") {
    throw new Error("DOCX raw-text extractor failed to load.");
  }

  const isNode = typeof process !== "undefined" && Boolean(process.versions?.node) && typeof window === "undefined";
  const input = isNode
    ? { buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
    : { arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer };

  const result = await extractRawText(input);
  const warnings = (result.messages ?? [])
    .filter((m) => m.type === "warning" || m.type === "error")
    .map((m) => `DOCX notice: ${m.message}`);

  return { text: result.value ?? "", warnings };
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
}

async function extractPdfBytes(
  bytes: Uint8Array,
  options: ExtractOptions
): Promise<{ text: string; pageCount: number; warnings: string[] }> {
  const isNode = typeof process !== "undefined" && Boolean(process.versions?.node) && typeof window === "undefined";
  const pdfjs = isNode
    ? await import("pdfjs-dist/legacy/build/pdf.mjs")
    : await import("pdfjs-dist");

  if (!isNode && options.pdfWorkerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = options.pdfWorkerSrc;
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/password/i.test(msg)) {
      throw new Error("ENCRYPTED_PDF");
    }
    throw err;
  }

  const maxPages = options.maxPdfPages ?? EXTRACTION_LIMITS.maxPdfPages;
  const totalPages = pdfDoc.numPages;
  const pagesToRead = Math.min(totalPages, maxPages);
  const warnings: string[] = [];

  if (totalPages > maxPages) {
    warnings.push(`PDF has ${totalPages} pages; capped extraction at the first ${maxPages} pages.`);
  }

  const pageTexts: string[] = [];
  let multiColumnHits = 0;

  try {
    for (let pageNum = 1; pageNum <= pagesToRead; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const content = await page.getTextContent();
      const items = content.items as PdfTextItem[];

      const lines: string[] = [];
      let currentLine = "";
      let prevY: number | null = null;
      let prevX: number | null = null;

      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        const str = item.str ?? "";
        if (!str && !item.hasEOL) continue;

        const x = item.transform?.[4] ?? 0;
        const y = item.transform?.[5] ?? 0;

        if (prevY !== null) {
          const dy = Math.abs(y - prevY);
          // Heuristic: large vertical jump indicates a new paragraph
          if (dy > 18) {
            if (currentLine.trim()) lines.push(currentLine.trim());
            lines.push("");
            currentLine = str;
          } else if (dy > 4) {
            if (currentLine.trim()) lines.push(currentLine.trim());
            currentLine = str;
          } else {
            // Same visual line; large horizontal gap suggests multi-column layout
            if (prevX !== null && Math.abs(x - prevX) > 160 && currentLine.trim().length > 15) {
              multiColumnHits++;
            }
            const needsSpace = currentLine.length > 0 && !currentLine.endsWith(" ") && !str.startsWith(" ");
            currentLine += (needsSpace ? " " : "") + str;
          }
        } else {
          currentLine = str;
        }

        if (item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = "";
          prevY = null;
          prevX = null;
        } else {
          prevY = y;
          prevX = x;
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
      pageTexts.push(lines.join("\n"));
    }
  } finally {
    await pdfDoc.destroy();
  }

  if (multiColumnHits >= 4) {
    warnings.push(
      "Possible multi-column PDF detected: review reading order in the editable preview or paste plain text if columns interleaved."
    );
  }

  const combined = pageTexts.join("\n\n").trim();
  const avgCharsPerPage = pagesToRead > 0 ? combined.replace(/\s+/g, "").length / pagesToRead : 0;
  if (combined.length === 0 || (pagesToRead >= 1 && avgCharsPerPage < 20)) {
    throw new Error("SCANNED_OR_EMPTY_PDF");
  }

  return { text: combined, pageCount: totalPages, warnings };
}

/**
 * Extracts bounded plain text locally from .txt, .md, .docx, or text-based .pdf bytes.
 * Never makes network calls, never executes embedded scripts, and never accepts silently empty output.
 */
export async function extractDocumentFromBytes(
  fileName: string,
  bytes: Uint8Array,
  options: ExtractOptions = {}
): Promise<ExtractionOutcome> {
  const format = detectFileFormat(fileName);
  if (format === "unknown") {
    return {
      ok: false,
      fileName,
      format: "unknown",
      error: "Unsupported file extension.",
      guidance: "Upload a .txt, .md, .docx, or text-based .pdf file, or paste your writing directly.",
    };
  }

  const maxFileBytes = options.maxFileBytes ?? EXTRACTION_LIMITS.maxFileBytes;
  const maxExpandedBytes = options.maxExpandedBytes ?? EXTRACTION_LIMITS.maxExpandedBytes;
  const parseTimeoutMs = options.parseTimeoutMs ?? EXTRACTION_LIMITS.parseTimeoutMs;

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      fileName,
      format,
      error: "File is empty (0 bytes).",
      guidance: "Select a non-empty document or paste text directly.",
    };
  }

  if (bytes.byteLength > maxFileBytes) {
    return {
      ok: false,
      fileName,
      format,
      error: `File size (${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB) exceeds the ${(maxFileBytes / (1024 * 1024)).toFixed(0)} MB safety limit.`,
      guidance: "Trim the document or paste the relevant prose sections directly.",
    };
  }

  try {
    let rawText = "";
    let pageCount: number | undefined;
    const warnings: string[] = [];

    if (format === "txt" || format === "md") {
      rawText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } else if (format === "docx") {
      const res = await withTimeout(extractDocxBytes(bytes), parseTimeoutMs, "DOCX extraction");
      rawText = res.text;
      warnings.push(...res.warnings);
    } else if (format === "pdf") {
      const res = await withTimeout(extractPdfBytes(bytes, options), parseTimeoutMs, "PDF extraction");
      rawText = res.text;
      pageCount = res.pageCount;
      warnings.push(...res.warnings);
    }

    const norm = normalizeExtractedText(rawText, maxExpandedBytes);
    if (norm.truncated) {
      warnings.push(
        `Extracted text exceeded ${(maxExpandedBytes / (1024 * 1024)).toFixed(1)} MB and was capped for local browser safety.`
      );
    }

    if (norm.text.length === 0) {
      return {
        ok: false,
        fileName,
        format,
        error: "No readable text could be extracted from this file.",
        guidance: "Verify the file contains selectable prose or paste the text directly into the editor.",
      };
    }

    return {
      ok: true,
      fileName,
      format,
      text: norm.text,
      byteLength: bytes.byteLength,
      expandedBytes: norm.expandedBytes,
      ...(pageCount !== undefined ? { pageCount } : {}),
      warnings,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "ENCRYPTED_PDF") {
      return {
        ok: false,
        fileName,
        format,
        error: "PDF is password-protected or encrypted.",
        guidance: "Export an unlocked copy or copy-paste the prose directly into the Studio.",
      };
    }
    if (msg === "SCANNED_OR_EMPTY_PDF") {
      return {
        ok: false,
        fileName,
        format,
        error: "PDF appears to be scanned/image-only or contains no selectable text.",
        guidance: "Prosegrain runs locally without OCR; run local OCR first or paste the text directly.",
      };
    }
    return {
      ok: false,
      fileName,
      format,
      error: `Failed to parse ${format.toUpperCase()}: ${msg}`,
      guidance: "Check that the file is a valid uncorrupted document, or paste its text directly.",
    };
  }
}

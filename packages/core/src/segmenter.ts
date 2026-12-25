import type {
  ParagraphRole,
  ParagraphSpan,
  ParagraphVector,
  PunctuationCounts,
  SegmentationResult,
  SentenceSpan,
} from "./types.js";
import {
  ABBREVIATIONS,
  CLAUSE_CONJUNCTIONS,
  DISCOURSE_CONNECTORS,
  FUNCTION_WORD_SET,
} from "./vocab.js";
import { mean, stdDev } from "./stats.js";

export const MAX_INPUT_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_SENTENCES = 25_000;

const WORD_REGEX = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
const CLOSING_PUNCT = new Set(['"', "'", "”", "’", ")", "]", "»"]);

export function normalizeApostrophes(text: string): string {
  return text.replace(/[\u2018\u2019\u02BC]/g, "'");
}

export function tokenizeWords(text: string): string[] {
  const normalized = normalizeApostrophes(text).toLowerCase();
  const matches = normalized.match(WORD_REGEX);
  if (!matches) return [];
  // Filter out pure numeric tokens from lexical word stream only if needed?
  // Keep alphanumeric words containing at least one Unicode letter so "3.14" isn't counted as two words,
  // while "2024" or "v2" stays clean. Specifically require at least one letter for lexical words.
  return matches.filter((tok) => /\p{L}/u.test(tok));
}

export function countPunctuation(text: string): PunctuationCounts {
  let commas = 0;
  let semicolons = 0;
  let colons = 0;
  let emDashes = 0;
  let parentheses = 0;
  let questions = 0;
  let exclamations = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ",") commas++;
    else if (ch === ";") semicolons++;
    else if (ch === ":") colons++;
    else if (ch === "—" || ch === "–") emDashes++;
    else if (ch === "-" && text[i + 1] === "-") {
      emDashes++;
      i++;
    } else if (ch === " " && text[i + 1] === "-" && text[i + 2] === " ") {
      emDashes++;
      i += 2;
    } else if (ch === "(") parentheses++;
    else if (ch === "?") questions++;
    else if (ch === "!") exclamations++;
  }

  return { commas, semicolons, colons, emDashes, parentheses, questions, exclamations };
}

export function extractConnectors(sentenceText: string): {
  connectors: string[];
  initialConnectors: string[];
} {
  const lower = normalizeApostrophes(sentenceText).toLowerCase();
  const connectors: string[] = [];
  const initialConnectors: string[] = [];
  const trimmedStart = lower.replace(/^[\s"'“‘(\[]+/, "");

  for (let i = 0; i < DISCOURSE_CONNECTORS.length; i++) {
    const phrase = DISCOURSE_CONNECTORS[i]!.phrase;
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "gu");
    const matches = lower.match(regex);
    if (matches && matches.length > 0) {
      for (let m = 0; m < matches.length; m++) {
        connectors.push(phrase);
      }
      const startRegex = new RegExp(`^${escaped}(?![\\p{L}\\p{N}])`, "u");
      if (startRegex.test(trimmedStart)) {
        initialConnectors.push(phrase);
      }
    }
  }
  return { connectors, initialConnectors };
}

function isAbbreviationAt(text: string, dotIndex: number): boolean {
  // Look backward to find the token ending at dotIndex
  let start = dotIndex - 1;
  while (start >= 0 && /[\p{L}.]/u.test(text[start]!)) {
    start--;
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase();
  if (!token) return false;
  if (ABBREVIATIONS.has(token)) return true;
  // Single capital letter initial (e.g. "J. K. Rowling")
  if (token.length === 1 && /\p{Lu}/u.test(text[dotIndex - 1]!)) return true;
  // Multi-dot initialism like "e.g" or "u.s"
  if (/^([a-z]\.)+[a-z]$/.test(token)) return true;
  return false;
}

function isDecimalAt(text: string, dotIndex: number): boolean {
  const prev = dotIndex > 0 ? text[dotIndex - 1]! : "";
  const next = dotIndex + 1 < text.length ? text[dotIndex + 1]! : "";
  return /[0-9]/.test(prev) && /[0-9]/.test(next);
}

function isEllipsisPart(text: string, dotIndex: number): boolean {
  return text[dotIndex + 1] === "." || text[dotIndex - 1] === ".";
}

function isUrlOrFilenameDot(text: string, dotIndex: number): boolean {
  const prev = dotIndex > 0 ? text[dotIndex - 1]! : "";
  const next = dotIndex + 1 < text.length ? text[dotIndex + 1]! : "";
  return /[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(next);
}

interface RawSpan {
  start: number;
  end: number;
  text: string;
}

/**
 * Strips Markdown fenced code blocks from segmentation while preserving exact UTF-16 offsets
 * by masking code characters with spaces rather than changing string length.
 */
function maskFencedCodeBlocks(text: string): { masked: string; codeBlockCount: number } {
  const lines = text.split(/(\r\n|\n|\r)/);
  let inFence = false;
  let fenceChar = "";
  let codeBlockCount = 0;
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const part = lines[i]!;
    if (part === "\r\n" || part === "\n" || part === "\r") {
      out.push(part);
      continue;
    }
    const fenceMatch = part.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
        codeBlockCount++;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      out.push(" ".repeat(part.length));
      continue;
    }
    if (inFence) {
      out.push(" ".repeat(part.length));
    } else {
      out.push(part);
    }
  }
  return { masked: out.join(""), codeBlockCount };
}

function splitParagraphSpans(maskedText: string, originalText: string): RawSpan[] {
  const spans: RawSpan[] = [];
  const separatorRegex = /(?:\r\n|\n|\r)[ \t]*(?:\r\n|\n|\r)+/g;
  let lastEnd = 0;
  let match: RegExpExecArray | null;

  const pushTrimmed = (rawStart: number, rawEnd: number) => {
    let s = rawStart;
    let e = rawEnd;
    while (s < e && /\s/.test(maskedText[s]!)) s++;
    while (e > s && /\s/.test(maskedText[e - 1]!)) e--;
    if (e <= s) return;
    const rawSlice = originalText.slice(s, e);
    // Skip pure markdown headings (e.g. "# Title") or horizontal rules from prose paragraphs
    const trimmedMasked = maskedText.slice(s, e).trim();
    if (/^#{1,6}\s+/.test(trimmedMasked) && !trimmedMasked.includes("\n")) return;
    if (/^[-*_]{3,}$/.test(trimmedMasked)) return;
    spans.push({ start: s, end: e, text: rawSlice });
  };

  while ((match = separatorRegex.exec(maskedText)) !== null) {
    pushTrimmed(lastEnd, match.index);
    lastEnd = match.index + match[0].length;
  }
  pushTrimmed(lastEnd, maskedText.length);
  return spans;
}

function splitSentenceSpansInParagraph(
  originalText: string,
  paraStart: number,
  paraEnd: number
): RawSpan[] {
  const spans: RawSpan[] = [];
  let sentStart = paraStart;

  const pushSentence = (rawStart: number, rawEnd: number) => {
    let s = rawStart;
    let e = rawEnd;
    while (s < e && /\s/.test(originalText[s]!)) s++;
    while (e > s && /\s/.test(originalText[e - 1]!)) e--;
    if (e <= s) return;
    // Strip leading markdown list bullets from span start if purely list prefix
    const slice = originalText.slice(s, e);
    const bulletMatch = slice.match(/^(?:[-*+]\s+|\d+\.\s+)/);
    if (bulletMatch) {
      s += bulletMatch[0].length;
      while (s < e && /\s/.test(originalText[s]!)) s++;
    }
    if (e <= s) return;
    spans.push({ start: s, end: e, text: originalText.slice(s, e) });
  };

  let i = paraStart;
  while (i < paraEnd) {
    const ch = originalText[i]!;
    if (ch === "." || ch === "!" || ch === "?") {
      if (ch === ".") {
        if (
          isDecimalAt(originalText, i) ||
          isUrlOrFilenameDot(originalText, i) ||
          isAbbreviationAt(originalText, i)
        ) {
          i++;
          continue;
        }
        // Handle ellipsis: consume consecutive dots, split only if followed by space + uppercase/quote
        if (isEllipsisPart(originalText, i)) {
          while (i + 1 < paraEnd && originalText[i + 1] === ".") i++;
        }
      } else {
        // Consume repeated !?
        while (i + 1 < paraEnd && (originalText[i + 1] === "!" || originalText[i + 1] === "?")) {
          i++;
        }
      }

      // Consume any closing quotes/brackets immediately following terminal punctuation
      let endIdx = i + 1;
      while (endIdx < paraEnd && CLOSING_PUNCT.has(originalText[endIdx]!)) {
        endIdx++;
      }

      // Check whether this is end of paragraph or followed by whitespace (or dialogue tag rules)
      if (endIdx >= paraEnd) {
        pushSentence(sentStart, endIdx);
        sentStart = endIdx;
        i = endIdx;
        continue;
      }

      if (/\s/.test(originalText[endIdx]!)) {
        // Look ahead past whitespace
        let nextNonWs = endIdx;
        while (nextNonWs < paraEnd && /\s/.test(originalText[nextNonWs]!)) {
          nextNonWs++;
        }
        // Dialogue tag heuristic: `"Wait!" she said.` -> keep together if lowercase attribution follows quote
        const endedWithQuote = endIdx > i + 1 && /["'”’]/.test(originalText[endIdx - 1]!);
        const nextChar = nextNonWs < paraEnd ? originalText[nextNonWs]! : "";
        const isDialogueAttribution =
          endedWithQuote &&
          /\p{Ll}/u.test(nextChar) &&
          /^(?:he|she|they|i|we|said|asked|replied|whispered|shouted|muttered|added|continued)\b/i.test(
            originalText.slice(nextNonWs, Math.min(paraEnd, nextNonWs + 16))
          );

        if (!isDialogueAttribution) {
          pushSentence(sentStart, endIdx);
          sentStart = nextNonWs;
          i = nextNonWs;
          continue;
        }
      }
      i = endIdx;
      continue;
    }
    i++;
  }

  if (sentStart < paraEnd) {
    pushSentence(sentStart, paraEnd);
  }
  return spans;
}

function classifyParagraphRole(
  index: number,
  total: number,
  text: string,
  sentences: readonly SentenceSpan[]
): ParagraphRole {
  if (index === 0) return "opening";
  if (total >= 2 && index === total - 1) return "closing";
  const hasNumbersOrCitations = /\b\d+(?:\.\d+)?%?\b|\([A-Z][a-z]+,?\s+\d{4}\)/.test(text);
  if (hasNumbersOrCitations) return "evidence";
  const firstSentence = sentences[0];
  if (firstSentence && firstSentence.initialConnectors.length > 0) return "transition";
  return "argument";
}

function computeParagraphVector(sentences: readonly SentenceSpan[]): ParagraphVector {
  const lengths = sentences.map((s) => s.wordCount);
  const wordCount = lengths.reduce((a, b) => a + b, 0);
  const scale = wordCount > 0 ? 1000 / wordCount : 0;

  let commas = 0;
  let complexPunct = 0;
  let connectors = 0;
  let fwCount = 0;

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i]!;
    commas += s.punctuation.commas;
    complexPunct +=
      s.punctuation.semicolons +
      s.punctuation.colons +
      s.punctuation.emDashes +
      s.punctuation.parentheses;
    connectors += s.connectors.length;
    for (let w = 0; w < s.words.length; w++) {
      if (FUNCTION_WORD_SET.has(s.words[w]!)) fwCount++;
    }
  }

  const totalS = Math.max(sentences.length, 1);
  const shortFrac = lengths.filter((l) => l <= 12).length / totalS;
  const longFrac = lengths.filter((l) => l > 25).length / totalS;

  return {
    sentenceCount: sentences.length,
    wordCount,
    meanSentLen: mean(lengths),
    sentLenStd: stdDev(lengths, false),
    shortFrac,
    longFrac,
    commaPer1k: commas * scale,
    complexPunctPer1k: complexPunct * scale,
    connectorPer1k: connectors * scale,
    functionWordRatio: wordCount > 0 ? fwCount / wordCount : 0,
  };
}

export function segmentDocument(
  text: string,
  docId = "doc-0",
  docIndex = 0
): SegmentationResult {
  const warnings: string[] = [];
  const originalBytes = new TextEncoder().encode(text).length;
  let workingText = text;
  let truncated = false;

  if (originalBytes > MAX_INPUT_BYTES) {
    // Truncate cleanly on UTF-16 character boundary approximating MAX_INPUT_BYTES
    workingText = text.slice(0, Math.floor(MAX_INPUT_BYTES * 0.9));
    truncated = true;
    warnings.push(
      `Input exceeded ${MAX_INPUT_BYTES.toLocaleString()} bytes (${originalBytes.toLocaleString()} bytes); truncated for bounded local analysis.`
    );
  }

  if (workingText.trim().length === 0) {
    return {
      paragraphs: [],
      sentences: [],
      words: [],
      warnings: ["Input text is empty."],
      truncated,
      originalBytes,
    };
  }

  const { masked, codeBlockCount } = maskFencedCodeBlocks(workingText);
  if (codeBlockCount > 0) {
    warnings.push(
      `Skipped ${codeBlockCount} fenced Markdown code block(s) from prose stylometry while preserving UTF-16 offsets.`
    );
  }

  const rawParagraphs = splitParagraphSpans(masked, workingText);
  const paragraphs: ParagraphSpan[] = [];
  const allSentences: SentenceSpan[] = [];
  const allWords: string[] = [];

  for (let pIdx = 0; pIdx < rawParagraphs.length; pIdx++) {
    const rawPara = rawParagraphs[pIdx]!;
    const rawSents = splitSentenceSpansInParagraph(workingText, rawPara.start, rawPara.end);
    const paraSentences: SentenceSpan[] = [];

    for (let sIdx = 0; sIdx < rawSents.length; sIdx++) {
      if (allSentences.length >= MAX_SENTENCES) {
        truncated = true;
        warnings.push(`Reached sentence cap (${MAX_SENTENCES}); remaining sentences were omitted.`);
        break;
      }
      const rs = rawSents[sIdx]!;
      const words = tokenizeWords(rs.text);
      // Skip punctuation-only / non-lexical fragments
      if (words.length === 0) continue;

      const punct = countPunctuation(rs.text);
      const { connectors, initialConnectors } = extractConnectors(rs.text);
      const punctClauseBoundaries =
        punct.commas + punct.semicolons + punct.colons + punct.emDashes;
      let conjClauseBoundaries = 0;
      for (let w = 1; w < words.length; w++) {
        if (CLAUSE_CONJUNCTIONS.has(words[w]!)) conjClauseBoundaries++;
      }

      const sent: SentenceSpan = {
        index: allSentences.length,
        docId,
        paragraphIndex: paragraphs.length,
        text: rs.text,
        start: rs.start,
        end: rs.end,
        words,
        wordCount: words.length,
        punctuation: punct,
        starter1: words[0] ?? "",
        starter2: words.length >= 2 ? `${words[0]} ${words[1]}` : (words[0] ?? ""),
        endingWord: words[words.length - 1] ?? "",
        connectors,
        initialConnectors,
        clauseBoundaries: 1 + punctClauseBoundaries + conjClauseBoundaries,
        punctClauseBoundaries,
        conjClauseBoundaries,
      };

      paraSentences.push(sent);
      allSentences.push(sent);
      for (let w = 0; w < words.length; w++) {
        allWords.push(words[w]!);
      }
    }

    if (paraSentences.length === 0) continue;

    const paraWordCount = paraSentences.reduce((acc, s) => acc + s.wordCount, 0);
    paragraphs.push({
      id: `${docId}:p${paragraphs.length}`,
      index: paragraphs.length,
      docId,
      docIndex,
      text: rawPara.text,
      start: rawPara.start,
      end: rawPara.end,
      sentences: paraSentences,
      wordCount: paraWordCount,
      sentenceCount: paraSentences.length,
      role: "argument", // updated once total paragraph count is known
      vector: computeParagraphVector(paraSentences),
    });

    if (allSentences.length >= MAX_SENTENCES) break;
  }

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]!;
    p.role = classifyParagraphRole(i, paragraphs.length, p.text, p.sentences);
  }

  if (allWords.length === 0) {
    warnings.push("No lexical prose words were found after segmentation.");
  }

  return {
    paragraphs,
    sentences: allSentences,
    words: allWords,
    warnings,
    truncated,
    originalBytes,
  };
}

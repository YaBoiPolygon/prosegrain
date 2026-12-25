import type { ClicheFlag, SentenceSpan } from "./types.js";
import { EDITORIAL_CLICHES } from "./vocab.js";
import { normalizeApostrophes } from "./segmenter.js";

/**
 * Literal, bounded, case-insensitive editorial cliché scanner.
 * Preserves exact UTF-16 character offsets in the original text.
 */
export function scanEditorialCliches(
  originalText: string,
  sentences: readonly SentenceSpan[]
): ClicheFlag[] {
  const flags: ClicheFlag[] = [];
  const normalized = normalizeApostrophes(originalText).toLowerCase();
  // Note: normalizeApostrophes preserves 1:1 UTF-16 string length (single code-unit replacement).

  for (let c = 0; c < EDITORIAL_CLICHES.length; c++) {
    const def = EDITORIAL_CLICHES[c]!;
    const escaped = def.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "gu");
    let match: RegExpExecArray | null;
    while ((match = regex.exec(normalized)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      let sentenceIndex = -1;
      for (let s = 0; s < sentences.length; s++) {
        const sent = sentences[s]!;
        if (start >= sent.start && end <= sent.end) {
          sentenceIndex = sent.index;
          break;
        }
      }
      flags.push({
        phrase: def.phrase,
        start,
        end,
        sentenceIndex,
        explanation: def.explanation,
      });
    }
  }

  flags.sort((a, b) => a.start - b.start || a.end - b.end);
  return flags;
}

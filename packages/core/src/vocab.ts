export const FUNCTION_WORD_VOCAB_VERSION = "en-fw-80-v1";

/**
 * Fixed, versioned 80-item English function-word vocabulary for Burrows' and Cosine Delta.
 * Kept domain-neutral to separate syntactic/stylistic habits from document topic.
 */
export const FUNCTION_WORDS: readonly string[] = [
  "the", "of", "and", "to", "a", "in", "that", "is", "it", "for",
  "as", "with", "on", "be", "at", "by", "this", "from", "or", "an",
  "are", "but", "not", "which", "we", "they", "have", "has", "had", "was",
  "were", "will", "would", "can", "could", "should", "may", "might", "if", "when",
  "while", "because", "although", "though", "than", "then", "so", "yet", "nor", "both",
  "each", "every", "all", "some", "any", "no", "most", "more", "less", "very",
  "only", "just", "also", "even", "still", "into", "over", "under", "between", "through",
  "after", "before", "without", "within", "about", "there", "here", "their", "its", "our",
] as const;

export const FUNCTION_WORD_SET: ReadonlySet<string> = new Set(FUNCTION_WORDS);

export interface ConnectorDefinition {
  phrase: string;
  category: "contrast" | "causal" | "additive" | "sequence" | "concession" | "exemplification";
}

export const DISCOURSE_CONNECTORS: readonly ConnectorDefinition[] = [
  { phrase: "however", category: "contrast" },
  { phrase: "in contrast", category: "contrast" },
  { phrase: "on the other hand", category: "contrast" },
  { phrase: "conversely", category: "contrast" },
  { phrase: "whereas", category: "contrast" },
  { phrase: "instead", category: "contrast" },
  { phrase: "nevertheless", category: "concession" },
  { phrase: "nonetheless", category: "concession" },
  { phrase: "although", category: "concession" },
  { phrase: "even though", category: "concession" },
  { phrase: "still", category: "concession" },
  { phrase: "therefore", category: "causal" },
  { phrase: "consequently", category: "causal" },
  { phrase: "as a result", category: "causal" },
  { phrase: "thus", category: "causal" },
  { phrase: "hence", category: "causal" },
  { phrase: "because of", category: "causal" },
  { phrase: "due to", category: "causal" },
  { phrase: "so that", category: "causal" },
  { phrase: "furthermore", category: "additive" },
  { phrase: "moreover", category: "additive" },
  { phrase: "in addition", category: "additive" },
  { phrase: "additionally", category: "additive" },
  { phrase: "similarly", category: "additive" },
  { phrase: "meanwhile", category: "sequence" },
  { phrase: "subsequently", category: "sequence" },
  { phrase: "in conclusion", category: "sequence" },
  { phrase: "overall", category: "sequence" },
  { phrase: "for example", category: "exemplification" },
  { phrase: "for instance", category: "exemplification" },
  { phrase: "specifically", category: "exemplification" },
  { phrase: "notably", category: "exemplification" },
  { phrase: "importantly", category: "exemplification" },
  { phrase: "this means", category: "causal" },
  { phrase: "this shows", category: "causal" },
  { phrase: "this suggests", category: "causal" },
] as const;

export interface EditorialClicheDefinition {
  phrase: string;
  explanation: string;
}

/**
 * Editorial cliché & inflated filler dictionary.
 * Strictly presented as editorial style flags — never as authorship or AI probability evidence.
 */
export const EDITORIAL_CLICHES: readonly EditorialClicheDefinition[] = [
  { phrase: "delve", explanation: "Overused editorial filler; prefer a concrete verb such as examine, trace, or inspect." },
  { phrase: "tapestry", explanation: "Stock metaphor that softens concrete structure; name the actual components or relationships." },
  { phrase: "testament", explanation: "Inflated phrasing ('serves as a testament'); state directly what the evidence shows." },
  { phrase: "underscore", explanation: "Frequent boilerplate emphasis verb; prefer show, confirm, or explain why it matters." },
  { phrase: "pivotal", explanation: "Generic intensifier; explain the specific causal consequence instead." },
  { phrase: "multifaceted", explanation: "Vague complexity filler; list the concrete dimensions directly." },
  { phrase: "nuanced", explanation: "Often replaces actual nuance with a label; state the qualifying condition." },
  { phrase: "intricate", explanation: "Generic complexity adjective; specify what makes the mechanism non-trivial." },
  { phrase: "realm", explanation: "Elevated filler ('in the realm of'); use the direct domain name." },
  { phrase: "paradigm", explanation: "Heavy abstract noun unless referring to a specific scientific or programming paradigm." },
  { phrase: "synergy", explanation: "Corporate boilerplate; describe the concrete interaction or gain." },
  { phrase: "leverage", explanation: "Overused business verb; prefer use, apply, or build on." },
  { phrase: "foster", explanation: "Soft abstract verb; state the concrete mechanism." },
  { phrase: "embark", explanation: "Dramatic boilerplate ('embark on a journey'); use start or begin." },
  { phrase: "beacon", explanation: "Stock metaphor; replace with observable detail." },
  { phrase: "cornerstone", explanation: "Cliché metaphor; specify what depends on it." },
  { phrase: "paramount", explanation: "Inflated emphasis adjective; explain the stakes directly." },
  { phrase: "it is important to note", explanation: "Throat-clearing meta-phrase; cut it and lead with the point itself." },
  { phrase: "it is worth noting", explanation: "Throat-clearing meta-phrase; state the observation directly." },
  { phrase: "in today's world", explanation: "Empty opener; anchor to the specific technical or historical context." },
  { phrase: "plays a crucial role", explanation: "Generic importance claim; specify the exact causal effect." },
  { phrase: "shed light on", explanation: "Stock idiom; state what became measurable or clear." },
  { phrase: "pave the way", explanation: "Stock idiom; describe what the work enabled." },
  { phrase: "ever-evolving", explanation: "Generic cliché opener; name what actually changed." },
  { phrase: "in conclusion", explanation: "Mechanical signposting; prefer a substantive closing claim." },
] as const;

export const CLAUSE_CONJUNCTIONS: ReadonlySet<string> = new Set([
  "and", "but", "or", "nor", "yet", "so", "because", "although", "though",
  "while", "whereas", "since", "unless", "until", "if", "when", "that", "which", "who",
]);

export const ABBREVIATIONS: ReadonlySet<string> = new Set([
  "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "eq",
  "no", "vol", "pp", "al", "inc", "ltd", "corp", "dept", "est", "approx",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "e.g", "i.e", "u.s", "u.k", "ph.d", "m.s", "b.s", "a.m", "p.m",
]);

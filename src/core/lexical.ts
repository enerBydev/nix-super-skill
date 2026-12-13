// Shared lexical scoring used by the embedding-free fallbacks.
//
// Nix option and package names contain dots and dashes, so a term keeps them
// ("services.postgresql.enable") instead of splitting into pieces that match
// everything. The same scoring powers VectorStore.searchText and the packaged
// knowledge bootstrap's choice of which chunks to index first.

export const LEXICAL_MAX_TERMS = 16;

// Glue words that would otherwise match almost every document as substrings
// ("in" matches "pins", "inputs", ...), drowning the meaningful terms.
const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from",
  "how", "i", "in", "is", "it", "my", "of", "on", "or", "the", "to", "use", "what",
  "when", "where", "which", "with", "you",
]);

export interface LexicalDocument {
  title: string;
  content: string;
  source: string;
}

/** Lowercase search terms from free text, in stable input order. */
export function lexicalTerms(text: string): string[] {
  const terms = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[a-z0-9][a-z0-9_.-]*/g)) {
    const term = match[0].replace(/[.-]+$/, "");
    if (term.length >= 2 && !STOPWORDS.has(term)) terms.add(term);
    if (terms.size >= LEXICAL_MAX_TERMS) break;
  }
  return [...terms];
}

/**
 * Title matches weigh more than body or source matches, normalized by the
 * number of terms so scores stay comparable across queries.
 */
export function lexicalScore(document: LexicalDocument, terms: string[]): number {
  if (terms.length === 0) return 0;
  const title = document.title.toLowerCase();
  const content = document.content.toLowerCase();
  const source = document.source.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) score += 3;
    else if (content.includes(term)) score += 1;
    else if (source.includes(term)) score += 1;
  }
  return score / terms.length;
}

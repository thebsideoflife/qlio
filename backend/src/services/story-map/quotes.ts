/**
 * Verbatim checks for scene titles: a title in quotes must be a contiguous
 * run of words from one spoken sentence, same order, nothing added. Case,
 * punctuation and curly quotes don't count.
 */

export function quoteWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\s-]+/g, " ")
    .replace(/-/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

/** True when `quote` appears word for word, in order, inside `sentence`. */
export function isVerbatim(quote: string, sentence: string): boolean {
  const q = quoteWords(quote);
  const s = quoteWords(sentence);
  if (!q.length || q.length > s.length) return false;
  outer: for (let i = 0; i + q.length <= s.length; i++) {
    for (let j = 0; j < q.length; j++) if (s[i + j] !== q[j]) continue outer;
    return true;
  }
  return false;
}

/** "you lied to me from the start" → "You Lied to Me From the Start" */
export function titleCase(text: string): string {
  const small = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "via"]);
  const words = text.trim().replace(/\s+/g, " ").split(" ");
  return words
    .map((w, i) => {
      const lower = w.toLowerCase();
      if (i > 0 && i < words.length - 1 && small.has(lower.replace(/[^a-z]/g, ""))) return lower;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/** The words of a quoted title, without its quotation marks; null when the title isn't quoted. */
export function quotedText(title: string): string | null {
  const m = title.trim().match(/^["“](.+)["”]$/);
  return m ? m[1].trim() : null;
}

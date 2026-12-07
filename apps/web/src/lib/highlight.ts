/** A piece of a search snippet: plain text, or the words that matched. */
export interface SnippetPart {
  text: string;
  hit: boolean;
}

/**
 * Split a search snippet into text and matches. Document hits mark a match with control characters (STX … ETX), so
 * brackets in the text are left alone. Note, task and board hits are marked with `[ … ]`: those pairs are the match, and
 * a bracket pair around only blanks (a `[ ]` checkbox) or one that does not close is real text and stays.
 */
export function snippetParts(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  const push = (text: string, hit: boolean) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += text;
    else parts.push({ text, hit });
  };
  if (snippet.includes("\u0002")) {
    let hit = false;
    for (const piece of snippet.split(/(\u0002|\u0003)/)) {
      if (piece === "\u0002") hit = true;
      else if (piece === "\u0003") hit = false;
      else push(piece, hit);
    }
    return parts;
  }
  let at = 0;
  for (const m of snippet.matchAll(/\[([^[\]]*\S[^[\]]*)\]/g)) {
    push(snippet.slice(at, m.index), false);
    push(m[1]!, true);
    at = m.index! + m[0].length;
  }
  push(snippet.slice(at), false);
  return parts;
}

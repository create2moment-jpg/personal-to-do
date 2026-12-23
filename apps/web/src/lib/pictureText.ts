/**
 * A picture's width in a note (B-151) is written as `![caption|400](address)`, Obsidian's form: it stays a Markdown
 * picture everywhere; a program that does not know it shows the whole picture and reads "caption|400" as its text.
 */
const WIDTH = /\|([1-9]\d{1,3})$/;

export function splitAlt(alt: string | null | undefined): { alt: string | null; width: number | null } {
  if (alt === null || alt === undefined) return { alt: null, width: null };
  const m = WIDTH.exec(alt);
  return m ? { alt: alt.slice(0, m.index), width: Number(m[1]) } : { alt, width: null };
}

export const joinAlt = (alt: string, width: number | null | undefined) => (width ? `${alt}|${width}` : alt);

/** What a typed caption may hold: nothing that would end the picture's brackets or read as a width. */
export const cleanCaption = (text: string) => text.replace(/[[\]]/g, "").replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim();

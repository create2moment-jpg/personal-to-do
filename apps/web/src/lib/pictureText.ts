/**
 * A picture's width in a note (B-151) is written as `![caption|400](address)`, Obsidian's form: it stays a Markdown
 * picture everywhere; a program that does not know it shows the whole picture and reads "caption|400" as its text.
 * Only 40 to 2000 is a width: the "2024" of `![Q3|2024](…)` from elsewhere is a word of the text.
 */
export const MAX_WIDTH = 2000;
const WIDTH = /\|([1-9]\d{1,3})$/;

export function splitAlt(alt: string | null | undefined): { alt: string | null; width: number | null } {
  if (alt === null || alt === undefined) return { alt: null, width: null };
  const m = WIDTH.exec(alt);
  return m && Number(m[1]) >= 40 && Number(m[1]) <= MAX_WIDTH ? { alt: alt.slice(0, m.index), width: Number(m[1]) } : { alt, width: null };
}

export const joinAlt = (alt: string, width: number | null | undefined) => (width ? `${alt}|${width}` : alt);

/** What a typed caption may hold: nothing that would end the picture's brackets or read as a width. */
export const cleanCaption = (text: string) => text.replace(/[[\]]/g, "").replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim();

/**
 * A dropped or pasted file gives the picture its name as alt text; that is not a caption. A name is taken for one when
 * it is a single word, ends like a file, or is what cameras and screenshot tools write. A caption typed here that looks
 * like that is also written as the title (`![Plan](address "Plan")`), so it shows all the same.
 */
const FILE_LIKE = /^\S+$|\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$|^(screen ?shot|pasted image|whatsapp image|img|image|dsc|pxl|photo|scan)\b.*\d\d/i;
export const captionShown = (alt: string | null | undefined, title: string | null | undefined) => !!alt && (!!title || !FILE_LIKE.test(alt));

/** The attributes of a picture that is given this caption; a title of its own is left alone. */
export function withCaption(caption: string, old: { alt?: string | null; title?: string | null }): { alt: string; title: string | null } {
  const own = old.title && old.title !== old.alt ? old.title : null;
  return { alt: caption, title: own ?? (caption && FILE_LIKE.test(caption) ? caption : null) };
}

/**
 * A caption as Markdown that reads back as the same words: what the editor's writer escapes (`* ` \ [ ]`, `_` outside a
 * word), and an `&amp;` or `<b>` typed as text, which Markdown would read as something else.
 */
export const escapeAlt = (text: string) =>
  text
    .replace(/[`*\\~[\]_]/g, (m, i: number) => (m === "_" && /\w_\w/.test(text.slice(Math.max(0, i - 1), i + 2)) ? m : `\\${m}`))
    .replace(/&(?=#?\w+;)/g, "\\&")
    .replace(/<(?=[A-Za-z!/?][^>]*>)/g, "\\<");

export const escapeTitle = (text: string) => text.replace(/"|\\(?=[!-/:-@[-`{-~]|$)/g, "\\$&").replace(/&(?=#?\w+;)/g, "\\&");

/** A new picture as the editor itself would write it. */
export const pictureMarkdown = (caption: string, url: string) => `![${escapeAlt(caption)}](${url})`;

/** The text of a line for a note (B-127). Pure. */

/** "log: …" or ">Note: …". */
export const isNoteLine = (text: string) => /^\s*(?:log\s*:|>)/i.test(text);

/** The part of the line that names the target: what was chosen for it is forgotten when this changes. */
export const lineTarget = (text: string) => (/^\s*log\s*:/i.test(text) ? "log" : text.split(":")[0]!.trim().toLowerCase());

/** What follows the target, to keep it when another note is picked. */
export const lineWords = (text: string) => {
  const at = text.indexOf(":");
  return at < 0 ? "" : text.slice(at + 1).trim();
};

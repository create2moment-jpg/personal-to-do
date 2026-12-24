import type { EditorState } from "@tiptap/pm/state";
import { TASK_HREF, TASK_LABEL } from "../../lib/taskLinks";

/** Selected text as a person would read it out: no `==`, and [[links|like this]] as their words. */
export function readable(text: string): string {
  return text
    .replace(/!?\[\[([^[\]\n|]+?)(?:\|([^[\]\n]*))?\]\]/g, (_m, target: string, alias?: string) => alias?.trim() || target)
    .replace(/==(?=\S)([^=\n]+?)==/g, "$1")
    .replace(/^\[![A-Za-z]+\][+-]?[ \t]*/gm, "");
}

/** What a task made from the selection is called, and the rest of the text for its description when it is longer than a title. */
export function taskFrom(state: EditorState, noteTitle: string): { title: string; description: string } | null {
  const { from, to } = state.selection;
  const tr = state.tr;
  const chips: [number, number][] = []; // the chips of tied lines are not words of the text
  state.doc.nodesBetween(from, to, (n, pos) => {
    if (n.isText && n.text === TASK_LABEL && n.marks.some((m) => m.type.name === "link" && TASK_HREF.test(String(m.attrs.href)))) chips.push([Math.max(pos, from), Math.min(pos + n.nodeSize, to)]);
  });
  for (const [a, b] of chips.reverse()) tr.delete(a, b);
  const text = readable(tr.doc.textBetween(from, tr.mapping.map(to), "\n", (n) => (n.type.name === "hardBreak" ? "\n" : " "))).trim();
  const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!lines.length) return null;
  const first = lines[0]!;
  const title = first.length > 200 ? `${first.slice(0, 199).trimEnd()}…` : first;
  const whole = lines.length > 1 || title !== first ? `${lines.join("\n")}\n\n` : "";
  return { title, description: `${whole}From the note [[${noteTitle}]]` };
}

/** An address typed into the link field, made complete; null when it is not one (or could run something). */
export function linkAddress(typed: string): string | null {
  const s = typed.trim();
  if (!s || /\s/.test(s)) return null;
  if (/^(https?|ftp):\/\/\S+$/i.test(s) || /^(mailto|tel):\S+$/i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[\w.-]+:\d+(\/|$)/.test(s)) return null; // javascript:, data:, file: …
  if (/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(s)) return `mailto:${s}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/.test(s) || /^localhost(:\d+)?([/?#]\S*)?$/i.test(s)) return `https://${s}`;
  return null;
}

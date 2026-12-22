import type { Transaction } from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";

/**
 * Ordinary typing: only text inside one line that is neither a heading, nor the first line of a quote (a callout's name), nor
 * empty before or after. No block, heading or callout can come, go or change by it, so what is drawn around them only has to
 * be moved along, not worked out again for the whole note at every key.
 */
export function isPlainEdit(tr: Transaction): boolean {
  return tr.steps.every((step, i) => {
    const mark = step instanceof AddMarkStep || step instanceof RemoveMarkStep;
    if (!mark && !(step instanceof ReplaceStep)) return false;
    const { from, to } = step as ReplaceStep;
    const $from = tr.docs[i]!.resolve(from);
    const { parent, depth } = $from;
    if (!parent.isTextblock || to > $from.end() || parent.type.name === "heading") return false;
    if (depth > 1 && $from.node(depth - 1).type.name === "blockquote" && $from.index(depth - 1) === 0) return false;
    if (mark) return true;
    const { slice } = step as ReplaceStep;
    if (slice.openStart || slice.openEnd || slice.content.content.some((n) => !n.isInline)) return false;
    return parent.content.size > 0 && parent.content.size - (to - from) + slice.size > 0;
  });
}

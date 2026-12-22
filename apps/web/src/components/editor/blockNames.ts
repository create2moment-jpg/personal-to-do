import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { kindOf, type Span } from "./blockModel";
import { foldedSpans } from "./folding";

/** The parts of the note that are folded away right now. */
export const hiddenSpans = (editor: Editor): Span[] => foldedSpans(editor.state);

/** What each kind of block is called on the screen. */
const NAMES: Record<string, string> = { paragraph: "Text", heading: "Heading", bulletList: "Bullet list", orderedList: "Numbered list", taskList: "Checklist", listItem: "List item", taskItem: "Checklist item", codeBlock: "Code", blockquote: "Quote", table: "Table", horizontalRule: "Divider", rawMarkdown: "Kept as written", rawHtmlBlock: "HTML" };
export function nameOf(node: PMNode | null | undefined): string {
  if (!node) return "Block";
  const kind = kindOf(node);
  if (kind === "callout") return "Callout";
  if (kind === "toggle") return "Toggle";
  if (node.type.name === "paragraph" && /^!\[\[[^\]]+\]\]$/.test(node.textContent.trim())) return "Embed";
  if (node.type.name === "codeBlock" && node.attrs.language === "$$") return "Maths";
  if (node.type.name === "codeBlock" && node.attrs.language === "mermaid") return "Diagram";
  return NAMES[node.type.name] ?? "Block";
}
/** The start of a block's text. */
export const snippet = (node: PMNode | null | undefined) => (node ? node.textBetween(0, node.content.size, " ", " ").trim() : "").slice(0, 60);


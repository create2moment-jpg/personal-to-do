import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";

/** The text without formatting, for a plain e-mail: lists keep their signs, blocks their spacing. */
export function plainText(doc: PMNode): string {
  const blocks: string[] = [];
  const list = (node: PMNode, depth: number): string[] => {
    const out: string[] = [];
    node.forEach((item, _o, i) => {
      const sign = node.type.name === "orderedList" ? `${i + Number(node.attrs.start ?? 1)}. ` : node.type.name === "taskList" ? (item.attrs.checked ? "[x] " : "[ ] ") : "- ";
      let first = true;
      item.forEach((child) => {
        if (/List$/.test(child.type.name)) out.push(...list(child, depth + 1));
        else {
          out.push(`${"  ".repeat(depth)}${first ? sign : "  "}${words(child)}`);
          first = false;
        }
      });
    });
    return out;
  };
  const words = (node: PMNode) => node.textBetween(0, node.content.size, "\n", (leaf) => (leaf.type.name === "hardBreak" ? "\n" : String(leaf.attrs.label ?? leaf.attrs.target ?? leaf.attrs.alt ?? "")));
  doc.forEach((block) => {
    if (/List$/.test(block.type.name)) blocks.push(list(block, 0).join("\n"));
    else if (block.type.name === "table") {
      const rows: string[] = [];
      block.forEach((row) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(words(cell)));
        rows.push(cells.join(" | "));
      });
      blocks.push(rows.join("\n"));
    } else blocks.push(words(block));
  });
  return blocks.filter(Boolean).join("\n\n") + "\n";
}

const SENDABLE = /^(?:https?|mailto):/i;
/** Markdown for a copy: only web and mail addresses stay, any other link leaves its words. */
export const sendable = (markdown: string): string =>
  markdown
    .replace(/(!?)\[((?:\\.|[^\]\\])*)\]\(\s*<?([^)>\s]*)>?[^)]*\)/g, (all, image: string, words: string, href: string) => (!image && SENDABLE.test(href) ? all : words))
    .replace(/<((?!(?:https?|mailto):)[a-z][a-z0-9+.-]+:[^<>\s]*)>/gi, "$1");

/** HTML for an e-mail: the editor's, without the paragraph each list item is wrapped in (mail programs space it out). */
export function emailHtml(html: string): string {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const p of body.querySelectorAll("li > p:only-child")) p.replaceWith(...p.childNodes);
  for (const a of body.querySelectorAll("a")) if (!SENDABLE.test(a.getAttribute("href") ?? "")) a.replaceWith(...a.childNodes);
  for (const img of body.querySelectorAll("img")) if (!/^https?:/i.test(img.getAttribute("src") ?? "")) img.replaceWith(img.getAttribute("alt") ?? "");
  return body.innerHTML;
}

/**
 * A line put under its own heading: an accepted summary line under "Summary" before the first other part, a line of the
 * note added by hand under "Also noted" at the end. It is put in as text, never read as Markdown.
 */
export function addLine(editor: Editor, heading: "Summary" | "Also noted", text: string): void {
  const item: JSONContent = { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
  let mine = -1;
  let listEnd = -1;
  let before = -1;
  let previous = "";
  editor.state.doc.forEach((node, offset) => {
    const isHeading = node.type.name === "heading" && node.attrs.level === 2;
    if (isHeading && node.textContent === heading) mine = offset;
    else if (isHeading && before < 0) before = offset;
    if (node.type.name === "bulletList" && previous === heading) listEnd = offset + node.nodeSize - 1;
    previous = isHeading ? node.textContent : "";
  });
  if (listEnd >= 0) return void editor.commands.insertContentAt(listEnd, item);
  const list: JSONContent = { type: "bulletList", content: [item] };
  if (mine >= 0) return void editor.commands.insertContentAt(mine + editor.state.doc.nodeAt(mine)!.nodeSize, list);
  const title: JSONContent = { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: heading }] };
  const at = heading === "Summary" && before >= 0 ? before : editor.state.doc.content.size;
  editor.commands.insertContentAt(at, [title, list]);
}

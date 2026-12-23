// @vitest-environment jsdom
/**
 * The writer remembers what it wrote for a block. Over random edits (typing, deleting, formatting, copying and moving blocks into
 * other places) a note is written byte for byte as without that memory.
 */
import { expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { guardMarkdown } from "./noteGuard";
import { noteExtensions, writeNote } from "./noteMarkdown";

const NOTE = `**Bold (x)** start

- one *i(t)*
- two

  second paragraph

  - deep **a&b**

1. first
2. second

> quote ***x***&b
>
> - in it
>
> 1. num

- [ ] task
- [x] done **(c)**d

| a | b |
| --- | :-: |
| **x(y)**z | 1 \\| 2 |

\`\`\`js
code
\`\`\`

---

<div>raw</div>

## Head *line*

a<u>**&b**</u>c  
next ![[Emb]] [[Link]] $x_1$

> [!tip] Callout
> text`;

it("a note is written the same with and without the memory of its blocks", () => {
  let seed = Number(process.env.SEED ?? 5);
  const next = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let q = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    q = (q + Math.imul(q ^ (q >>> 7), 61 | q)) ^ q;
    return ((q ^ (q >>> 14)) >>> 0) % n;
  };
  const ed = new Editor({ extensions: noteExtensions(), content: guardMarkdown(NOTE) });
  const { serializer } = (ed.storage as unknown as { markdown: { serializer: Parameters<typeof writeNote>[0] } }).markdown;
  const same = (doc: PMNode) => expect(serializer.serialize(doc)).toBe(writeNote(serializer, ed.schema.nodeFromJSON(doc.toJSON()), null)); // a full copy: nothing known about its nodes
  // every block beside every other one: what stands next to it can change how it is written
  const { topNodeType } = ed.schema;
  const all = [...ed.state.doc.children, ed.schema.nodes.paragraph!.create()];
  for (const a of all) for (const b of all) for (const blocks of [[a, b], [a, a, b], [b]]) same(topNodeType.create(null, blocks));
  let edits = 0;
  for (let i = 0; i < Number(process.env.R ?? 1500); i++) {
    if (i % 60 === 0) ed.commands.setContent(guardMarkdown(NOTE));
    const { state } = ed;
    const { tr, schema } = state;
    const texts: { pos: number; node: PMNode }[] = [];
    const blocks: { pos: number; node: PMNode }[] = [];
    state.doc.descendants((node, pos) => void (node.isTextblock ? (texts.push({ pos, node }), blocks.push({ pos, node })) : node.isBlock && blocks.push({ pos, node })));
    if (!texts.length || !blocks.length) continue;
    const text = texts[next(texts.length)]!;
    const block = blocks[next(blocks.length)]!;
    const from = text.pos + 1 + next(text.node.content.size + 1);
    const to = Math.min(text.pos + 1 + text.node.content.size, from + 1 + next(4));
    try {
      switch (next(8)) {
        case 0:
        case 1:
          tr.insertText(["x", " ", "&", "_", "(", "!", "[[N]]", "\u00a0"][next(8)]!, from);
          break;
        case 2:
          tr.delete(from, to);
          break;
        case 3:
          tr.addMark(from, to, schema.marks[["bold", "italic", "strike"][next(3)]!]!.create());
          break;
        case 4:
          tr.split(from);
          break;
        case 5:
          tr.delete(block.pos, block.pos + block.node.nodeSize);
          break;
        default: {
          const at = blocks[next(blocks.length)]!.pos; // the same node in another place: other neighbours, another depth
          const $at = state.doc.resolve(at);
          if (!$at.parent.canReplaceWith($at.index(), $at.index(), block.node.type)) continue;
          tr.insert(at, block.node);
        }
      }
      tr.doc.check();
    } catch {
      continue; // not possible there
    }
    if (tr.doc.content.size > 4000) continue;
    ed.view.dispatch(tr);
    edits++;
    same(ed.state.doc);
  }
  ed.destroy();
  expect(edits).toBeGreaterThan(700);
}, 120_000);

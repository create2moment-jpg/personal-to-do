import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Mermaid } from "mermaid";
import "../styles/note-math.css";

// ---------------------------------------------------------------- Mermaid, loaded on first use (own chunk)

let mermaidLoading: Promise<Mermaid> | null = null;
const loadMermaid = () => (mermaidLoading ??= import("mermaid").then((m) => m.default));

type Result = { svg: string } | { error: string };
const done = new Map<string, Result>();
let seq = 0;

const currentTheme = () => (document.documentElement.dataset.theme === "dark" ? "dark" : "default");

/** Render one diagram; never throws. Results are cached by theme and source, so unchanged diagrams are not re-rendered. */
async function renderDiagram(code: string, theme: string): Promise<Result> {
  const key = `${theme}\n${code}`;
  const hit = done.get(key);
  if (hit) return hit;
  const id = `note-diagram-${++seq}`;
  let result: Result;
  try {
    const mermaid = await loadMermaid();
    // htmlLabels off: node labels are drawn as SVG text, so HTML in a label (an <img onerror=…>, a link) is never inserted as live HTML
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false, theme: theme as "default" | "dark", flowchart: { htmlLabels: false } });
    await mermaid.parse(code);
    result = { svg: (await mermaid.render(id, code)).svg };
  } catch (e) {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove(); // mermaid parks failed renders here
    const message = e instanceof Error ? e.message : String(e);
    result = { error: message.split("\n").filter((l) => l.trim()).slice(0, 2).join(" — ").trim() || "Could not draw this diagram" };
  }
  if (done.size > 60) done.delete(done.keys().next().value!);
  done.set(key, result);
  return result;
}

function show(el: HTMLElement, r: Result) {
  el.classList.remove("pending");
  if ("svg" in r) el.innerHTML = r.svg;
  else {
    const msg = document.createElement("div");
    msg.className = "diagram-error";
    msg.textContent = r.error;
    el.replaceChildren(msg);
  }
}

const timers = new WeakMap<HTMLElement, number>();
const diagramKey = new PluginKey<DecorationSet>("diagrams");

function mermaidBlocks(doc: PMNode): { end: number; code: string }[] {
  const out: { end: number; code: string }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock" && node.attrs.language === "mermaid" && node.textContent.trim()) out.push({ end: pos + node.nodeSize, code: node.textContent });
    return !node.isTextblock;
  });
  return out;
}

/** A ```mermaid code block shows its diagram right below the source (re-drawn ~400 ms after the code stops changing). */
export const Diagrams = Extension.create({
  name: "diagrams",
  addProseMirrorPlugins() {
    const lastShown = new Map<number, string>(); // per block number: the svg on screen, kept while the next one renders
    const build = (doc: PMNode) => {
      const theme = currentTheme();
      const decos = mermaidBlocks(doc).map(({ end, code }, n) =>
        Decoration.widget(
          end,
          () => {
            const fig = document.createElement("figure");
            fig.className = "note-diagram";
            fig.setAttribute("aria-label", "Diagram");
            fig.contentEditable = "false";
            const cached = done.get(`${theme}\n${code}`);
            if (cached) show(fig, cached);
            else {
              const prev = lastShown.get(n);
              if (prev) {
                fig.innerHTML = prev;
                fig.classList.add("pending");
              }
              timers.set(
                fig,
                window.setTimeout(
                  () =>
                    void renderDiagram(code, theme).then((r) => {
                      if ("svg" in r) lastShown.set(n, r.svg);
                      else lastShown.delete(n);
                      show(fig, r);
                    }),
                  prev ? 400 : 150,
                ),
              );
            }
            return fig;
          },
          { key: `mermaid|${n}|${theme}|${code}`, side: 1, destroy: (node) => window.clearTimeout(timers.get(node as HTMLElement)) },
        ),
      );
      return DecorationSet.create(doc, decos);
    };
    return [
      new Plugin<DecorationSet>({
        key: diagramKey,
        state: {
          init: (_, state) => build(state.doc),
          apply: (tr, old) => (tr.docChanged ? build(tr.doc) : old),
        },
        props: { decorations: (state) => diagramKey.getState(state) },
      }),
    ];
  },
});

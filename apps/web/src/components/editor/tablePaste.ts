/**
 * Tables from the clipboard (Excel, LibreOffice, a web page) and to it (B-152). A Markdown table cannot hold merged
 * cells or blocks inside a cell: they are turned into the nearest plain form here, and the person is told.
 */
export interface Cleaned {
  html: string;
  /** What had to be made plain. */
  lost: Set<"merged" | "blocks" | "nested">;
  /** The HTML is one table and nothing else: its cells, as inline HTML. */
  only: string[][] | null;
  /** The alignment of its columns. */
  aligns: (string | null)[];
}

type Lost = Cleaned["lost"];
const BLOCK = /^(P|DIV|SECTION|ARTICLE|ASIDE|HEADER|FOOTER|NAV|FIGURE|FIGCAPTION|DL|DT|DD|FORM|CENTER)$/;
const SKIP = /^(STYLE|SCRIPT|TEMPLATE|TITLE|META|LINK|NOSCRIPT)$/;
const HAS_BLOCK = "br,p,div,ul,ol,li,table,pre,blockquote,h1,h2,h3,h4,h5,h6,hr";

/** The content of a cell as lines of inline nodes. */
function lines(cell: Element, lost: Lost): Node[][] {
  const doc = cell.ownerDocument;
  const out: Node[][] = [[]];
  const last = () => out[out.length - 1]!;
  const blank = (line: Node[]) => line.every((n) => n.nodeType === 3 && !n.textContent!.trim());
  const fresh = () => {
    if (!blank(last())) out.push([]);
  };
  const put = (n: Node) => last().push(n);
  const walk = (node: Node) => {
    if (node.nodeType === 3) return void put(doc.createTextNode(node.textContent ?? ""));
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName;
    if (SKIP.test(tag)) return;
    if (tag === "BR") return void out.push([]);
    if (tag === "UL" || tag === "OL") {
      lost.add("blocks");
      let n = Number(el.getAttribute("start") ?? 1);
      for (const li of el.childNodes) {
        if (li.nodeType !== 1) {
          if (li.textContent!.trim()) walk(li);
          continue;
        }
        const item = li as Element;
        fresh();
        const box = item.getAttribute("data-checked") ?? item.querySelector(':scope > input[type="checkbox"], :scope > label > input[type="checkbox"]')?.hasAttribute("checked")?.toString();
        put(doc.createTextNode(box !== undefined && box !== null ? `- [${box === "true" ? "x" : " "}] ` : tag === "OL" ? `${n++}. ` : "- "));
        // the first paragraph of an item stays on the line of its mark; a label's words are words like any other
        let first = true;
        const inItem = (child: ChildNode) => {
          if (child.nodeName === "INPUT") return;
          if (first && child.nodeName === "DIV") return void child.childNodes.forEach(inItem);
          if (first && (child.nodeName === "P" || child.nodeName === "LABEL")) {
            child.childNodes.forEach(child.nodeName === "P" ? walk : inItem);
            if (child.textContent!.trim()) first = false;
            return;
          }
          walk(child);
          if (child.textContent!.trim()) first = false;
        };
        item.childNodes.forEach(inItem);
      }
      return void fresh();
    }
    if (tag === "TABLE") {
      lost.add("nested");
      for (const row of (el as HTMLTableElement).rows) {
        fresh();
        [...row.cells].forEach((c, i) => {
          if (i) put(doc.createTextNode(" | "));
          put(doc.createTextNode((c.textContent ?? "").replace(/\s+/g, " ").trim()));
        });
      }
      return void fresh();
    }
    if (tag === "PRE") {
      lost.add("blocks");
      fresh();
      (el.textContent ?? "")
        .replace(/\n$/, "")
        .split("\n")
        .forEach((text, i) => {
          if (i) out.push([]);
          const code = doc.createElement("code");
          code.textContent = text;
          if (text) put(code);
        });
      return void fresh();
    }
    if (tag === "HR") {
      lost.add("blocks");
      fresh();
      put(doc.createTextNode("---"));
      return void fresh();
    }
    if (/^(H[1-6]|BLOCKQUOTE|LI)$/.test(tag) || BLOCK.test(tag)) {
      if (/^(H[1-6]|BLOCKQUOTE)$/.test(tag)) lost.add("blocks");
      fresh();
      el.childNodes.forEach(walk);
      return void fresh();
    }
    if (!el.querySelector(HAS_BLOCK)) return void put(el.cloneNode(true));
    // a link or a bold run around several lines: each line gets its own
    const from = out.length - 1;
    const already = last().length;
    el.childNodes.forEach(walk);
    for (let i = from; i < out.length; i++) {
      const part = out[i]!.splice(i === from ? already : 0);
      if (!part.length) continue;
      const wrap = el.cloneNode(false) as Element;
      wrap.append(...part);
      out[i]!.push(wrap);
    }
  };
  cell.childNodes.forEach(walk);
  while (out.length && blank(out[0]!)) out.shift();
  while (out.length && blank(out[out.length - 1]!)) out.pop();
  return out;
}

interface Source {
  lines: Node[][];
  align: string | null;
}

const alignOfCell = (c: HTMLElement) => {
  const a = (c.style.textAlign || c.getAttribute("align") || "").toLowerCase();
  return a === "center" || a === "right" ? a : null;
};

/** The table's cells in a full rectangle; a merged cell keeps its content at its first place. */
function grid(table: HTMLTableElement, lost: Lost): Source[][] {
  const rows = [...table.rows];
  const out: (Source | undefined)[][] = rows.map(() => []);
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row.cells) {
      while (out[r]![c]) c++;
      const across = Math.min(200, Math.max(1, cell.colSpan || 1));
      const down = Math.min(rows.length - r, Math.max(1, cell.rowSpan || rows.length));
      if (across > 1 || down > 1) lost.add("merged");
      for (let y = 0; y < down; y++) for (let x = 0; x < across; x++) out[r + y]![c + x] = { lines: [], align: alignOfCell(cell) };
      out[r]![c] = { lines: lines(cell, lost), align: alignOfCell(cell) };
      c += across;
    }
  });
  const cols = Math.max(0, ...out.map((r) => r.length));
  return out.map((r) => Array.from({ length: cols }, (_, c) => r[c] ?? { lines: [], align: null }));
}

function paragraph(doc: Document, source: Source): HTMLParagraphElement {
  const p = doc.createElement("p");
  source.lines.forEach((line, i) => {
    if (i) p.append(doc.createElement("br"));
    p.append(...line);
  });
  return p;
}

const SUP: Record<string, string> = { ...Object.fromEntries([..."0123456789+-()"].map((c, i) => [c, "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾"[i]!])), n: "ⁿ" };
const SUB: Record<string, string> = Object.fromEntries([..."0123456789+-()"].map((c, i) => [c, "₀₁₂₃₄₅₆₇₈₉₊₋₍₎"[i]!]));

/** A note has no raised or lowered text: x² and H₂O keep their look as signs of their own where there is one. */
function raise(table: Element) {
  for (const el of table.querySelectorAll("sup, sub")) {
    const to = el.nodeName === "SUP" ? SUP : SUB;
    const text = el.textContent ?? "";
    if (!el.querySelector("a") && text && [...text].every((c) => to[c])) el.replaceWith([...text].map((c) => to[c]).join(""));
  }
}

/** Make every table of some HTML one that a note can hold: a rectangle, a header row, one piece of text in each cell. */
export function cleanTables(html: string): Cleaned {
  const doc = new DOMParser().parseFromString(html, "text/html"); // inert: nothing in it runs or loads
  const lost: Lost = new Set();
  const tables = [...doc.body.querySelectorAll("table")].filter((t) => !t.parentElement?.closest("table"));
  let only: string[][] | null = null;
  let onlyAligns: (string | null)[] = [];
  const alone = () => {
    if (tables.length !== 1) return false;
    const rest = doc.body.cloneNode(true) as HTMLElement;
    rest.querySelectorAll("table, style, script, meta, title, link").forEach((n) => n.remove());
    return !rest.textContent!.trim() && !rest.querySelector("img");
  };
  const isAlone = alone();
  for (const table of tables) {
    raise(table);
    const cells = grid(table as HTMLTableElement, lost);
    const caption = table.querySelector(":scope > caption");
    const width = cells[0]?.length ?? 0;
    // the column's alignment: the header's, or the one all its filled cells have (Excel marks numbers so)
    const aligns = Array.from({ length: width }, (_, c) => {
      const filled = cells.slice(1).filter((r) => r[c]!.lines.length);
      return cells[0]![c]!.align ?? (filled.length && filled.every((r) => r[c]!.align === filled[0]![c]!.align) ? filled[0]![c]!.align : null);
    });
    let next: HTMLElement;
    if (cells.length <= 1 && width <= 1) {
      next = doc.createElement("div");
      if (cells[0]?.[0]) next.append(paragraph(doc, cells[0][0]));
      if (isAlone && cells[0]?.[0]) only = [[next.firstElementChild!.innerHTML]];
    } else {
      next = doc.createElement("table");
      const slice = table.getAttribute("data-pm-slice");
      if (slice) next.setAttribute("data-pm-slice", slice);
      const body = next.appendChild(doc.createElement("tbody"));
      const inline: string[][] = [];
      cells.forEach((row, r) => {
        const tr = body.appendChild(doc.createElement("tr"));
        inline.push([]);
        row.forEach((source, c) => {
          const cell = tr.appendChild(doc.createElement(r ? "td" : "th"));
          if (aligns[c]) cell.style.textAlign = aligns[c]!;
          const p = cell.appendChild(paragraph(doc, source));
          inline[r]!.push(p.innerHTML);
        });
      });
      if (isAlone) [only, onlyAligns] = [inline, aligns];
    }
    if (caption?.textContent?.trim()) {
      const p = doc.createElement("p");
      p.textContent = caption.textContent.trim();
      table.before(p);
      only = null;
    }
    table.replaceWith(next);
  }
  return { html: doc.body.innerHTML, lost, only, aligns: onlyAligns };
}

export function lostMessage(lost: Lost): string {
  const what = [
    lost.has("merged") && "merged cells were split (the text is in the first one)",
    lost.has("blocks") && "lists, headings and code in cells became plain lines",
    lost.has("nested") && "a table inside a cell became lines of text",
  ].filter(Boolean);
  return what.length ? `${what.join("; ")}.` : "";
}

/** Tab-separated text as spreadsheets write it (a field with a tab or a line break is in quotes). */
export function parseTsv(text: string): string[][] {
  const s = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const rows: string[][] = [[]];
  let i = 0;
  while (i <= s.length) {
    let field = "";
    const quoted = s[i] === '"' ? /^"((?:[^"]|"")*)"(?=\t|\n|$)/.exec(s.slice(i)) : null;
    if (quoted) {
      field = quoted[1]!.replace(/""/g, '"');
      i += quoted[0].length;
    } else {
      while (i < s.length && s[i] !== "\t" && s[i] !== "\n") field += s[i++];
    }
    rows[rows.length - 1]!.push(field);
    if (s[i] === "\n") rows.push([]);
    else if (s[i] !== "\t") break;
    i++;
  }
  return rows.map((r) => (r.length === 1 && !r[0] ? [] : r)); // a blank line leaves its row as it is
}

export const toTsv = (rows: string[][]) => rows.map((r) => r.map((f) => (/[\t\n]|^"/.test(f) ? `"${f.replace(/"/g, '""')}"` : f)).join("\t")).join("\n");

/** A week or a review on paper (B-138): a plain page of its own, sent to the browser's print
 *  dialog, where "Save as PDF" makes the file. */

export interface PrintSection {
  heading: string;
  /** Plain text, shown as typed. */
  text?: string;
  list?: string[];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function printPageHtml(title: string, sub: string, sections: PrintSection[]): string {
  const body = sections
    .map((s) => {
      const list = s.list?.length ? `<ul>${s.list.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "";
      const text = s.text?.trim() ? `<p>${esc(s.text.trim())}</p>` : "";
      return list || text ? `<section><h2>${esc(s.heading)}</h2>${list}${text}</section>` : "";
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: A4; margin: 18mm; }
body { margin: 0; font: 11pt/1.45 Inter, system-ui, sans-serif; color: #000; background: #fff; }
h1 { font-size: 18pt; margin: 0 0 1mm; }
.sub { color: #555; margin: 0 0 6mm; }
h2 { font-size: 12.5pt; margin: 6mm 0 2mm; border-bottom: 0.3mm solid #999; break-after: avoid; }
p { margin: 0 0 2mm; white-space: pre-wrap; overflow-wrap: anywhere; orphans: 3; widows: 3; }
ul { margin: 0; padding-left: 5mm; }
li { overflow-wrap: anywhere; break-inside: avoid; }
</style></head><body><h1>${esc(title)}</h1>${sub ? `<p class="sub">${esc(sub)}</p>` : ""}${body}</body></html>`;
}

/** A note's few kinds of lines (headings, lists, checklist boxes, paragraphs) as plain words and as a page: the
 *  page of a review or dialogue (B-180). Indented lines stay under the line above them. */
export function noteAsText(body: string): string {
  return body
    .split("\n")
    .map((line) =>
      line
        .replace(/\r$/, "")
        .replace(/^(\s*)#{1,6}\s+/, "$1")
        .replace(/^(\s*)[-*+] \[ \](?=\s|$)/, "$1- ☐")
        .replace(/^(\s*)[-*+] \[[xX]\](?=\s|$)/, "$1- ☒")
        .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, "$1")
        .replace(/\\([^\w\s])/g, "$1")
        .replace(/&lt;/g, "<"),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function notePageHtml(title: string, body: string): string {
  let out = "";
  let depth = 0;
  const to = (n: number) => {
    for (; depth < n; depth++) out += "<ul>";
    for (; depth > n; depth--) out += "</ul>";
  };
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    const text = esc(noteAsText(line).replace(/^- /, ""));
    const item = /^(\s*)[-*+](?:\s|$)/.exec(line);
    if (item) {
      to(1 + Math.min(3, Math.floor(item[1]!.length / 2)));
      out += `<li>${text}</li>`;
      continue;
    }
    to(0);
    out += /^#{1,6}\s/.test(line) ? `<h2>${text}</h2>` : `<p>${text}</p>`;
  }
  to(0);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: A4; margin: 14mm 16mm; }
body { margin: 0; font: 10.5pt/1.4 Inter, system-ui, sans-serif; color: #000; background: #fff; }
h1 { font-size: 16pt; margin: 0 0 2mm; }
h2 { font-size: 11.5pt; margin: 4mm 0 1.5mm; border-bottom: 0.3mm solid #999; break-after: avoid; }
p { margin: 0 0 1.5mm; overflow-wrap: anywhere; }
ul { margin: 0; padding-left: 5mm; }
li { overflow-wrap: anywhere; break-inside: avoid; }
</style></head><body><h1>${esc(title)}</h1>${out}</body></html>`;
}

export function printPage(title: string, sub: string, sections: PrintSection[]): void {
  printHtml(printPageHtml(title, sub, sections));
}

export function printHtml(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.className = "print-frame";
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 60_000);
}

/** A note is printed from the page itself (note-editor.css): on white paper it needs the light
 *  colours, also after Ctrl+P in a dark theme. */
export function printNotesInLight(): () => void {
  const root = document.documentElement;
  let was: { theme?: string; themed?: string } | null = null;
  const before = () => {
    if (was || !document.querySelector(".doc.with-handles")) return;
    was = { theme: root.dataset.theme, themed: root.dataset.themed };
    root.dataset.theme = "light";
    delete root.dataset.themed;
  };
  const after = () => {
    if (!was) return;
    if (was.theme !== undefined) root.dataset.theme = was.theme;
    if (was.themed !== undefined) root.dataset.themed = was.themed;
    was = null;
  };
  window.addEventListener("beforeprint", before);
  window.addEventListener("afterprint", after);
  return () => {
    after();
    window.removeEventListener("beforeprint", before);
    window.removeEventListener("afterprint", after);
  };
}

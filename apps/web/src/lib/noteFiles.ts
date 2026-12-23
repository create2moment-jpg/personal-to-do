/**
 * Files kept with a note (B-154): `[name](/api/notes/files/<hash>.<ending> "240 KB")` in its text. The name is the
 * person's, in the note only; the server holds the content under its hash and hands it out to be saved, never to be
 * shown. Nothing is opened or saved by itself: a click on the file asks which.
 */
import { toast } from "sonner";
import { apiError } from "./api";
import { apiFetch } from "./bind";
import { errorText } from "./errors";
import { requestUnlock } from "./lock";
import { onLockSignal } from "./lockSignal";
import "../styles/note-files.css";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const ADDRESS = /^\/api\/notes\/files\/([0-9a-f]{64})\.([a-z0-9]{1,10})$/;
export const isFileAddress = (href: string | null | undefined) => !!href && ADDRESS.test(href);

export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

/** Signs that turn the reading direction: `…\u202Efdp.exe` reads as a PDF. */
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** A file's name as it is shown and saved: one line, without control and direction signs. */
export const fileLabel = (name: string) => name.replace(DIRECTION, "").replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, " ").trim() || "file";
export const fileMarkdown = (name: string, url: string, size: number) => `[${fileLabel(name).replace(/([\\[\]*_`<>~&])/g, "\\$1")}](${url} "${sizeText(size)}")`;

/** Said before anything is sent. */
export function checkFile(file: File): void {
  if (!file.size) throw new Error("that file is empty (a folder cannot be added: zip it first).");
  if (file.size > MAX_FILE_BYTES) throw new Error("files up to 50 MB can be kept with a note.");
}

/** What a browser can show without running anything. Everything else is only saved. */
const SHOWN: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain;charset=utf-8",
  md: "text/plain;charset=utf-8",
  csv: "text/plain;charset=utf-8",
  log: "text/plain;charset=utf-8",
};

/** The name a saved copy gets: the one in the note, with the file's ending if the words lost it. */
export function saveName(label: string, ext: string): string {
  const name = fileLabel(label).replace(/[\\/:*?"<>|]+/g, "_").replace(/^\.+/, "") || "file";
  return ext === "bin" || name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`;
}

export interface KeptFile {
  href: string;
  label: string;
  size: string;
}
// a link's words may hold brackets two deep (a name with "[[x]]" in it)
const PLAIN = /(?:\\.|[^[\]\\])/.source;
const WORDS = `(?:${PLAIN}|\\[(?:${PLAIN}|\\[${PLAIN}*\\])*\\])*`;
const LINK = new RegExp(String.raw`(!?)\[(${WORDS})\]\((\/api\/notes\/files\/[0-9a-f]{64}\.[a-z0-9]{1,10})(?:\s+"((?:\\.|[^"\\])*)")?\)`, "g");

/** The files a note's Markdown text links to, in their order: for where the text is shown as it is written. */
export const filesIn = (text: string): KeptFile[] =>
  [...text.matchAll(LINK)].filter((m) => !m[1]).map((m) => ({ href: m[3]!, label: fileLabel(m[2]!.replace(/\\([\\`*_{}[\]()#+\-.!|<>~&])/g, "$1")), size: m[4] ?? "" }));

/** Copies handed to the browser; let go after a while, and when the lock closes. */
const handed = new Set<string>();
const letGo = (url: string) => {
  if (handed.delete(url)) URL.revokeObjectURL(url);
};

async function fetchFile(href: string): Promise<ArrayBuffer | null> {
  for (let asked = false; ; asked = true) {
    const res = await apiFetch(href);
    if (res.ok) return res.arrayBuffer();
    if (res.status === 423 && !asked && (await requestUnlock((await apiError(res)).message))) continue;
    if (res.status === 423) return null;
    throw res.status === 404 ? new Error("It is not in your data folder. A backup may still have it.") : await apiError(res);
  }
}

async function hand(doc: Document, href: string, label: string, how: "open" | "save", failed: (why: string) => void) {
  const ext = ADDRESS.exec(href)?.[2];
  if (!ext) return;
  try {
    const data = await fetchFile(href);
    if (!data) return;
    // the type is ours, from the ending: a file can never make itself a page
    const url = URL.createObjectURL(new Blob([data], { type: how === "open" ? SHOWN[ext] : "application/octet-stream" }));
    handed.add(url);
    const a = doc.createElement("a"); // in the window that was clicked
    a.href = url;
    if (how === "open") {
      a.target = "_blank";
      a.rel = "noreferrer";
    } else a.download = saveName(label, ext);
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => letGo(url), 5 * 60_000);
  } catch (e) {
    failed(errorText(e));
  }
}

let shut: (() => void) | null = null;
export const closeFileMenu = () => shut?.();

/** The little menu of a file: Open (where a browser can) and Save a copy. */
export function fileMenu(link: HTMLAnchorElement, byKey = false) {
  closeFileMenu();
  const href = link.getAttribute("href") ?? "";
  const ext = ADDRESS.exec(href)?.[2];
  if (!ext) return;
  const label = fileLabel(link.textContent ?? "");
  const size = link.getAttribute("title");
  const doc = link.ownerDocument;
  const win = doc.defaultView ?? window;
  const menu = doc.createElement("div");
  menu.className = "menu-pop note-file-pop";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", `File ${label}`);
  const about = doc.createElement("span");
  about.textContent = [ext === "bin" ? "file" : ext.toUpperCase(), size].filter(Boolean).join(" · ");
  menu.append(about);
  const before = byKey ? (doc.activeElement as HTMLElement | null) : null;
  const button = (words: string, how: "open" | "save") => {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = "btn sm";
    b.textContent = words;
    b.onclick = () => {
      close();
      void hand(doc, href, label, how, (why) => {
        const title = how === "open" ? "Not opened" : "Not saved";
        // the app's messages are in its own window: in the small one it is said at the file
        if (doc === document) return void toast.error(title, { description: why });
        fileMenu(link);
        const said = doc.querySelector(".note-file-pop > span");
        if (said) said.textContent = `${title}: ${why}`;
      });
    };
    menu.append(b);
  };
  if (SHOWN[ext]) button("Open", "open");
  button("Save a copy", "save");
  doc.body.appendChild(menu);
  const at = link.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(at.left, win.innerWidth - box.width - 8))}px`;
  menu.style.top = `${at.bottom + box.height + 12 > win.innerHeight ? at.top - box.height - 4 : at.bottom + 4}px`;
  const onKey = (e: KeyboardEvent) => {
    const inside = menu.contains(e.target as Node);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      before?.focus();
    } else if (!inside && !["Shift", "Control", "Meta", "Alt"].includes(e.key)) close(); // writing goes on
  };
  const onDown = (e: Event) => void (menu.contains(e.target as Node) || close());
  function close() {
    menu.remove();
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("mousedown", onDown, true);
    win.removeEventListener("scroll", close, true);
    win.removeEventListener("hashchange", close);
    shut = null;
  }
  win.addEventListener("keydown", onKey, true);
  win.addEventListener("mousedown", onDown, true);
  win.addEventListener("scroll", close, true);
  win.addEventListener("hashchange", close);
  shut = close;
  if (byKey) menu.querySelector("button")?.focus();
}

// nothing of a locked note stays behind: the menu names a file, and the copies handed out can be read
onLockSignal((signal) => {
  if (signal.type !== "lock-closed") return;
  closeFileMenu();
  handed.forEach(letGo);
});

/**
 * Wherever a note is shown in `doc` (the editor, an embed, an old version, the small window): a kept file's address
 * alone would be refused without our header, so a click asks instead. Returns how to stop listening.
 */
export function listenForFiles(doc: Document): () => void {
  const onClick = (e: MouseEvent) => {
    const link = (e.target as Element | null)?.closest?.("a[href^='/api/notes/files/']") as HTMLAnchorElement | null;
    // not the links the app clicks itself to save something (they hang off the body)
    if (!link || link.parentElement === doc.body || !isFileAddress(link.getAttribute("href"))) return;
    if (e.altKey) return void e.preventDefault(); // Alt+click: put the cursor in its name
    if (e.type === "auxclick" && e.button !== 1) return;
    e.preventDefault();
    fileMenu(link, e.detail === 0);
  };
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("auxclick", onClick, true);
  return () => {
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("auxclick", onClick, true);
    closeFileMenu();
  };
}

if (typeof document !== "undefined") listenForFiles(document);

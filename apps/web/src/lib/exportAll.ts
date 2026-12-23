/** Export everything as one zip (B-138). The server packs the notes, tables and files in memory;
 *  the boards can only be drawn here, one after another, and are added to that zip. Nothing is
 *  written anywhere until the finished zip is saved by the browser. */
import { imageData, svgToPng } from "../components/boardExtras";
import { apiFetch } from "./bind";
import { type BoardItem, type CardRef, slides, toSvg } from "./board";
import { needIcons } from "./boardIcons";
import { type PagePicture, picturesPdf } from "./pdfPictures";
import { appendToZip, type ZipFileToAdd } from "./zipAppend";

interface ListedBoard {
  id: string;
  title: string;
  name: string;
  locked: boolean;
}

interface Drawn {
  id: string;
  name: string;
  files: ("pdf" | "png" | "svg" | "txt")[];
  problem: string;
}

export interface Progress {
  done: number;
  total: number;
  /** What is being worked on. */
  what: string;
}

export interface ExportChoice {
  includeLocked: boolean;
  onProgress: (p: Progress) => void;
  signal: AbortSignal;
}

/** Excel splits a CSV at the list separator of the computer: a semicolon where the decimals have a comma. */
export const listSeparator = (): "," | ";" => ((1.5).toLocaleString().includes(",") ? ";" : ",");

async function answer(res: Response): Promise<Response> {
  if (res.ok) return res;
  if (res.status === 423) throw new Error("the lock closed. Unlock and start again");
  const said = await res.json().catch(() => null);
  throw new Error(typeof said?.detail === "string" ? said.detail : `the server answered ${res.status}`);
}

/** Comments and the notes of slides: they are not in the pictures. */
function boardWords(items: BoardItem[]): string {
  const out: string[] = [];
  for (const i of items) {
    const note = i.style.notes;
    if (i.kind === "frame" && typeof note === "string" && note.trim()) out.push(`Slide ${i.text || "without a title"}:\n${note.trim()}`);
    if (i.kind === "comment" && i.text.trim()) out.push(`Comment:\n${i.text.trim()}`);
  }
  return out.join("\n\n");
}

async function drawBoard(board: ListedBoard, signal: AbortSignal): Promise<{ drawn: Drawn; files: ZipFileToAdd[] }> {
  const drawn: Drawn = { id: board.id, name: board.name, files: [], problem: "" };
  const files: ZipFileToAdd[] = [];
  const add = (ending: Drawn["files"][number], data: Blob) => {
    files.push({ name: `boards/${board.name}.${ending}`, data });
    drawn.files.push(ending);
  };
  const view = (await (await answer(await apiFetch(`/api/boards/${board.id}`, { signal }))).json()) as { items: BoardItem[]; refs: Record<string, CardRef> };
  const { items, refs } = view;
  const words = boardWords(items);
  if (words) add("txt", new Blob([words]));
  const shown = items.filter((i) => i.kind !== "comment");
  if (!shown.length) {
    drawn.problem = "the board is empty";
    return { drawn, files };
  }
  try {
    await needIcons(shown);
    const images = await imageData(shown);
    const lost = shown.filter((i) => i.kind === "image" && i.text && !images[i.text]).length;
    if (lost) drawn.problem = `${lost} picture${lost === 1 ? "" : "s"} on it could not be read`;
    const svg = toSvg(shown, refs, board.title, { images });
    add("svg", new Blob([svg], { type: "image/svg+xml" }));
    add("png", await svgToPng(svg));
    const frames = slides(shown).filter((s) => !s.skip);
    const pages: PagePicture[] = [];
    for (const s of frames) {
      signal.throwIfAborted();
      const jpeg = await svgToPng(toSvg(shown, refs, s.title || board.title, { box: s, images }), 2, "#ffffff", "image/jpeg");
      const size = await createImageBitmap(jpeg);
      pages.push({ jpeg: new Uint8Array(await jpeg.arrayBuffer()), width: size.width, height: size.height });
      size.close();
    }
    if (pages.length) add("pdf", picturesPdf(pages));
  } catch (e) {
    signal.throwIfAborted();
    drawn.problem = `no complete picture: ${(e as Error).message || "the browser could not draw it"}`;
  }
  return { drawn, files };
}

/** The finished zip, and the boards that are not fully in it. */
export async function makeExport({ includeLocked, onProgress, signal }: ExportChoice): Promise<{ zip: Blob; problems: string[] }> {
  onProgress({ done: 0, total: 0, what: "Looking at the boards" });
  const listed = (await (await answer(await apiFetch(`/api/export-all/boards?include_locked=${includeLocked}`, { signal }))).json()) as ListedBoard[];
  const wanted = listed.filter((b) => includeLocked || !b.locked);
  const total = wanted.length + 1;
  const boards: Drawn[] = [];
  const files: ZipFileToAdd[] = [];
  const problems: string[] = [];
  for (const [n, board] of wanted.entries()) {
    signal.throwIfAborted();
    onProgress({ done: n, total, what: `Drawing board ${n + 1} of ${wanted.length}: ${board.title}` });
    // drawing many boards is using what is open: the lock does not close under it for being idle
    if (includeLocked) await apiFetch("/api/lock/use", { method: "POST", signal });
    const made = await drawBoard(board, signal);
    boards.push(made.drawn);
    files.push(...made.files);
    if (made.drawn.problem && made.drawn.problem !== "the board is empty") problems.push(`${board.title}: ${made.drawn.problem}`);
  }
  onProgress({ done: wanted.length, total, what: "Packing notes, tables and files" });
  const res = await answer(
    await apiFetch("/api/export-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ include_locked: includeLocked, readable_by_anyone: includeLocked, separator: listSeparator(), boards }),
      signal,
    }),
  );
  const zip = await appendToZip(await res.blob(), files);
  signal.throwIfAborted();
  return { zip, problems };
}


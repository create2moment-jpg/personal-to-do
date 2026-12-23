/** Words in pictures (B-129): reading one by hand, and showing the one a search hit is in. */
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import { errorText } from "./errors";
import { inShareView } from "./shareView";

/** Can this computer read pictures? Asked when a picture's tools are shown; never in a share view, which offers no reading. */
export const usePictureReading = () => useQuery({ queryKey: ["picture-reading"], queryFn: api.pictureReading, staleTime: 60_000, enabled: !inShareView });

export async function readWords(folder: "note-files" | "boards", name: string) {
  try {
    const { words } = await api.readPicture(folder, name);
    toast.success(words ? "Words read: search finds this picture now" : "No words found in this picture");
  } catch (e) {
    toast.error("The picture was not read", { description: errorText(e) });
  }
}

/** Scroll to a picture of a note once the page it is on has drawn it. */
export function showPicture(name: string, tries = 40) {
  const img = [...document.querySelectorAll<HTMLImageElement>(".note-pic img")].find((i) => i.dataset.want?.includes(name));
  if (img) return void img.scrollIntoView({ block: "center" });
  if (tries) setTimeout(() => showPicture(name, tries - 1), 100);
}

/** The picture a search result asked a board to show. The board takes it once it has its items; a request left over goes stale. */
export const SHOW_ON_BOARD = "ppos-show-picture";
let wanted: { board: string; name: string; until: number } | null = null;

export function showBoardPicture(board: string, name: string) {
  wanted = { board, name, until: Date.now() + 10_000 };
  window.dispatchEvent(new Event(SHOW_ON_BOARD)); // the board may be the one already open
}

export const wantedOnBoard = (board: string) => (wanted && wanted.board === board && Date.now() < wanted.until ? wanted.name : null);

export const boardPictureShown = () => {
  wanted = null;
};

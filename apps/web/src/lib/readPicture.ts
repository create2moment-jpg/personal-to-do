/** Words in pictures (B-129): reading one by hand, and showing the one a search hit is in. */
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import { errorText } from "./errors";

/** Can this computer read pictures? Asked when a picture's tools are shown. */
export const usePictureReading = () => useQuery({ queryKey: ["picture-reading"], queryFn: api.pictureReading, staleTime: 60_000 });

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

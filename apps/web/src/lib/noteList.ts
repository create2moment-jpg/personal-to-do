import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api";
import type { NoteKind } from "./types";

export const NOTE_PAGE = 100;

/** A value that follows `value` after it has stopped changing for `ms` (the filter box asks the server once typing pauses). */
export function useSettled<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/**
 * Every note, a page at a time: the list loads more as it is scrolled (or on "Load more"), the filter text is matched
 * by the server over all notes (not just the ones loaded), and `total` is the real count.
 */
export function useNoteList(kind: NoteKind | undefined, tag: string | undefined, starred: boolean, q: string) {
  const query = useInfiniteQuery({
    queryKey: ["notes", "pages", kind ?? "all", tag ?? "", starred ? "starred" : "", q.trim()],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.notePage({ ...(kind ? { kind } : {}), ...(tag ? { tag } : {}), ...(starred ? { starred: true } : {}), ...(q.trim() ? { q: q.trim() } : {}), limit: NOTE_PAGE, offset: pageParam }),
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const notes = query.data?.pages.flatMap((p) => p.items) ?? [];
  return { notes, total: query.data?.pages[0]?.total ?? 0, ...query };
}

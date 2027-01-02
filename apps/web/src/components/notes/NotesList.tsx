import { keyLabel, pressed } from "../../lib/keymap";
import { queryOptions, useQueries } from "@tanstack/react-query";
import { Lock, Star } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { startNoteDrag } from "../../lib/drop";
import { errorText } from "../../lib/errors";
import { describeHome, filterParams, hidesArchived, type Homes, homesApi, type NoteFilter, type NoteSort } from "../../lib/noteHomes";
import { NOTE_PAGE } from "../../lib/noteList";
import type { NoteSummary } from "../../lib/types";
import { cx, relativeTime } from "../../lib/util";
import { pagesFor, rowForKey, scrollToRow, visibleRange } from "../../lib/virtual";
import { KIND_META } from "./kinds";

const listQuery = (f: NoteFilter, sort: NoteSort, page: number) =>
  queryOptions({
  queryKey: ["notes", "page", filterParams(f), sort, page],
  queryFn: () => homesApi.page(f, { sort, hide_archived: hidesArchived(f), limit: NOTE_PAGE, offset: page * NOTE_PAGE }),
  });

/** Every id the list holds (not only the ones on screen), for "Select all". */
export const allIds = (f: NoteFilter, sort: NoteSort): Promise<string[]> => idsBetween(f, sort, 0, Infinity);

/** The ids of these rows, loaded or not (`to` is the first row after them). */
async function idsBetween(f: NoteFilter, sort: NoteSort, from: number, to: number): Promise<string[]> {
  const ids: string[] = [];
  for (let end = to; from + ids.length < end; ) {
    const offset = from + ids.length;
    const r = await homesApi.page(f, { sort, hide_archived: hidesArchived(f), limit: Math.min(500, end - offset), offset });
    if (!r.items.length) break;
    ids.push(...r.items.map((n) => n.id));
    end = Math.min(to, r.total);
  }
  return [...new Set(ids)];
}

export interface NotesListProps {
  filter: NoteFilter;
  sort: NoteSort;
  homes: Homes | undefined;
  /** The home the list is about: rows do not repeat it. */
  showHome: boolean;
  /** The folder the list is about: notes from its sub-folders say where they are. */
  folder?: string;
  activeId?: string;
  selected: ReadonlySet<string>;
  selecting: boolean;
  onSelect: (ids: string[], on: boolean) => void;
  onOpen: (n: NoteSummary, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => void;
  onMove: (ids: string[], title?: string) => void;
  onTotal: (total: number) => void;
  empty: ReactNode;
  /** Right below the last row, or below the message when there is none. */
  after?: ReactNode;
}

/**
 * The list of notes. Rows have one height, so only the ones on screen are drawn and only their pages are loaded
 * (100 rows each, without the notes' texts): 5,000 notes scroll like 50.
 */
export function NotesList({ filter, sort, homes, showHome, folder, activeId, selected, selecting, onSelect, onOpen, onMove, onTotal, empty, after }: NotesListProps) {
  const box = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLDivElement>(null);
  const [row, setRow] = useState(92);
  const [view, setView] = useState({ top: 0, height: 900 });
  const [focus, setFocus] = useState(0);
  const wantFocus = useRef(false);
  const anchor = useRef<number | null>(null); // where a Shift+click selection starts

  // the row height follows the text size (settings, zoom, large screens)
  useLayoutEffect(() => {
    const el = box.current;
    const ruler = sizer.current;
    if (!el || !ruler) return;
    const measure = () => {
      const h = ruler.getBoundingClientRect().height;
      if (h > 0) setRow(h);
      setView({ top: el.scrollTop, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(ruler);
    return () => ro.disconnect();
  }, []);

  const key = `${filterParams(filter)}|${sort}`;
  const listNow = useRef(key);
  listNow.current = key;
  const selectedNow = useRef(selected);
  selectedNow.current = selected;
  const total0 = useRef(0);
  const wanted = pagesFor(visibleRange(view.top, view.height, row, Math.max(total0.current, 1)), NOTE_PAGE);
  const pages = [...new Set([0, ...wanted])]; // the first page also carries the number of matches
  const results = useQueries({ queries: pages.map((p) => listQuery(filter, sort, p)) });
  const first = results[0];
  // while another list loads, the last one stays on screen (no flash of an empty column)
  const last = useRef<{ key: string; total: number; rows: Map<number, NoteSummary> }>({ key, total: 0, rows: new Map() });
  if (first?.data) {
    const rows = new Map<number, NoteSummary>();
    results.forEach((r, i) => r.data?.items.forEach((n, j) => rows.set(pages[i]! * NOTE_PAGE + j, n)));
    last.current = { key, total: first.data.total, rows };
  }
  const { total, rows } = last.current;
  total0.current = total;
  const ready = !!first?.data;
  useEffect(() => {
    if (ready) onTotal(total);
  }, [ready, total, onTotal]);

  // another list starts at its top
  useEffect(() => {
    setFocus(0);
    anchor.current = null;
    if (box.current) box.current.scrollTop = 0;
    setView((v) => ({ ...v, top: 0 }));
  }, [key]);

  const range = visibleRange(view.top, view.height, row, total);
  const shown = useMemo(() => Array.from({ length: Math.max(0, range.to - range.from) }, (_, i) => range.from + i), [range.from, range.to]);
  const tabRow = focus >= range.from && focus < range.to ? focus : Math.min(total - 1, Math.ceil(view.top / row));

  const go = useCallback(
    (index: number) => {
      const el = box.current;
      if (!el) return;
      wantFocus.current = true;
      const top = scrollToRow(index, el.scrollTop, el.clientHeight, row);
      if (top !== null) {
        el.scrollTop = top;
        setView({ top, height: el.clientHeight });
      }
      setFocus(index);
    },
    [row],
  );
  useEffect(() => {
    if (!wantFocus.current) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-row="${focus}"] .note-item`);
    if (el) {
      wantFocus.current = false;
      el.focus({ preventScroll: true });
    }
  });

  const selectTo = (index: number, on: boolean, extend: boolean) => {
    const from = extend && anchor.current !== null ? anchor.current : index;
    const [start, end] = [Math.min(from, index), Math.max(from, index) + 1];
    const ids = Array.from({ length: end - start }, (_, i) => rows.get(start + i)?.id);
    anchor.current = index;
    onSelect(ids.filter((id): id is string => !!id), on);
    if (ids.every(Boolean)) return;
    // a long selection reaches rows that were never on screen: ask for them, so none is left out silently
    idsBetween(filter, sort, start, end)
      .then((all) => listNow.current === key && selectedNow.current.size > 0 && onSelect(all, on)) // not after Esc or in another list
      .catch((e: unknown) => toast.error(`Not every note could be selected: ${errorText(e)}`));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || (e.target as HTMLElement).tagName === "INPUT" && e.key === " ") return;
    const n = rows.get(tabRow);
    const to = e.ctrlKey || e.metaKey ? null : rowForKey(e.key, tabRow, total, Math.max(1, Math.floor(view.height / row) - 1));
    if (to !== null) {
      e.preventDefault();
      if (e.shiftKey && n) selectTo(tabRow, true, false);
      if (e.shiftKey) selectTo(to, true, true);
      go(to);
    } else if ((e.ctrlKey || e.metaKey) && !pressed(e.nativeEvent, "list.select") && !pressed(e.nativeEvent, "list.move")) {
      return;
    } else if (n && pressed(e.nativeEvent, "list.select")) {
      e.preventDefault();
      e.stopPropagation();
      selectTo(tabRow, !selected.has(n.id), e.shiftKey);
    } else if (n && pressed(e.nativeEvent, "list.move")) {
      e.preventDefault();
      e.stopPropagation();
      if (selected.has(n.id)) onMove([...selected]);
      else onMove([n.id], n.title);
    } else if (e.key === "Escape" && selected.size) {
      e.preventDefault();
      e.stopPropagation();
      onSelect([...selected], false);
    }
  };

  const seen = new Set<string>();
  return (
    <div
      ref={box}
      className={cx("notes-items", (selecting || selected.size > 0) && "selecting")}
      role="list"
      aria-label="Notes"
      aria-busy={!ready}
      onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
      onKeyDown={onKeyDown}
    >
      <div ref={sizer} className="note-row-size" aria-hidden />
      <div style={{ height: total * row, position: "relative", flex: "none" }}>
        {shown.map((i) => {
          const n = rows.get(i);
          if (!n || seen.has(n.id)) return <div key={`row-${i}`} className="note-row loading" style={{ top: i * row, height: row }} aria-hidden />;
          seen.add(n.id);
          const M = KIND_META[n.kind];
          const on = selected.has(n.id);
          const date = sort === "created" ? n.created_at : n.updated_at;
          return (
            <div key={n.id} className={cx("note-row", on && "selected")} data-row={i} style={{ top: i * row, height: row }} role="listitem" aria-setsize={total} aria-posinset={i + 1}>
              <button
                className={cx("note-item", n.id === activeId && "active")}
                aria-current={n.id === activeId ? "true" : undefined}
                tabIndex={i === tabRow ? 0 : -1}
                onFocus={() => setFocus(i)}
                onClick={(e) => (selecting ? selectTo(i, !on, e.shiftKey) : onOpen(n, e))}
                draggable
                onDragStart={(e) => startNoteDrag(e, n.id, n.title, on ? [...selected] : [n.id])}
                title={selecting ? undefined : `${n.title}\nDrag it to a place on the left, or press ${keyLabel("list.move")} to move it. Ctrl/Cmd+click opens it beside the current note.`}
              >
                <span className="n-title">
                  {n.starred && <Star size={12} className="n-star" aria-label="Starred" />}
                  {n.locked && <Lock size={12} className="n-lock" aria-label="Locked" />}
                  {n.title}
                </span>
                <span className="n-preview">{n.locked ? "Locked. The text is encrypted." : n.preview || "No text yet"}</span>
                <span className="n-meta">
                  <M.icon aria-label={M.label} className={`k-${n.kind}`} />
                  <time dateTime={date}>{date ? relativeTime(date) : ""}</time>
                  {(showHome || (folder && n.area_id !== folder)) && <span className="n-home">{describeHome(n, homes).short}</span>}
                  {n.tags.length > 0 && (
                    <span className="n-tags">
                      {n.tags.slice(0, 3).map((t) => (
                        <span key={t} className="n-tag">
                          #{t}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </button>
              <input type="checkbox" className="n-check" tabIndex={-1} aria-label={`Select “${n.title}”`} checked={on} onChange={() => undefined} onClick={(e) => selectTo(i, !on, e.shiftKey)} />
            </div>
          );
        })}
      </div>
      {total === 0 && ready && <div className="notes-empty faint">{empty}</div>}
      {total === 0 && first?.isError && (
        <div className="notes-empty faint" role="alert">
          The list could not be loaded.{" "}
          <button className="btn sm" onClick={() => void first.refetch()}>
            Try again
          </button>
        </div>
      )}
      {after}
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Hash, Plus, X } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api";

/** Ask the notes list to filter by a tag (from a tag chip anywhere). */
export const showTag = (tag: string) => window.dispatchEvent(new CustomEvent("ppos-note-tag", { detail: tag }));

export function onShowTag(fn: (tag: string) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener("ppos-note-tag", h);
  return () => window.removeEventListener("ppos-note-tag", h);
}

/** Indent depth of a nested tag ("work/1on1" → 1). */
export const tagDepth = (tag: string) => tag.split("/").length - 1;

/** All tags with counts; click one to show only those notes. */
export function TagBrowser({ value, onChange }: { value: string | undefined; onChange: (tag: string | undefined) => void }) {
  const { data = [] } = useQuery({ queryKey: ["notes", "tags"], queryFn: api.noteTags, staleTime: 15_000 });
  const [all, setAll] = useState(false);
  const rows = data;
  if (!rows.length) return null;
  const shown = all || rows.length <= 12 ? rows : rows.slice(0, 12);
  return (
    <div className="tag-browser" role="group" aria-label="Filter by tag">
      {shown.map((r) => (
        <button
          key={r.tag}
          className="filter-chip tag-chip"
          aria-pressed={value === r.tag}
          onClick={() => onChange(value === r.tag ? undefined : r.tag)}
          title={`${r.count} note${r.count === 1 ? "" : "s"}`}
        >
          <Hash size={11} />
          <span className="tag-name">
            {tagDepth(r.tag) ? <span className="faint">{r.tag.slice(0, r.tag.lastIndexOf("/") + 1)}</span> : null}
            {r.tag.slice(r.tag.lastIndexOf("/") + 1)}
          </span>
          <span className="tag-count">{r.count}</span>
        </button>
      ))}
      {rows.length > 12 && (
        <button className="filter-chip" onClick={() => setAll(!all)}>
          {all ? "Fewer" : `+${rows.length - 12} more`}
        </button>
      )}
    </div>
  );
}

/** A note's tags: click to filter, × to remove, + to add. */
export function NoteTagEditor({ tags, inline = [], onChange }: { tags: string[]; inline?: string[]; onChange: (tags: string[]) => void }) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-");
    setDraft("");
    setAdding(false);
    if (t && !tags.includes(t)) onChange([...tags, t]);
  };
  return (
    <span className="note-tags">
      {tags.map((t) => (
        <span key={t} className="chip accent note-tag">
          <button className="note-tag-name" onClick={() => showTag(t)} title="Show notes with this tag">
            #{t}
          </button>
          <button className="tag-x" aria-label={`Remove tag ${t}`} title={`Remove tag ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>
            <X size={11} />
          </button>
        </span>
      ))}
      {inline
        .filter((t) => !tags.includes(t))
        .map((t) => (
          <span key={`in-${t}`} className="chip note-tag note-tag-inline">
            <button className="note-tag-name" onClick={() => showTag(t)} title="Written in the text of this note: click to show notes with this tag">
              #{t}
            </button>
          </span>
        ))}
      {adding ? (
        <input
          className="tag-input"
          autoFocus
          aria-label="New tag"
          placeholder="tag or parent/child"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            } else if (e.key === "Escape") {
              setDraft("");
              setAdding(false);
            }
          }}
        />
      ) : (
        <button className="btn sm ghost tag-add" onClick={() => setAdding(true)} aria-label="Add tag">
          <Plus size={12} /> Tag
        </button>
      )}
    </span>
  );
}

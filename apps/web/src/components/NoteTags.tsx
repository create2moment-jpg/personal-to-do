import { Plus, X } from "lucide-react";
import { useState } from "react";

/** Ask the notes list to filter by a tag (from a tag chip anywhere). */
export const showTag = (tag: string) => window.dispatchEvent(new CustomEvent("ppos-note-tag", { detail: tag }));

export function onShowTag(fn: (tag: string) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener("ppos-note-tag", h);
  return () => window.removeEventListener("ppos-note-tag", h);
}

/** Indent depth of a nested tag ("work/1on1" → 1). */
export const tagDepth = (tag: string) => tag.split("/").length - 1;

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

import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { suggestions } from "../../lib/searchSyntax";

/** Under the notes filter: what could complete the word being typed. */
export function FilterSuggestions({ text, onTake }: { text: string; onTake: (text: string) => void }) {
  const { data: words } = useQuery({ queryKey: ["search-words"], queryFn: api.searchWords, staleTime: 60_000 });
  // a tag, person or place always; the name of an operator only once it is clearly being typed
  const found = suggestions(text, words).filter((s) => s.value || /(?:ta|per|in:?)\S*$/i.test(text));
  if (!found.length) return null;
  return (
    <div className="filter-suggest" role="group" aria-label="Narrow the search">
      {found.map((s) => (
        <button key={s.label} type="button" className="filter-chip" title={s.hint || undefined} onClick={() => onTake(s.text)}>
          {s.label}
        </button>
      ))}
    </div>
  );
}

/** Below the last row (or the message that there is none): notes whose words are spelled a little differently, and what was not searched. */
export function FilterSimilar({ text, total, onOpen }: { text: string; total: number | null; onOpen: (id: string) => void }) {
  const ask = text.trim().slice(0, 200);
  const { data } = useQuery({ queryKey: ["notes", "similar", ask], queryFn: () => api.searchFind(ask, "note"), enabled: ask.length > 1 });
  if (!data || ask.length < 2) return null;
  const similar = total !== null && total < 3 ? data.similar : [];
  if (!similar.length && !data.notices.length) return null;
  return (
    <div className="filter-similar">
      {similar.length > 0 && (
        <div role="group" aria-label="Similar notes">
          <h3>Similar (spelled a little differently)</h3>
          {similar.map((h) => (
            <button key={h.entity_id} type="button" onClick={() => onOpen(h.entity_id)}>
              {h.title}
              {h.home && <small>{h.home}</small>}
            </button>
          ))}
        </div>
      )}
      {data.notices.map((n) => (
        <p key={n} className="search-notices">
          {n}
        </p>
      ))}
    </div>
  );
}

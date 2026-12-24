import { useQuery } from "@tanstack/react-query";
import { Check, Group, Lightbulb, Loader2, ScrollText, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { api } from "../../../lib/api";
import { errorText } from "../../../lib/errors";
import { itemText } from "../../../lib/board";
import { cx } from "../../../lib/util";
import type { LoadedBoard } from "../types";
import { propose, type Scope } from "./calls";
import { count, leftOutText } from "./model";
import { type Ask, type Idea, outcomeState, type Point, setOutcome, type Summary, type Theme, useOutcomeState } from "./store";
import { useOutcomes } from "./useOutcomes";
import "../../../styles/board-outcome.css";
import { leftOutLocked } from "../../../lib/leftOut";
import { Waited } from "../../Waited";

const ASKS: [Ask, string, typeof Group, string][] = [
  ["themes", "Group and name", Group, "Sorts the stickies into themes with a name"],
  ["ideas", "Next ideas", Lightbulb, "Suggests more ideas like these"],
  ["summary", "Sum up", ScrollText, "The main points, each with the stickies behind it"],
];
const NOTHING: Record<Ask, string> = {
  themes: "The model found no groups in these.",
  ideas: "The model had no new idea this time. You can ask again.",
  summary: "The model found no point it could base on these.",
};
let made = 0;
const key = () => `s${++made}`;
/** The request under way for each board: it outlives the panel, so it is not the panel's. */
const asking = new Map<string, AbortController>();

/** Opens and closes the helper; in the bar above the board. */
export function IdeasButton({ board }: { board: LoadedBoard }) {
  const { boardId, commentsPanel, setCommentsPanel } = board;
  const { panel } = useOutcomeState(boardId);
  const shown = panel && !commentsPanel;
  return (
    <button
      className="btn sm ghost"
      aria-label="Ideas"
      aria-pressed={shown}
      title="Ideas: your local model groups, names and suggests. Nothing is saved before you take it"
      onClick={() => {
        setCommentsPanel(false);
        setOutcome(boardId, { panel: !shown });
      }}
    >
      <Lightbulb /> <span className="lbl">Ideas</span>
    </button>
  );
}

/** The brainstorm helper (B-060). It only proposes; each suggestion is taken, changed or left. */
export function IdeasPanel({ board }: { board: LoadedBoard }) {
  const { boardId, commentsPanel } = board;
  const { panel } = useOutcomeState(boardId);
  return panel && !commentsPanel ? <Panel board={board} /> : null;
}

function Panel({ board }: { board: LoadedBoard }) {
  const { boardId, meta, ui, items, refs, sel, setSel, centerOn, liveView } = board;
  const s = useOutcomeState(boardId);
  const { make, saved } = useOutcomes(board);
  const ai = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, staleTime: 10_000 });
  const [taking, setTaking] = useState(false);
  const set = (p: Parameters<typeof setOutcome>[1]) => setOutcome(boardId, p);
  const close = () => set({ panel: false });
  const byId = new Map(items.map((i) => [i.id, i]));

  const picked = items.filter((i) => sel.has(i.id) && i.kind !== "connector" && i.kind !== "comment");
  const frame = picked.length === 1 && picked[0]!.kind === "frame" ? picked[0]! : null;
  const some = picked.filter((i) => i.kind !== "frame");
  const scope: Scope = frame ? { frame_id: frame.id } : some.length > 1 ? { item_ids: some.map((i) => i.id) } : {};
  const about = frame ? `the frame “${frame.text || "Frame"}”` : some.length > 1 ? `the ${some.length} selected items` : "the whole board";

  const why = meta.locked
    ? "This board is locked, and locked text is never shown to a model."
    : ai.data && !ai.data.enabled
      ? "Local AI is off."
      : ai.data && !ai.data.reachable
        ? "Your local model does not answer. Is it running?"
        : null;

  const ask = async (what: Ask) => {
    const run = outcomeState(boardId).run + 1;
    asking.get(boardId)?.abort();
    const ctl = new AbortController();
    asking.set(boardId, ctl);
    set({ busy: what, run, error: null, about: null, nothing: null });
    const current = () => outcomeState(boardId).run === run;
    try {
      await saved();
      if (!current()) return;
      const r = await propose[what](boardId, scope, ctl.signal);
      if (!current()) return;
      // a new answer replaces the old suggestions, but never one the person wrote in
      set((o) => ({
        busy: null,
        about: { ask: what, read: r.read, notRead: r.not_read, shortened: r.shortened, locked: r.locked },
        sources: { ...o.sources, ...Object.fromEntries(r.sources.map((x) => [x.item_id, x])) },
        ...("themes" in r ? { themes: [...o.themes.filter((t) => t.edited), ...r.themes.map((t): Theme => ({ key: key(), name: t.name, ids: t.item_ids }))], nothing: r.themes.length ? null : what } : {}),
        ...("ideas" in r ? { ideas: [...o.ideas.filter((i) => i.edited), ...r.ideas.map((i): Idea => ({ key: key(), text: i.text, ids: i.item_ids }))], nothing: r.ideas.length ? null : what } : {}),
        ...("points" in r
          ? { summary: r.points.length || r.dropped.length ? { title: r.title, dropped: r.dropped, points: r.points.map((p): Point => ({ key: key(), text: p.text, ids: p.item_ids, flag: p.flag })) } : null, nothing: r.points.length ? null : what }
          : {}),
      }));
    } catch (e) {
      if (current()) set({ busy: null, error: { ask: what, text: errorText(e) } });
    }
  };
  const stop = () => {
    asking.get(boardId)?.abort(); // the request is dropped, so the model stops too
    set((o) => ({ busy: null, run: o.run + 1 }));
  };

  const take = async (work: () => Promise<unknown>) => {
    setTaking(true);
    try {
      await work();
    } catch (e) {
      toast.error("Nothing was changed", { description: errorText(e) });
    } finally {
      setTaking(false);
    }
  };
  const takeThemes = (list: Theme[]) =>
    take(async () => {
      const themes = list.map((t) => ({ name: t.name.trim(), item_ids: t.ids.filter((i) => byId.has(i)) })).filter((t) => t.name && t.item_ids.length);
      if (!themes.length) throw new Error("A theme needs a name and at least one item that is still on the board.");
      await make("themes", { themes }, () => ({ title: themes.length === 1 ? `Grouped as “${themes[0]!.name}”` : `${themes.length} groups made`, description: "In frames to the right of the board." }));
      const gone = new Set(list.map((t) => t.key));
      set((o) => ({ themes: o.themes.filter((t) => !gone.has(t.key)) }));
    });
  const takeIdeas = (list: Idea[]) =>
    take(async () => {
      const ideas = list.map((i) => i.text.trim()).filter(Boolean);
      if (!ideas.length) throw new Error("The idea has no words.");
      await make("ideas", { ideas }, () => ({ title: `${count(ideas.length, "idea")} added`, description: "To the right of the board." }));
      const gone = new Set(list.map((i) => i.key));
      set((o) => ({ ideas: o.ideas.filter((i) => !gone.has(i.key)) }));
    });
  const takeSummary = (x: Summary) =>
    take(async () => {
      const points = x.points.map((p) => ({ text: p.text.trim(), item_ids: p.ids.filter((i) => byId.has(i)) })).filter((p) => p.text);
      if (!x.title.trim()) throw new Error("Give the note a title.");
      if (!points.length || points.some((p) => !p.item_ids.length)) throw new Error("A point is based on stickies that are no longer on the board. Leave it out or sum up again.");
      await make("summary", { title: x.title.trim(), points }, (m) => ({ title: `Note “${m.title}” made`, description: leftOutText(m.left_out) || undefined }));
      set({ summary: null });
    });
  /** Leaving something the person wrote in can be taken back; a plain suggestion just goes. */
  const leave = (edited: boolean | undefined, now: Parameters<typeof setOutcome>[1], back: Parameters<typeof setOutcome>[1]) => {
    set(now);
    if (edited) toast("Suggestion left out", { duration: 8000, action: { label: "Undo", onClick: () => set(back) } });
  };

  const goTo = (id: string) => {
    const i = byId.get(id);
    if (!i) return;
    setSel(new Set([id]));
    centerOn(i.x + i.w / 2, i.y + i.h / 2, Math.max(liveView.current.zoom, 0.8));
  };
  const sources = (ids: string[], onRemove?: (id: string) => void): ReactNode =>
    ids.length > 0 && (
      <div className="bo-from">
        {ids.map((id) => {
          const i = byId.get(id);
          const words = (i ? itemText(i, refs) : (s.sources[id]?.text ?? "")).trim().split("\n")[0] || "Item";
          return (
            <span key={id} className={cx("chip", !i && "gone")}>
              <button type="button" disabled={!i} title={i ? "Show it on the board" : "No longer on the board"} onClick={() => goTo(id)}>
                {words}
              </button>
              {onRemove && (
                <button type="button" aria-label={`Leave “${words}” out of this theme`} onClick={() => onRemove(id)}>
                  <X size={11} />
                </button>
              )}
            </span>
          );
        })}
      </div>
    );
  const foot = (onTake: () => void, onLeave: () => void, label = "Take") => (
    <div className="bo-foot">
      <button type="button" className="btn sm ghost" onClick={onLeave}>
        Leave
      </button>
      <button type="button" className="btn sm" disabled={taking} onClick={onTake}>
        <Check /> {label}
      </button>
    </div>
  );
  const editTheme = (k: string, p: Partial<Theme>) => set((o) => ({ themes: o.themes.map((t) => (t.key === k ? { ...t, ...p, edited: true } : t)) }));
  const editSummary = (p: Partial<Summary>) => set((o) => (o.summary ? { summary: { ...o.summary, ...p, edited: true } } : {}));
  const { summary } = s;

  return (
    <aside
      className="b-comments-panel b-ideas"
      role="complementary"
      aria-label="Ideas"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      }}
    >
      <div className="b-panel-head">
        <strong>Ideas</strong>
        <button type="button" className="btn icon sm ghost" aria-label="Close ideas" onClick={close}>
          <X />
        </button>
      </div>

      {why ? (
        <div className="bo-off" role="note">
          <strong>The helper is not available here</strong>
          <p>{why}</p>
          {!meta.locked && (
            <div className="bo-foot start">
              <button type="button" className="btn sm" onClick={() => ui.navigate("settings", "ai")}>
                Open Settings → Local AI
              </button>
              {ai.data?.enabled && (
                <button type="button" className="btn sm ghost" onClick={() => void ai.refetch()}>
                  Look again
                </button>
              )}
            </div>
          )}
          <p>All this works without it: select items to turn them into tasks, a note or a project, tidy them into a grid, put them in frames, connect them with arrows, or vote on them.</p>
        </div>
      ) : (
        <>
          <p className="faint bo-about">
            From {about}. Your local model only suggests; nothing is saved before you take it.
          </p>
          <div className="bo-asks">
            {ASKS.map(([what, label, Icon, title]) => {
              const held = what === "summary" && !!summary && (!!summary.edited || summary.points.some((p) => p.edited));
              return (
                <button key={what} type="button" className="btn sm" title={held ? "Save or leave the summary below first: you changed it" : title} disabled={!!s.busy || held || !ai.data} onClick={() => void ask(what)}>
                  {s.busy === what ? <Loader2 className="spin" /> : <Icon />} {label}
                </button>
              );
            })}
          </div>
        </>
      )}
      <div role="status" aria-live="polite" className="bo-status">
        {s.busy && (
          <>
            <span>
              Your model is thinking. You can go on with the board.
              <Waited />
            </span>
            <button type="button" className="btn sm ghost" onClick={stop}>
              Stop
            </button>
          </>
        )}
        {!s.busy && s.nothing && <span>{NOTHING[s.nothing]}</span>}
        {!s.busy && s.about && (s.about.notRead > 0 || s.about.shortened > 0 || !!s.about.locked) && (
          <span>
            {s.about.notRead > 0 && `${count(s.about.notRead, "item")} did not fit or could not be read, so this does not cover everything. `}
            {s.about.shortened > 0 && `${count(s.about.shortened, "long item")} ${s.about.shortened === 1 ? "was" : "were"} read without the end.`}
            {s.about.locked ? leftOutLocked(s.about.locked, s.about.ask === "themes" ? "theme" : s.about.ask === "ideas" ? "idea" : "point") : ""}
          </span>
        )}
      </div>
      {s.error && (
        <div className="wg-error" role="alert">
          {s.error.text}
        </div>
      )}

      {s.themes.length > 0 && (
        <section aria-label="Suggested groups">
          <div className="bo-head">
            <h4>Groups</h4>
            {s.themes.length > 1 && (
              <button type="button" className="btn sm ghost" disabled={taking} onClick={() => void takeThemes(s.themes)}>
                Take all {s.themes.length}
              </button>
            )}
          </div>
          {s.themes.map((t) => (
            <div key={t.key} className="bo-card" role="group" aria-label={`Group ${t.name}`}>
              <input className="input" aria-label="Name of the group" value={t.name} maxLength={200} onChange={(e) => editTheme(t.key, { name: e.target.value })} />
              {sources(t.ids, (id) => editTheme(t.key, { ids: t.ids.filter((x) => x !== id) }))}
              {foot(() => void takeThemes([t]), () => leave(t.edited, (o) => ({ themes: o.themes.filter((x) => x.key !== t.key) }), (o) => ({ themes: [...o.themes, t] })))}
            </div>
          ))}
        </section>
      )}

      {s.ideas.length > 0 && (
        <section aria-label="Suggested ideas">
          <div className="bo-head">
            <h4>Next ideas</h4>
            {s.ideas.length > 1 && (
              <button type="button" className="btn sm ghost" disabled={taking} onClick={() => void takeIdeas(s.ideas)}>
                Take all {s.ideas.length}
              </button>
            )}
          </div>
          {s.ideas.map((i) => (
            <div key={i.key} className="bo-card" role="group" aria-label="Idea">
              <textarea className="textarea" aria-label="Idea" rows={2} maxLength={2000} value={i.text} onChange={(e) => set((o) => ({ ideas: o.ideas.map((x) => (x.key === i.key ? { ...x, text: e.target.value, edited: true } : x)) }))} />
              {sources(i.ids)}
              {foot(() => void takeIdeas([i]), () => leave(i.edited, (o) => ({ ideas: o.ideas.filter((x) => x.key !== i.key) }), (o) => ({ ideas: [...o.ideas, i] })))}
            </div>
          ))}
        </section>
      )}

      {summary && (
        <section aria-label="Suggested summary">
          <div className="bo-head">
            <h4>Summary</h4>
          </div>
          <div className="bo-card">
            <input className="input" aria-label="Title of the note" value={summary.title} maxLength={200} onChange={(e) => editSummary({ title: e.target.value })} />
            {summary.points.map((p, n) => (
              <div key={p.key} className="bo-point">
                <textarea className="textarea" aria-label={`Point ${n + 1}`} rows={2} maxLength={2000} value={p.text} onChange={(e) => editSummary({ points: summary.points.map((x) => (x.key === p.key ? { ...x, text: e.target.value, edited: true } : x)) })} />
                <button type="button" className="btn icon sm ghost" aria-label={`Leave point ${n + 1} out`} onClick={() => leave(p.edited, { summary: { ...summary, points: summary.points.filter((x) => x.key !== p.key) } }, (o) => ({ summary: { ...(o.summary ?? { ...summary, points: [] }), points: [...(o.summary?.points ?? []), p] } }))}>
                  <X />
                </button>
                {p.flag && <span className="chip orange">{p.flag}</span>}
                {sources(p.ids)}
              </div>
            ))}
            {summary.dropped.length > 0 && (
              <details>
                <summary>{count(summary.dropped.length, "point")} left out: no sticky behind {summary.dropped.length === 1 ? "it" : "them"}</summary>
                <ul>
                  {summary.dropped.map((d, n) => (
                    <li key={n}>
                      {d.text} <span className="faint">({d.reason})</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <p className="faint">Check names and decisions yourself: only numbers are compared with the stickies.</p>
            {foot(() => void takeSummary(summary), () => leave(summary.edited || summary.points.some((p) => p.edited), { summary: null }, { summary }), "Save as a note")}
          </div>
        </section>
      )}
    </aside>
  );
}

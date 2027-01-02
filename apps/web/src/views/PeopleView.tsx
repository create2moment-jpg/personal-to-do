import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, ClipboardList, ListTodo, NotebookPen, Pencil, Phone, Plus, Search, Star, Trash2, UserRound, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog, TextPromptDialog } from "../components/ConfirmDialog";
import { EditMeetingDialog } from "../components/MeetingDialogs";
import { OpenPoints } from "../components/notes/OpenPoints";
import { EmptyState } from "../components/primitives";
import { api, type PersonDetail, type PersonRow } from "../lib/api";
import { useUi } from "../lib/ui-store";
import { useKeptField } from "../lib/useKeptField";
import { useFieldSaver } from "../lib/useFieldSaver";
import { invalidateTasks } from "../lib/queries";
import type { Task } from "../lib/types";
import "../styles/prepare.css";
import { openPrepare } from "../lib/prepareStore";
import { cx, formatMinutes, friendlyDate, isoDay, relativeDay, relativeTime } from "../lib/util";
import "../styles/work-growth.css";
import "../styles/people.css";
import { tryUndo } from "../lib/tryUndo";

/** People: a page per person — time together, meetings and calls, follow-ups, notes, 1:1 prep. */
export function PeopleView({ personId }: { personId?: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: people = [] } = useQuery({ queryKey: ["people-overview"], queryFn: api.peopleOverview });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const shown = people.filter((p) => !q || `${p.name} ${p.role}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="people-layout">
      <aside className="people-list">
        <div className="people-head">
          <h1 className="page-title" style={{ fontSize: "1.4rem" }}>
            People
          </h1>
          <button className="btn sm primary" onClick={() => setAdding(true)}>
            <Plus /> Add
          </button>
          <TextPromptDialog
            open={adding}
            title="Add a person"
            label="Name"
            placeholder="e.g. Priya Sharma"
            submitLabel="Add"
            validate={(v) => (!v.trim() ? "Type a name" : v.trim().length > 120 ? "Keep the name under 120 characters" : null)}
            onSubmit={async (v) => {
              const p = await api.addPerson(v.trim());
              void qc.invalidateQueries({ queryKey: ["people-overview"] });
              void qc.invalidateQueries({ queryKey: ["people"] });
              setAdding(false);
              ui.navigate("people", p.id);
            }}
            onClose={() => setAdding(false)}
          />
        </div>
        <div className="search-input" style={{ maxWidth: "none", margin: "0 12px 8px" }}>
          <Search />
          <input className="input" placeholder="Find someone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a person" />
        </div>
        <div className="people-items">
          {shown.map((p) => (
            <button key={p.id} className={cx("person-item", p.id === personId && "active")} onClick={() => ui.navigate("people", p.id)}>
              <span className="avatar" data-tone={tone(p.name)} aria-hidden>
                {initials(p.name)}
              </span>
              <span className="pi-main">
                <strong>{p.name}</strong>
                <span className="faint">
                  {p.role ? `${p.role} · ` : ""}
                  {p.last_met ? `met ${relativeTime(p.last_met)}` : p.next_meeting ? "meeting soon" : "no meetings yet"}
                </span>
              </span>
              {p.follow_ups > 0 && (
                <span className="chip orange" title="Open follow-ups">
                  {p.follow_ups}
                </span>
              )}
            </button>
          ))}
          {shown.length === 0 && <div className="faint" style={{ padding: 14, fontSize: "0.9rem" }}>People appear here when you log a call or meeting with them — or add someone.</div>}
        </div>
      </aside>
      <section className="person-pane">
        {personId ? (
          <PersonPage key={personId} id={personId} />
        ) : shown.length > 0 ? (
          <PeopleTiles people={shown} />
        ) : q ? (
          <EmptyState icon={Users} title="No one by that name">Change the search to see everyone.</EmptyState>
        ) : (
          <EmptyState
            icon={Users}
            title="No one yet"
            action={
              <button className="btn primary" onClick={() => setAdding(true)}>
                <Plus /> Add a person
              </button>
            }
          >
            Log a call with someone, or add a person.
          </EmptyState>
        )}
      </section>
    </div>
  );
}

export const initials = (n: string) =>
  n
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

// the same person keeps the same colour everywhere on this page
export const tone = (n: string) => [...n].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 6;

const WEEK = 7 * 24 * 60 * 60 * 1000;

/** Nobody chosen yet: everyone as a tile, the one met most recently first; those met in the last week are warm. */
function PeopleTiles({ people }: { people: PersonRow[] }) {
  const ui = useUi();
  const sorted = [...people].sort((a, b) => (b.last_met ?? "").localeCompare(a.last_met ?? ""));
  return (
    <ul className="people-tiles" aria-label="Everyone">
      {sorted.map((p) => (
        <li key={p.id}>
          <button className="person-tile" data-recent={(!!p.last_met && Date.now() - Date.parse(p.last_met) < WEEK) || undefined} onClick={() => ui.navigate("people", p.id)}>
            <span className="avatar" data-tone={tone(p.name)} aria-hidden>
              {initials(p.name)}
            </span>
            <strong>{p.name}</strong>
            {p.role && <span>{p.role}</span>}
            <span className="tile-met">{p.last_met ? `met ${relativeTime(p.last_met)}` : p.next_meeting ? "not met yet" : "no meetings yet"}</span>
            {p.next_meeting && <span>next {relativeDay(isoDay(new Date(p.next_meeting)))}</span>}
            {p.follow_ups > 0 && (
              <span className="chip orange">
                {p.follow_ups} follow-up{p.follow_ups === 1 ? "" : "s"}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

// People deleted in this session: an old link shows "not found" at once, even while the cached page is still alive.
const deletedPeople = new Set<string>();

function PersonPage({ id }: { id: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: p, isError } = useQuery({ queryKey: ["person", id], queryFn: () => api.person(id), retry: false });
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editMeeting, setEditMeeting] = useState<string | null>(null);
  // Talking points: kept on this device until the server has them, sent when the page hides or closes,
  // refused (and both texts kept) when another tab changed them meanwhile.
  const remember = (v: string) => {
    qc.setQueryData<PersonDetail>(["person", id], (old) => (old ? { ...old, talking_points: v } : old));
    void qc.invalidateQueries({ queryKey: ["people-overview"] });
  };
  const points = useFieldSaver({
    storageKey: `ppos.person-points.${id}`,
    label: "Talking points",
    server: p?.talking_points,
    send: (v, base, keepalive, keys) => api.updatePerson(id, { talking_points: v, base: { talking_points: base }, ...keys }, keepalive),
    fetchServer: async () => (await api.person(id)).talking_points,
    onSaved: remember,
    limit: 20_000,
  });
  const role = useKeptField("person.role", id, p?.role ?? "");
  if ((isError && !p) || deletedPeople.has(id))
    return (
      <div className="wg-notfound">
        <h2 style={{ margin: 0 }}>Person not found</h2>
        <span>They may have been removed, or the link is out of date.</span>
        <button className="btn" onClick={() => ui.navigate("people")}>
          Back to People
        </button>
      </div>
    );
  if (!p) return <div className="faint" style={{ padding: 24 }}>Loading…</div>;
  // meetings come newest first: the line between what is ahead and what has been goes above the first past one
  const firstPast = p.meetings.findIndex((m) => !m.upcoming);
  return (
    <div className="person-page">
      <header className="person-top">
        <span className="avatar lg" data-tone={tone(p.name)} aria-hidden>
          {initials(p.name)}
        </span>
        <div style={{ flex: "1 1 12rem", minWidth: 0 }}>
          <h2>{p.name}</h2>
          <input className="person-role" maxLength={120} value={role.value} placeholder="Role (e.g. Staff engineer, my manager)" aria-label="Role" ref={role.ref} onChange={(e) => role.change(e.target.value)} onBlur={() => void role.flush()} />
        </div>
        <div className="person-actions">
          <button className="btn sm" onClick={() => ui.openLogCall({ people: [p.name] })}>
            <Phone /> Log call
          </button>
          <span className="quiet-actions">
            <button className="btn sm ghost" onClick={() => setRenaming(true)} aria-label={`Rename ${p.name}`}>
              <Pencil /> Rename
            </button>
            <button className="btn sm ghost danger" onClick={() => setDeleting(true)} aria-label={`Delete ${p.name}`}>
              <Trash2 /> Delete
            </button>
          </span>
          <button
            className="btn sm primary"
            onClick={async () => {
              await Promise.all([points.flush(), role.flush()]); // the latest text first
              if (points.saver.dirty) return toast.error("Talking points are not saved yet — try again in a moment");
              openPrepare({ personId: id });
            }}
            title="What was agreed, what is open, and what you want to say"
          >
            <ClipboardList /> Prepare
          </button>
        </div>
      </header>
      <TextPromptDialog
        open={renaming}
        title={`Rename ${p.name}`}
        label="Name"
        initial={p.name}
        validate={(v) => (!v.trim() ? "Type a name" : v.trim().length > 120 ? "Keep the name under 120 characters" : null)}
        onSubmit={async (v) => {
          await api.updatePerson(id, { name: v.trim() });
          await qc.invalidateQueries({ queryKey: ["person"] });
          void qc.invalidateQueries({ queryKey: ["people-overview"] });
          void qc.invalidateQueries({ queryKey: ["people"] });
          setRenaming(false);
          toast.success("Renamed");
        }}
        onClose={() => setRenaming(false)}
      />
      <ConfirmDialog
        open={deleting}
        title={`Delete ${p.name}?`}
        confirmLabel="Delete person"
        danger
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          try {
            const { undo } = await api.deletePerson(id);
            setDeleting(false);
            const refresh = (withPerson: boolean) => {
              void qc.invalidateQueries({ queryKey: ["people-overview"] });
              void qc.invalidateQueries({ queryKey: ["people"] });
              void qc.invalidateQueries({ queryKey: ["insights"] });
              void qc.invalidateQueries({ queryKey: ["meetings"] });
              void qc.invalidateQueries({ queryKey: ["series"] });
              if (withPerson) invalidateTasks(qc); // their tasks are with them again
              // not right after the delete: this page is still mounted and would ask for a person who is gone (404)
              if (withPerson) void qc.invalidateQueries({ queryKey: ["person", id] });
            };
            refresh(false);
            toast.success(`Deleted ${p.name}`, {
              description: "Their talking points and meeting links go with them.",
              action: {
                label: "Undo",
                onClick: () => tryUndo(() => api
                    .undoDeletePerson(undo)
                    .then(() => {
                      deletedPeople.delete(id);
                      refresh(true);
                      toast.success(`${p.name} is back`, { description: "With their talking points and meeting links." });
                    })),
              },
            });
            deletedPeople.add(id);
            ui.navigate("people");
            // an old link must ask the server, not show the cached page. After the page has left the screen:
            // removing a query that is still on screen makes it ask for the person again (404)
            setTimeout(() => {
              qc.removeQueries({ queryKey: ["person", id] });
              invalidateTasks(qc); // their tasks are with nobody now
            }, 300);
          } catch (e) {
            toast.error((e as Error).message);
          }
        }}
      >
        <span>Their talking points are deleted and they are removed from the meetings and calls they are on. The meetings themselves, your notes and tasks stay.</span>
      </ConfirmDialog>
      {editMeeting && <EditMeetingDialog id={editMeeting} open onClose={() => setEditMeeting(null)} />}
      <div className="person-stats">
        <Stat label="Last 30 days" value={formatMinutes(p.minutes_30d)} />
        <Stat label="Last 90 days" value={formatMinutes(p.minutes_90d)} note={`${p.meetings_90d} time${p.meetings_90d === 1 ? "" : "s"}`} />
        <Stat label="Last met" value={p.last_met ? relativeTime(p.last_met) : "—"} />
        <Stat label="Next" value={p.next_meeting ? new Date(p.next_meeting).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "—"} />
        {p.avg_rating !== null && <Stat label="Value" value={`${p.avg_rating} / 5`} icon={<Star size={16} />} />}
      </div>
      <div className="person-grid">
        <div className="person-col">
        <section className="card person-card">
          <h3>Talking points for next time</h3>
          <textarea
            className="input person-points"
            ref={points.ref}
            value={points.value}
            placeholder={"- Feedback on the ADR\n- Ask about the reorg"}
            aria-label="Talking points"
            onChange={(e) => points.change(e.target.value)}
            onBlur={() => void points.flush()}
          />
        </section>
        <HandedOver person={p} />
        <section className="card person-card">
          <h3>Open follow-ups</h3>
          {p.follow_ups.length === 0 ? (
            <p className="faint">No open task mentions {p.name.split(" ")[0]}.</p>
          ) : (
            <ul className="person-list">
              {p.follow_ups.map((t) => (
                <li key={t.id}>
                  <button className="link-btn" onClick={() => ui.openTask(t.id)}>
                    {t.title}
                  </button>
                  <span className="faint"> · {t.status.replace("_", " ")}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card person-card">
          <h3>
            <ListTodo size={15} /> Open points
          </h3>
          <OpenPoints person={p.id} />
        </section>
        <section className="card person-card">
          <h3>
            <NotebookPen size={15} /> Notes that mention {p.name.split(" ")[0]}
          </h3>
          {p.notes.length === 0 ? (
            <p className="faint">
              None yet. Write <code>[[{p.name}]]</code> in a note to link it here.
            </p>
          ) : (
            <ul className="person-list">
              {p.notes.map((n) => (
                <li key={n.id}>
                  <button className="link-btn" onClick={() => ui.navigate("notes", n.id)}>
                    {n.title}
                  </button>
                  {n.linked && <span className="chip accent">linked</span>}
                  {n.snippet && <div className="conn-snip">{plainSnippet(n.snippet)}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>
        </div>
        <div className="person-col">
        <section className="card person-card">
          <h3>
            <CalendarClock size={15} /> Meetings and calls
          </h3>
          {p.meetings.length === 0 ? (
            <p className="faint">Nothing logged with {p.name.split(" ")[0]} in the last year.</p>
          ) : (
            <ul className="person-meetings">
              {p.meetings.map((m, i) => (
                <li key={m.id} className={cx(m.upcoming && "upcoming", m.skipped && "skipped", i === firstPast && i > 0 && "after-now")}>
                  <span className="pm-day">{friendlyDate(m.day)}</span>
                  <span>
                    {m.kind === "call" ? <Phone size={12} /> : <CalendarClock size={12} />} {m.title}
                    {m.upcoming && <span className="chip accent">upcoming</span>}
                    {m.skipped && <span className="chip">skipped</span>}
                  </span>
                  <span className="faint">{formatMinutes(m.minutes)}</span>
                  {m.note && <span className="pm-note">{m.note}</span>}
                  <button className="btn icon sm ghost wg-edit" aria-label={`Edit ${m.title}`} title="Edit this meeting: notes, people, time" onClick={() => setEditMeeting(m.id)}>
                    <Pencil />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        </div>
      </div>
    </div>
  );
}

/** "With Sam" (B-180): what was handed to them. Late ones first; then what was finished in the last weeks. */
function HandedOver({ person: p }: { person: PersonDetail }) {
  const ui = useUi();
  const first = p.name.split(" ")[0];
  const today = isoDay();
  const row = (t: Task) => (
    <li key={t.id}>
      <button className="link-btn" onClick={() => ui.openTask(t.id)}>
        {t.title}
      </button>
      <div className="faint with-meta">
        {(t.status === "done"
          ? [`done ${relativeTime(t.completed_at!)}`]
          : [
              t.due_date && (t.due_date < today ? `late, due ${relativeDay(t.due_date, today)}` : `due ${relativeDay(t.due_date, today)}`),
              t.with_since && `since ${friendlyDate(isoDay(new Date(t.with_since)))}`,
              `changed ${relativeTime(t.updated_at)}`,
            ]
        )
          .filter(Boolean)
          .join(" · ")}
      </div>
    </li>
  );
  return (
    <section className="card person-card" aria-label={`With ${first}`}>
      <h3>
        <UserRound size={15} /> With {first}
      </h3>
      {p.handed.length === 0 ? (
        <details className="with-how">
          <summary>Nothing is with {first}</summary>
          <p className="faint">Hand a task over with “With…” on its card, or with:{p.name.replace(/\s+/g, "_")} in quick capture.</p>
        </details>
      ) : (
        <ul className="person-list">{p.handed.map(row)}</ul>
      )}
      {p.handed_done.length > 0 && (
        <details className="with-done">
          <summary>Done in the last four weeks · {p.handed_done.length}</summary>
          <ul className="person-list">{p.handed_done.map(row)}</ul>
        </details>
      )}
    </section>
  );
}

/** A note excerpt without the Markdown marks (**bold**, # headings, - bullets, [[links]]). */
function plainSnippet(s: string): string {
  return s
    .replace(/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_m, a: string, b?: string) => b ?? a)
    .replace(/[*_`]+/g, "")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/(^|\s)[-*]\s+(\[[ x]\]\s+)?/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function Stat({ label, value, note, icon }: { label: string; value: string; note?: string; icon?: React.ReactNode }) {
  return (
    <div className="person-stat">
      <span className="faint">{label}</span>
      <strong>
        {icon} {value} {note && <small>{note}</small>}
      </strong>
    </div>
  );
}



/** A project's meetings and the people met in them (B-179). Nothing is shown when there is none. */
import { NotebookPen, Phone, Repeat, Users } from "lucide-react";
import { useState } from "react";
import type { ProjectPage } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { clockTime, isoDay, relativeDay } from "../../lib/util";
import { EditMeetingDialog } from "../MeetingDialogs";
import { PrepareButton } from "../prepare/PrepareButton";

type PageMeeting = ProjectPage["meetings_next"][number];

export function Meetings({ next, last }: { next: PageMeeting[]; last: PageMeeting[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  if (!next.length && !last.length) return null;
  return (
    <section className="card pp-card" aria-label="Meetings">
      <header>
        <h2>Meetings</h2>
      </header>
      {(
        [
          ["Next", next],
          ["Last", last],
        ] as const
      ).map(
        ([title, list]) =>
          list.length > 0 && (
            <div key={title} className="pp-group" role="group" aria-label={`${title} meetings`}>
              <h3>{title}</h3>
              <ul className="pp-meetings">
                {list.map((m) => (
                  <Meeting key={m.id} m={m} onOpen={() => setEditing(m.id)} />
                ))}
              </ul>
            </div>
          ),
      )}
      <EditMeetingDialog id={editing ?? ""} open={!!editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function Meeting({ m, onOpen }: { m: PageMeeting; onOpen: () => void }) {
  const ui = useUi();
  const Icon = m.kind === "call" ? Phone : m.series ? Repeat : Users;
  const when = `${relativeDay(isoDay(new Date(m.start_at)))}${m.all_day ? "" : ` ${clockTime(m.start_at)}`}`;
  return (
    <li>
      <div className="pp-meeting">
        <button type="button" className="pp-row" onClick={onOpen}>
          <span className="pp-row-icon">
            <Icon aria-hidden />
          </span>
          <span className="pp-row-title">{m.title}</span>
          <span className="pp-row-sub">{when}</span>
        </button>
        <PrepareButton m={m} />
        {m.note_id && (
          <button type="button" className="btn icon sm ghost" aria-label={`Open note: ${m.title}`} title="Open the note" onClick={() => ui.navigate("notes", m.note_id!)}>
            <NotebookPen />
          </button>
        )}
      </div>
      {m.open_points.length > 0 && (
        <ul className="pp-points" aria-label={`Open points of ${m.title}`}>
          {m.open_points.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
          {m.open_total > m.open_points.length && <li className="faint">{m.open_total - m.open_points.length} more in the note</li>}
        </ul>
      )}
    </li>
  );
}

export function People({ people, total }: { people: ProjectPage["people"]; total: number }) {
  const ui = useUi();
  if (!people.length) return null;
  return (
    <section className="card pp-card pp-who" aria-label="People">
      <header>
        <h2>People</h2>
        <span className="faint">{total}</span>
      </header>
      <div className="pp-people">
        {people.map((p) => (
          <button
            type="button"
            key={p.id}
            className="filter-chip"
            title={`${p.meetings} ${p.meetings === 1 ? "meeting" : "meetings"} of this project, the last ${relativeDay(isoDay(new Date(p.last_at)))}`}
            onClick={() => ui.navigate("people", p.id)}
          >
            {p.name}
          </button>
        ))}
        {total > people.length && <span className="faint">and {total - people.length} more</span>}
      </div>
    </section>
  );
}

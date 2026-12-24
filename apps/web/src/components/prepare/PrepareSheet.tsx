/**
 * The preparation sheet (B-180): what matters before a one-to-one or a team meeting. Read in one call; every line opens
 * its source, a line can be left out, and "Put into the note" writes the chosen ones into the meeting's own note.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Calendar, Copy, FileText, LayoutDashboard, ListTodo, Lock, NotebookPen, Plus, Rocket, Trash2, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { dialogueArg, openNewDialogue } from "../../lib/dialogues";
import { randomId } from "../../lib/noteSaver";
import type { SheetOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { errorStatus } from "../../lib/fieldSaver";
import { changeKept, takeUnsaved } from "../../lib/keptFields";
import { onLockSignal } from "../../lib/lockSignal";
import { boxLines, tooMuch, typedCount, withBack, without } from "../../lib/ownLines";
import { openProject } from "../../lib/projects";
import { closePrepare, openPrepare, type PrepareOf, usePreparing } from "../../lib/prepareStore";
import { tryUndo } from "../../lib/tryUndo";
import { useUi } from "../../lib/ui-store";
import { hasUnsavedText } from "../../lib/unsavedNote";
import { useKeptField } from "../../lib/useKeptField";
import { cx, friendlyDate, isoDay, relativeDay } from "../../lib/util";
import { fieldCaret, insertWords } from "../../lib/voice/fields";
import { EditMeetingDialog } from "../MeetingDialogs";
import { Sheet } from "../primitives";
import { SheetSuggest } from "../suggest/SheetSuggest";
import { useVoiceTarget } from "../Speak";
import "../../styles/prepare.css";

type Line = SheetOut["sections"][number]["lines"][number];

const ICON = { task: ListTodo, note: FileText, board: LayoutDashboard, meeting: Calendar, project: Rocket, person: UserRound };
const OPENS = { task: "task", note: "note", board: "board", meeting: "meeting", project: "project", person: "person" };

/**
 * What was left out or put back, per sheet: still so when the sheet is opened again to look something up. Not kept
 * longer. Without a choice every line goes in but the title of a locked note or board.
 */
const chosenBefore = new Map<string, Map<string, boolean>>();

export function PrepareSheet() {
  const of = usePreparing();
  return (
    <Sheet open={of !== null} onClose={closePrepare} label="Prepare">
      {of && <Body key={JSON.stringify(of)} of={of} />}
    </Sheet>
  );
}

function Body({ of }: { of: PrepareOf }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["prepare", of], queryFn: () => api.prepareSheet(of), staleTime: 0, refetchOnMount: "always", retry: false });
  // a note locked meanwhile: read again, so that nothing of it stays on screen
  useEffect(() => onLockSignal(() => void qc.invalidateQueries({ queryKey: ["prepare"] })), [qc]);
  return (
    <>
      <div className="sheet-head prep-head">
        <div className="prep-title">
          <span className="faint">{data?.kind === "team" ? "Prepare the team meeting" : "Prepare"}</span>
          <h2>{data?.title ?? " "}</h2>
          {data && <span className="faint">{[data.people.map((p) => p.name).join(", "), data.day && friendlyDate(data.day)].filter(Boolean).join(" · ")}</span>}
          {data && <AsDialogue sheet={data} />}
        </div>
        <button className="btn icon ghost" aria-label="Close" onClick={closePrepare}>
          <X />
        </button>
      </div>
      {error ? <div className="sheet-body faint">{errorText(error)}</div> : !data ? <div className="sheet-body faint">Loading…</div> : <Content sheet={data} of={of} />}
    </>
  );
}

/** This meeting is a review or a development dialogue (B-180): it gets an occasion of its own, once. */
function AsDialogue({ sheet }: { sheet: SheetOut }) {
  const ui = useUi();
  const qc = useQueryClient();
  const making = useRef(false);
  const make = async () => {
    if (making.current) return;
    const person = sheet.kind === "one" ? (sheet.people[0]?.id ?? null) : null;
    if (!sheet.meeting_id) {
      closePrepare();
      openNewDialogue({ person_id: person });
      return;
    }
    making.current = true;
    try {
      const made = await api.createDialogue({ id: randomId(), title: sheet.title, day: sheet.day ?? isoDay(), person_id: person, meeting_id: sheet.meeting_id });
      void qc.invalidateQueries({ queryKey: ["dialogues"] });
      closePrepare();
      ui.navigate("reviews", dialogueArg(made.id));
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      making.current = false;
    }
  };
  return (
    <button type="button" className="link-btn prep-dialogue" onClick={() => void make()}>
      This is a review or dialogue
    </button>
  );
}

function Content({ sheet, of }: { sheet: SheetOut; of: PrepareOf }) {
  const ui = useUi();
  const qc = useQueryClient();
  const [choice, setChoice] = useState<Map<string, boolean>>(() => chosenBefore.get(sheet.draft_key) ?? new Map());
  const [meeting, setMeeting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  // somebody added elsewhere while the box is being typed in: it changes only once it is left, so that the rest of a
  // line is not typed into the box of other people
  const [typingIn, setTypingIn] = useState<string | null>(null);
  const meetingOf = (key: string) => (key.startsWith("meeting:") ? key.split(":")[1] : undefined);
  const held = !!typingIn && typingIn !== sheet.draft_key && sheet.note.state !== "locked" && !!meetingOf(typingIn) && meetingOf(typingIn) === meetingOf(sheet.draft_key);
  const boxKey = held ? typingIn : sheet.draft_key;
  const texts = useRef(new Map<string, string>()); // of each box, as last read
  if (!held) texts.current.set(boxKey, sheet.own);
  const server = texts.current.get(boxKey) ?? sheet.own;
  // a meeting whose note is locked: what is typed for it is kept nowhere in the open, this browser included
  const own = useKeptField("prepare.lines", boxKey, server, { secret: sheet.note.state === "locked" });
  const box = useRef<HTMLTextAreaElement | null>(null);
  const speak = useVoiceTarget({
    owns: (el) => el === box.current,
    caret: () => (box.current ? fieldCaret(box.current) : null),
    place: { key: `prepare:${boxKey}` },
    insert: (heard) => !!box.current && insertWords(box.current, heard),
  });

  // a choice holds for the line as it was then: one since taken out of the note starts left out again
  const at = (l: Line) => (l.gone ? `gone:${l.key}` : l.key);
  const isOut = (l: Line) => choice.get(at(l)) ?? (l.gone || l.tag === "locked");
  const leave = (l: Line) => {
    const next = new Map(choice).set(at(l), !isOut(l));
    chosenBefore.set(sheet.draft_key, next);
    setChoice(next);
  };
  const open = async (line: Line) => {
    if (line.kind === "task") return ui.openTask(line.id); // over the sheet, which stays as it is
    if (line.kind === "meeting") return setMeeting(line.id);
    await own.flush();
    closePrepare();
    if (line.kind === "note") ui.navigate("notes", line.id);
    else if (line.kind === "board") ui.navigate("boards", line.id);
    else if (line.kind === "person") ui.navigate("people", line.id);
    else openProject(line.id);
  };

  const note = sheet.note;
  const noBox = note.state === "locked"; // the meeting's note is locked: nothing to type into here
  const chosen = sheet.sections.flatMap((s) => s.lines).filter((l) => !isOut(l));
  const lines = boxLines(own.value);
  const saved = boxLines(server);
  const count = chosen.length + typedCount(own.value);
  const over = noBox ? undefined : tooMuch(own.value);
  const change = (next: (now: string) => string) => changeKept("prepare.lines", boxKey, server, next);
  const again = () => void qc.invalidateQueries({ queryKey: ["prepare"] });
  // deleted by the owner: the only other way a line leaves
  const removeOwn = (line: string) => {
    change((now) => without(now, [line]));
    toast("Line removed", { action: { label: "Undo", onClick: () => change((now) => withBack(now, [line])) } });
  };
  const removeNoted = async (line: Line) => {
    const key = line.box;
    try {
      await api.changePrepareLine({ key, remove: line.text });
      again();
      toast("Line removed", { action: { label: "Undo", onClick: () => tryUndo(() => api.changePrepareLine({ key, add: line.text }).then(again)) } });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  // opened from the person, and the meeting's note was locked meanwhile: what was typed and could not be kept with the
  // meeting goes into the box kept with the person, which leads into the separate note
  const keptAt = useRef(sheet.draft_key);
  useEffect(() => {
    const from = keptAt.current;
    keptAt.current = sheet.draft_key;
    if (from === sheet.draft_key || !sheet.note.apart) return;
    const lines = takeUnsaved("prepare.lines", from);
    if (lines.length) changeKept("prepare.lines", sheet.draft_key, sheet.own, (now) => withBack(now, lines));
  }, [sheet.draft_key, sheet.note.apart, sheet.own]);

  const put = async (deleted?: "restore" | "new") => {
    if (working.current) return; // a double click writes once
    if (held) {
      // a browser that leaves the focus in the box on a click: these lines were typed for other people
      void own.flush();
      box.current?.blur();
      setTypingIn(null);
      return void toast("Who is on this meeting has changed", { description: "Nothing was added. Look at the sheet again." });
    }
    working.current = true;
    setBusy(true);
    try {
      await own.flush();
      if (note.id && hasUnsavedText(note.id)) return void toast.error("The note has text that is not saved yet", { description: "Nothing was added. Try again in a moment." });
      const made = await api.putPrepared({
        ...("meetingId" in of ? { meeting_id: of.meetingId } : { person_id: of.personId }),
        keys: chosen.map((l) => l.key),
        lines,
        again: chosen.filter((l) => l.gone).map((l) => l.key),
        deleted,
      });
      // added back by hand this once: taken out again, it does not come back by itself
      const kept = new Map([...choice].filter(([k]) => !k.startsWith("gone:")));
      chosenBefore.set(sheet.draft_key, kept);
      setChoice(kept);
      const fresh = () => {
        qc.removeQueries({ queryKey: ["note", made.id] });
        for (const k of ["notes", "note-titles", "open-points", "meetings", "today", "week", "prepare", "project-page"]) void qc.invalidateQueries({ queryKey: [k] });
      };
      // only the lines the server found in the note leave the box; what was typed meanwhile stays
      if (made.there.length) change((now) => without(now, made.there));
      fresh();
      const show = {
        label: "Open",
        onClick: () => {
          closePrepare();
          ui.navigate("notes", made.id);
        },
      };
      if (!made.added || made.undo === null) return void toast.success(made.added || !note.id ? `Prepared “${made.title}”` : `“${made.title}” is up to date`, { action: show });
      const version = made.undo;
      const undo = async () => {
        if (hasUnsavedText(made.id)) return void toast.error("The note has text that is not saved yet", { description: "Nothing was taken back." });
        const takeBack = () => change((now) => withBack(now, [...made.there, ...made.cleared]));
        try {
          await api.undoPrepared({ note_id: made.id, rev: made.rev, version });
        } catch (e) {
          // no clear answer: it may have been taken back, so the lines come back to the box in any case
          if ((errorStatus(e) ?? 500) >= 500) takeBack();
          throw e;
        }
        takeBack();
        fresh();
      };
      toast.success(`Added to “${made.title}”`, { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(() => undo()) }, cancel: show });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <div className="sheet-body prep-body">
        <SheetSuggest
          of={"meetingId" in of ? { meeting_id: of.meetingId } : { person_id: of.personId }}
          box={sheet.draft_key}
          keys={chosen.filter((l) => l.tag !== "locked").map((l) => l.key)}
          count={chosen.filter((l) => l.tag !== "locked").length + (noBox ? 0 : lines.length)}
          onSheet={new Set(sheet.sections.flatMap((x) => x.lines.map((l) => l.key)))}
          flush={own.flush}
          add={
            noBox
              ? null
              : (text) => {
                  change((now) => withBack(now, [text]));
                  toast("Added to your own lines");
                }
          }
        />
        {sheet.sections.map((s) => {
          if (!s.lines.length && s.key === "say") return null; // the box below is "To say"
          return (
            <section key={s.key} className="prep-section" aria-label={s.title}>
              <h3>
                {s.title}
                {s.key === "last" && sheet.last_day && <span className="faint">{friendlyDate(sheet.last_day)}</span>}
              </h3>
              {s.lines.length === 0 ? (
                <p className="faint prep-none">{s.key === "last" ? "No earlier meeting on record." : "Nothing on record."}</p>
              ) : (
                <ul>
                  {s.lines.map((l) => (
                    <SheetLine key={l.key} line={l} named={sheet.kind === "team" && s.key.startsWith("project:")} out={isOut(l)} onOpen={() => void open(l)} onLeave={() => leave(l)} onRemove={s.key === "waiting" ? () => void removeNoted(l) : undefined} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        {sheet.stood.filter((s) => s.key !== boxKey).map((s) => (
          <Stood
            key={s.key}
            stood={s}
            use={
              noBox
                ? undefined
                : async () => {
                    await own.flush();
                    await api.bringPrepareLines({ source: s.key, key: sheet.draft_key });
                    again();
                  }
            }
            again={again}
          />
        ))}
        {sheet.elsewhere.map((e) => (
          <p key={e.meeting_id} className="prep-none prep-elsewhere">
            {e.lines === 1 ? "1 line" : `${e.lines} lines`} from {friendlyDate(e.day)} {e.lines === 1 ? "is" : "are"} kept with that meeting.{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                void own.flush();
                openPrepare({ meetingId: e.meeting_id });
              }}
            >
              Open it
            </button>
          </p>
        ))}
        {noBox ? (
          <section className="prep-section" aria-label="Of your own">
            <h3>To say</h3>
            <p className="prep-none">This meeting’s note is locked. Write there directly.</p>
            <button
              type="button"
              className="btn sm prep-write"
              onClick={() => {
                closePrepare();
                ui.navigate("notes", note.id!);
              }}
            >
              <FileText /> Open the note
            </button>
            {lines.length > 0 && (
              <ul>
                {lines.map((l, i) => (
                  <li key={`${i}:${l}`} className="prep-line prep-kept">
                    <span>
                      <span className="prep-text">{l}</span>
                      <span className="faint prep-sub">{saved.includes(l) ? "Not locked" : "This note is locked now. Not saved."}</span>
                    </span>
                    <button type="button" className="btn icon sm ghost" aria-label={`Copy: ${l}`} title="Copy" onClick={() => void navigator.clipboard.writeText(l).then(() => toast.success("Copied"), () => toast.error("Could not copy"))}>
                      <Copy />
                    </button>
                    <button type="button" className="btn icon sm ghost" aria-label={`Remove: ${l}`} title="Remove" onClick={() => removeOwn(l)}>
                      <Trash2 />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : (
          <section className="prep-section" aria-label="Of your own">
            <h3>
              {sheet.sections.some((s) => s.key === "say" && s.lines.length) ? "And of your own" : "To say"}
              {speak.button}
            </h3>
            <textarea
              ref={(el) => {
                box.current = el;
                own.ref(el);
              }}
              className="input prep-own"
              rows={3}
              aria-label="Your own lines"
              placeholder="One line each. Kept here until they are in the note."
              value={own.value}
              onChange={(e) => own.change(e.target.value)}
              onFocus={() => setTypingIn(boxKey)}
              onBlur={(e) => {
                void own.flush();
                // (the window losing the focus is not leaving the field)
                if (document.activeElement !== e.currentTarget) setTypingIn(null);
              }}
              aria-describedby={over ? "prep-over" : undefined}
            />
            {over && (
              <p id="prep-over" className="prep-over" role="status">
                {over}
              </p>
            )}
          </section>
        )}
      </div>
      <div className="sheet-foot prep-foot">
        <span className="prep-where">
          {note.apart ? (
            <>
              <Lock size={14} aria-hidden /> This meeting’s note is locked: this goes into a separate, open note.
            </>
          ) : note.state === "locked" ? (
            <>
              <Lock size={14} aria-hidden /> “{note.title}” is locked: nothing can be written into it.
            </>
          ) : note.state === "trash" ? (
            "The meeting’s note is in the trash."
          ) : note.id ? (
            `Adds to “${note.title}”`
          ) : (
            "Makes the note"
          )}
        </span>
        {note.state === "trash" ? (
          <>
            <button className="btn" disabled={busy || !count} onClick={() => void put("new")}>
              <Plus /> Make a new one
            </button>
            <button className="btn primary" disabled={busy || !count} onClick={() => void put("restore")}>
              Restore it and add
            </button>
          </>
        ) : (
          <button className="btn primary" disabled={busy || !count || noBox || !!over} onClick={() => void put()}>
            <NotebookPen /> Put into the note
          </button>
        )}
      </div>
      <EditMeetingDialog id={meeting ?? ""} open={!!meeting} onClose={() => setMeeting(null)} />
    </>
  );
}

/** Lines of this meeting typed when it had other people: the words only when asked for, never chosen by themselves. */
function Stood({ stood, use, again }: { stood: SheetOut["stood"][number]; use?: () => Promise<void>; again: () => void }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const run = async (what: () => Promise<unknown>) => {
    try {
      await what();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const { names } = stood;
  const title = `Noted when this was ${names.length === 1 ? `only with ${names[0]}` : names.length ? `with ${names.join(", ")}` : "with nobody listed"}`;
  const remove = (gone: string[]) =>
    run(async () => {
      for (const line of gone) await api.changePrepareLine({ key: stood.key, remove: line });
      again();
      const back = async () => {
        for (const line of gone) await api.changePrepareLine({ key: stood.key, add: line });
        again();
      };
      toast(gone.length === 1 ? "Line deleted" : "Lines deleted", { action: { label: "Undo", onClick: () => tryUndo(back) } });
    });
  return (
    <section className="prep-section" aria-label={title}>
      <h3>{title}</h3>
      {lines === null ? (
        <button type="button" className="btn sm prep-write" onClick={() => void run(async () => setLines(boxLines((await api.prepareLines(stood.key)).text)))}>
          Show {stood.lines === 1 ? "the line" : `the ${stood.lines} lines`}
        </button>
      ) : (
        <>
          <ul>
            {lines.map((l, i) => (
              <li key={`${i}:${l}`} className="prep-line prep-kept">
                <span>
                  <span className="prep-text">{l}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="prep-apart">
            <button type="button" className="btn sm" onClick={() => void navigator.clipboard.writeText(lines.join("\n")).then(() => toast.success("Copied"), () => toast.error("Could not copy"))}>
              <Copy /> Copy
            </button>
            {use && (
              <button type="button" className="btn sm" onClick={() => void run(use)}>
                <Plus /> Use here
              </button>
            )}
            <button type="button" className="btn sm" onClick={() => void remove(lines)}>
              <Trash2 /> Delete
            </button>
          </div>
        </>
      )}
    </section>
  );
}

const TAG: Record<string, string> = { naming: "names them", point: "open point", agreed: "agreed", box: "meeting notes", locked: "locked", next: "next step", talking: "talking point", changed: "changed", blocked: "blocked" };

/** What is known about a line, in words. A late date is said, not coloured. */
/** `named`: in a project's part, where the line says whose it is. */
function about(l: Line, named: boolean): string {
  const today = isoDay();
  const said: string[] = [];
  if (l.tag === "own") said.push(l.since ? `from ${friendlyDate(isoDay(new Date(l.since)))}` : "your own line");
  else if (l.tag === "handed") said.push(`with ${l.who}${l.since ? ` since ${friendlyDate(isoDay(new Date(l.since)))}` : ""}`);
  else if (l.tag === "done") said.push(`done ${l.done_at ? friendlyDate(isoDay(new Date(l.done_at))) : ""}`.trim());
  else if (TAG[l.tag]) said.push(TAG[l.tag]!);
  if (l.gone) said.push("was in the note");
  if (l.due && !l.done_at) said.push(l.due < today ? `late, due ${relativeDay(l.due, today)}` : `due ${relativeDay(l.due, today)}`);
  if (named && l.who && l.tag !== "handed") said.push(l.who);
  return said.join(" · ");
}

function SheetLine({ line, named, out, onOpen, onLeave, onRemove }: { line: Line; named: boolean; out: boolean; onOpen: () => void; onLeave: () => void; onRemove?: () => void }) {
  const Icon = line.tag === "locked" ? Lock : ICON[line.kind];
  const sub = about(line, named);
  return (
    <li className={cx("prep-line", out && "out")}>
      <button type="button" className="prep-open" onClick={onOpen} title={`Open the ${OPENS[line.kind]}`}>
        <Icon aria-hidden />
        <span>
          <span className="prep-text">{line.text}</span>
          {sub && <span className="faint prep-sub">{sub}</span>}
        </span>
      </button>
      <button type="button" className="btn icon sm ghost prep-leave" aria-pressed={out} aria-label={`${out ? "Put back" : "Leave out"}: ${line.text}`} title={out ? (line.gone ? "Add it to the note" : "Put it back") : "Leave it out of this note"} onClick={onLeave}>
        {out ? <Plus /> : <X />}
      </button>
      {onRemove && (
        <button type="button" className="btn icon sm ghost prep-leave" aria-label={`Remove: ${line.text}`} title="Delete this line" onClick={onRemove}>
          <Trash2 />
        </button>
      )}
    </li>
  );
}

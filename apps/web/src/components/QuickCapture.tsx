import { keyHint, pressed } from "../lib/keymap";
import { deletedSince } from "../lib/quickAdd";
import { saveInTurn, useGiveBack } from "../lib/saveInTurn";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { AlarmClock, AlertTriangle, AudioLines, CalendarClock, CalendarPlus, CheckCircle2, Repeat, Clock, Flag, FolderKanban, Hash, Lightbulb, Loader2, NotebookPen, Phone, Sparkles, SquareCheck, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { randomId } from "../lib/noteSaver";
import { keep, notSent } from "../lib/captureKept";
import { invalidateTasks, invalidateTime, usePeople } from "../lib/queries";
import type { CapturePreview } from "../lib/types";
import { clockTime, formatMinutes, isoDay, relativeDay } from "../lib/util";
import { MOD } from "../lib/platform";
import { imageFiles } from "../lib/noteImages";
import { offerPictures } from "../lib/pictureTarget";
import { Dialog, Kbd } from "./primitives";
import "../styles/planning.css";
import "../styles/prepare.css";
import { isNoteLine, whereText } from "../lib/noteLine";
import { ARRIVED_TEXT, openNoteAction, handedTo, hidden, holdRefused, type Line, lockedSince, letGo, linesWaiting, newLine, offer, openBox, sendLine, undoLine } from "../lib/lineQueue";
import { onLockSignal } from "../lib/lockSignal";
import { useUi } from "../lib/ui-store";
import { useVoiceTarget } from "./Speak";
import { startVoiceNote } from "../lib/voice/note";
import { compose, readSpoken } from "../lib/voice/spokenDates";
import { SpokenChips } from "./SpokenChips";
import { fieldCaret, insertWords } from "../lib/voice/fields";
import { drop, spokenFor } from "../lib/voice/controller";
import { requestUnlock } from "../lib/lock";
import { NoteLinePreview, useNoteLine } from "./NoteLineCapture";
import { errorText } from "../lib/errors";

interface Speech {
  said: string[];
  removed: string[];
  chosen: Record<string, string>;
}
const NO_SPEECH: Speech = { said: [], removed: [], chosen: {} };

/** "Discard" is for what was said too. */
const discardSpoken = () => {
  const said = spokenFor("capture");
  if (said) drop(said);
};

export function QuickCapture({ open, initial, onClose }: { open: boolean; initial?: string; onClose: () => void }) {
  // Escape or a click outside must not throw typed text away: ask first (a second Escape or click discards).
  const draft = useRef("");
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!open) {
      draft.current = "";
      setAsking(false);
    }
  }, [open]);
  const guardedClose = () => {
    if (draft.current.trim() && !asking) return setAsking(true);
    if (asking) discardSpoken();
    onClose();
  };
  return (
    <Dialog open={open} onClose={guardedClose} label="Quick capture" width={680}>
      {open && <CaptureBody open={open} initial={initial} onClose={onClose} onDraft={(t) => {
        draft.current = t;
      }} asking={asking} onKeep={() => setAsking(false)} />}
    </Dialog>
  );
}

function CaptureBody({ open, initial, onClose, onDraft, asking, onKeep }: { open: boolean; initial?: string; onClose: () => void; onDraft: (text: string) => void; asking: boolean; onKeep: () => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const [text, setText] = useState(initial ?? "");
  // The syntax help starts open on a desktop and folded on a phone, where it would fill the dialog.
  const [syntaxOpen, setSyntaxOpen] = useState(() => !window.matchMedia?.("(max-width: 480px)")?.matches);
  const bodyRef = useRef<HTMLDivElement>(null);
  const speak = useVoiceTarget({
    scope: () => bodyRef.current,
    owns: (el) => el === ref.current,
    caret: () => (ref.current ? fieldCaret(ref.current) : null),
    place: { key: "capture", show: () => ui.openCapture() },
    insert: (heard) => {
      const done = !!ref.current && insertWords(ref.current, heard);
      if (done) setSpeech((s) => ({ ...s, said: [...s.said, heard] }));
      return done;
    },
  });
  /** What came by voice into this line, and what was answered about its reading. */
  const [speech, setSpeech] = useState<Speech>(NO_SPEECH);
  const speaking = useRef(false);
  speaking.current = speak.busy; // said, and not in the box yet: it stays open
  useEffect(() => {
    onDraft(text || (speak.busy ? "…" : "")); // words not yet accepted are not thrown away unasked
  }, [text, speak.busy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // "Keep editing" is the default: a habitual Enter must not throw the draft away.
    if (asking) keepBtn.current?.focus();
    else ref.current?.focus();
  }, [asking]);
  const keepBtn = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<CapturePreview | null>(null);
  const [log, setLog] = useState<{ id: number; text: string }[]>([]);
  const ref = useRef<HTMLInputElement>(null);
  const { data: ai } = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, staleTime: 60_000 });
  const [before, setBefore] = useState<string | null>(null); // your words, kept while an AI line is shown
  const [aiWarning, setAiWarning] = useState<string | null>(null);
  const [understanding, setUnderstanding] = useState(false);

  const line = useNoteLine(text); // "log: …" or ">Note: …": a line for a note
  // dates said aloud; the box keeps the words, `asSent` is what is read and saved
  const { data: people = [] } = usePeople();
  const readings = before === null && !line.on ? readSpoken(text, speech.said, new Date(), people.map((p) => p.name)).filter((r) => !speech.removed.includes(r.id)) : [];
  const asSent = compose(text, readings, new Set(), speech.chosen);
  const [fromSpeech, setFromSpeech] = useState(false); // a line given back that was written from spoken words

  const understand = async () => {
    if (!ai?.enabled || line.on || text.trim().length < 3 || understanding) return;
    setUnderstanding(true);
    try {
      // a handover that was said goes along as its token, which the rewrite keeps as it is
      const r = await api.captureAi(compose(text, readings.filter((x) => x.kind === "with"), new Set(), speech.chosen));
      setFromSpeech(false);
      setBefore(text);
      setAiWarning(r.warning ?? null);
      setText(r.line);
      ref.current?.focus();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setUnderstanding(false);
    }
  };

  useEffect(() => ref.current?.focus(), []);

  // Live, server-side parse preview (same deterministic parser that saves).
  useEffect(() => {
    if (!text.trim() || line.on) {
      setPreview(null);
      return;
    }
    const t = setTimeout(() => {
      api.capturePreview(asSent).then(setPreview).catch(() => setPreview(null));
    }, 90);
    return () => clearTimeout(t);
  }, [asSent]); // eslint-disable-line react-hooks/exhaustive-deps

  const giveBack = useGiveBack(text, setText);
  const boxNow = useRef(text);
  boxNow.current = text;
  const mounted = useRef(true);
  const openNow = useRef(open);
  openNow.current = open;
  const held = useRef<Line | null>(null); // the line in this box that was sent before, with its key
  const original = useRef<Line | null>(null); // that line as the box was given it: typed back, it keeps its key
  const take = (l: Line) => {
    held.current = original.current = l;
  };
  // the lock closed: words for a locked note leave the box, and wait in a message
  const hideNow = useRef(() => {});
  hideNow.current = () => {
    const value = boxNow.current;
    const gone = lockedSince(held.current?.note_id) || (line.on && lockedSince(line.current?.note_id));
    if (!value || !(held.current?.secret || gone || (line.on && line.current?.locked))) return;
    const away = held.current?.text === value ? held.current : newLine(value);
    away.secret = true;
    held.current = original.current = null;
    holdRefused(away);
    boxNow.current = "";
    setText("");
    hidden(away, () => {
      if (mounted.current && openNow.current && !boxNow.current) {
        boxNow.current = away.text;
        take(away);
        setText(away.text);
      } else offer(away, `Not added: “${away.text.slice(0, 200)}”`, () => ui.openCapture(away.text));
    });
  };
  useEffect(() => onLockSignal((s) => void (s.type === "lock-closed" && hideNow.current())), []);
  const release = () => {
    if (held.current) letGo(held.current);
    held.current = null;
  };
  useEffect(() => {
    if (!open) release(); // discarded
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    mounted.current = true;
    const back = handedTo(initial ?? "");
    if (back) {
      take(back);
      setFromSpeech(!!back.spoken);
      setBefore(back.own ?? null);
    }
    const close = openBox((l) => {
      if (!mounted.current || !openNow.current || boxNow.current) return false;
      boxNow.current = l.text;
      take(l);
      holdRefused(l);
      setText(l.text);
      setFromSpeech(!!l.spoken);
      setBefore(l.own ?? null);
      return true;
    }, (key, why) => {
      // another window (or the Lock button) dealt with the line this box holds
      const was = held.current;
      if (was?.key !== key) return false;
      held.current = original.current = null; // discarded: what the box says stays, as an ordinary unsent text
      if (why !== "discarded" && boxNow.current === was.text) {
        boxNow.current = "";
        setText("");
      }
      return true;
    }, () => hideNow.current());
    return () => {
      mounted.current = false;
      close();
      release();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submitLine = (keepOpen: boolean) => {
    const typed = text;
    // the preview says it cannot be sent as it is: the box keeps it
    if (line.current && line.current.status !== "ready") {
      if (line.current.status === "locked") void requestUnlock().then(() => ref.current?.focus());
      return;
    }
    const ask = line.ask(typed);
    const seen = line.seen;
    // a refused line sent again keeps its key; words typed anew are a new line
    const sent = held.current?.text === typed ? held.current : newLine(typed);
    if (held.current && held.current !== sent) letGo(held.current);
    held.current = original.current = null;
    // the box clears at once, so the next line can be typed; this one is asked about and written in turn
    boxNow.current = "";
    setText("");
    sendLine({
      qc,
      line: sent,
      ask,
      seen,
      reopen: () => ui.openCapture(typed),
      done: (added, plan) => {
        const [title, under] = whereText(plan);
        // told again about an earlier send: where it is comes from the answer, not from today's preview
        const where = added.repeated
          ? [added.title, added.line ? (added.heading ? `heading “${added.heading}”` : "the whole note") : ""].filter(Boolean).join(" · ")
          : `${title!.replace(" (new)", "")} · ${under}`;
        const head = added.repeated ? ARRIVED_TEXT : "Line added";
        if (keepOpen) setLog((l) => [{ id: Date.now() + Math.random(), text: `${head} · ${where}` }, ...l].slice(0, 4));
        const undo = added.line ? { label: "Undo", onClick: () => undoLine(qc, added) } : undefined;
        // told that it was there already: the note can be opened from here
        const buttons = added.repeated ? { action: openNoteAction(added.note.id), cancel: undo } : { action: undo };
        toast.success(head, { description: where, duration: 8000, ...buttons });
        // the box stays while another line is on its way, so that a refused one has a place to come back to
        if (!keepOpen && !boxNow.current && !speaking.current && !linesWaiting() && openNow.current) onClose();
      },
    });
  };
  const submit = (keepOpen: boolean) => {
    if (!text.trim()) return;
    if (line.on) return submitLine(keepOpen);
    const typed = text;
    const kept = before; // your own words, when your local AI rewrote the line
    const sent = asSent;
    const said = speech;
    // the box clears at once, so the next line can be typed and entered while this one is still being saved
    setText("");
    setBefore(null);
    setAiWarning(null);
    setSpeech(NO_SPEECH);
    const putBack = giveBack(typed);
    // sent again as it was (a try whose answer was lost) it keeps its key, and is not made twice
    const was = held.current;
    // the words as they were said stay with what is made, when the line was written differently from them
    const own = sent !== typed ? typed : kept;
    const spoken = sent !== typed || (kept !== null && fromSpeech);
    const sending: Line = was && was.text === sent && (was.own ?? null) === own ? was : { text: sent, own, key: randomId(), ...(spoken ? { spoken } : {}) };
    if (was && was !== sending) letGo(was);
    held.current = original.current = null;
    keep(Object.assign(sending, { refused: false }));
    void saveInTurn({
      lane: "capture",
      text: typed,
      putBack: () => putBack() && (setBefore(kept), setSpeech(said), take(sending), true),
      save: async () => {
        const send = (k: string) => api.capture(sending.text, { ...(own ? { original: own } : {}), client_key: k });
        const r = await send(sending.key).catch((e: unknown) => {
          const again = () => void send(randomId()).then(() => (invalidateTasks(qc), invalidateTime(qc), qc.invalidateQueries({ queryKey: ["notes"] })), (err: unknown) => toast.error(errorText(err)));
          if (deletedSince(e, sending.text, again)) return null;
          notSent(sending, e);
          throw e;
        });
        letGo(sending);
        if (!r) return; // your own words are kept with what is created
        const label = r.series
          ? `Recurring meeting added · ${r.series.title} · ${r.series.cadence}`
          : r.meeting && r.kind === "meeting"
            ? `Meeting added · ${r.meeting.title} · ${relativeDay(isoDay(new Date(r.meeting.start_at)))} ${clockTime(r.meeting.start_at)} · ${formatMinutes(r.meeting.duration_minutes)}`
            : r.meeting
          ? `Call logged · ${r.meeting.people.join(", ") || r.meeting.title} · ${formatMinutes(r.meeting.duration_minutes)}`
          : r.task
            ? `${r.task.title} → ${r.task.scheduled_date ? relativeDay(r.task.scheduled_date) : "Backlog"}`
            : `${r.kind === "idea" ? "Idea" : "Note"} saved`;
        if (r.meeting || r.series) invalidateTime(qc);
        // say which task a warning is about, and start it with a capital
        r.warnings.forEach((w) => {
          const sentence = w.charAt(0).toUpperCase() + w.slice(1);
          toast.warning(r.task ? `“${r.task.title}”: ${sentence}` : sentence);
        });
        invalidateTasks(qc);
        void qc.invalidateQueries({ queryKey: ["notes"] });
        if (keepOpen) setLog((l) => [{ id: Date.now() + Math.random(), text: label }, ...l].slice(0, 4));
        else {
          toast.success(r.task ? "Task captured" : r.series || r.kind === "meeting" ? "Meeting added 📅" : "Captured", { description: label });
          if (!boxNow.current && !speaking.current) onClose(); // something new is being typed: the box stays
        }
      },
    });
  };

  const kindIcon = preview?.kind === "idea" ? Lightbulb : preview?.kind === "note" ? NotebookPen : preview?.kind === "call" ? Phone : preview?.kind === "meeting" ? CalendarPlus : SquareCheck;
  const KindIcon = text ? kindIcon : Sparkles;

  return (
    <div
      ref={bodyRef}
      onPaste={(e) => {
        // a screenshot (a picture and no words) is asked about on its own; what is typed here stays
        const pictures = e.clipboardData.getData("text/plain") ? [] : imageFiles(e.clipboardData);
        if (!pictures.length) return;
        e.preventDefault();
        offerPictures(pictures);
        if (!text.trim()) onClose();
      }}
    >
      <div className="capture-input-row">
        <KindIcon />
        <input
          ref={ref}
          className="capture-input"
          value={text}
          placeholder="Capture a task, idea:, note:, call: or meeting: …"
          aria-label="Capture text"
          onChange={(e) => {
            const value = e.target.value;
            setText(value);
            if (!value) setSpeech(NO_SPEECH);
            const was = held.current;
            const first = original.current;
            if (first && value === first.text && before === (first.own ?? null)) {
              // typed back to what it was: the same line, so it is not made twice
              if (was !== first) {
                release();
                if (!first.note && !isNoteLine(value)) keep(first);
                held.current = first;
              }
            } else if (was && value !== was.text) {
              // cleared: thrown away. A capture changed: kept in its place. A line for a note is not stored before its
              // note is known not to be locked: what was kept before stays until this one is sent or thrown away
              if (!value) {
                release();
                original.current = null;
              }
              else if (!isNoteLine(value) && !isNoteLine(was.text)) {
                release();
                keep((held.current = { text: value, key: randomId(), own: was.own }));
              }
            }
            if (before !== null && e.target.value === "") setBefore(null);
          }}
          onKeyDown={(e) => {
            if (pressed(e.nativeEvent, "capture.understand")) {
              e.preventDefault();
              void understand();
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              submit(e.metaKey || e.ctrlKey || e.shiftKey);
            }
          }}
        />
        {ai?.enabled && !line.on && text.trim().length >= 3 && before === null && (
          <button className="btn sm ghost understand-btn" onClick={() => void understand()} disabled={understanding} title={`Turn plain language into a capture line${keyHint("capture.understand")}`}>
            {understanding ? <Loader2 className="spin" /> : <Sparkles />} Understand
          </button>
        )}
        {speak.button}
        {speak.button && (
          <button
            type="button"
            className="btn ghost icon sm"
            aria-label="Voice note"
            title="Voice note: up to ten minutes, saved to the Inbox"
            onClick={() => {
              if (!text.trim()) onClose();
              void startVoiceNote(qc);
            }}
          >
            <AudioLines />
          </button>
        )}
        <span className="capture-kbd"><Kbd>↵</Kbd></span>
        <button className="btn sm primary capture-save" onClick={() => submit(false)} disabled={!text.trim()} aria-label="Save capture">
          Save
        </button>
      </div>
      {before !== null && (
        <div className="ai-line-note">
          <Sparkles size={13} /> {fromSpeech ? "Written from what you said" : "Rewritten by your local AI"} — check the preview, edit if needed, then press Enter. Your own words are kept as the description or note.
          {aiWarning && (
            <span role="alert" className="ai-line-warning" style={{ display: "block", color: "var(--warning, #b54708)" }}>
              {aiWarning}
            </span>
          )}
          <button
            className="link-btn"
            onClick={() => {
              setText(before);
              setBefore(null);
              ref.current?.focus();
            }}
          >
            Undo
          </button>
        </div>
      )}

      {asking && (
        <div className="capture-discard" role="alertdialog" aria-label="Discard this draft?">
          <span>Discard what you typed?</span>
          <button ref={keepBtn} className="btn sm primary" onClick={onKeep}>
            Keep editing
          </button>
          <button className="btn sm danger" onClick={() => (discardSpoken(), onClose())}>
            Discard
          </button>
        </div>
      )}

      <div className="capture-preview" aria-live="polite">
        <SpokenChips
          readings={readings}
          chosen={speech.chosen}
          onChoose={(id, token) => setSpeech((s) => ({ ...s, chosen: { ...s.chosen, [id]: token } }))}
          onRemove={(id) => {
            setSpeech((s) => ({ ...s, removed: [...s.removed, id] }));
            ref.current?.focus();
          }}
        />
        <AnimatePresence initial={false}>
          {preview && !line.on && <PreviewChips key="chips" p={preview} />}
        </AnimatePresence>
        {line.on && <NoteLinePreview text={text} line={line} setText={setText} focus={() => ref.current?.focus()} />}
        {preview && !line.on && preview.with_token && (
          <WithChoice
            preview={preview}
            take={(token) => {
              // what was said stays as your own words, as when a line is rewritten for you
              const from = text.includes(preview.with_token!) ? text : asSent;
              if (from !== text) {
                setFromSpeech(true);
                setBefore(text);
              }
              setText(from.split(/(\s+)/).map((w) => (w === preview.with_token ? token : w)).join("").replace(/\s{2,}/g, " ").trim());
              ref.current?.focus();
            }}
            added={() => {
              void qc.invalidateQueries({ queryKey: ["people"] });
              void qc.invalidateQueries({ queryKey: ["people-overview"] });
              api.capturePreview(asSent).then(setPreview).catch(() => undefined);
              ref.current?.focus();
            }}
          />
        )}
        {preview && ["task", "call", "meeting"].includes(preview.kind) && preview.project_hint && !preview.project_name && (
          <NewProject
            key={preview.project_hint}
            name={preview.project_hint}
            onCreated={() => {
              void qc.invalidateQueries({ queryKey: ["projects"] });
              api.capturePreview(text).then(setPreview).catch(() => undefined);
              ref.current?.focus();
            }}
          />
        )}
      </div>

      {log.length > 0 && (
        <ul className="capture-log">
          {log.map((l) => (
            <motion.li key={l.id} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
              <CheckCircle2 /> {l.text}
            </motion.li>
          ))}
        </ul>
      )}

      <details className="capture-syntax" open={syntaxOpen} onToggle={(e) => setSyntaxOpen(e.currentTarget.open)}>
        <summary>Syntax</summary>
      <div className="capture-help">
        <span><code>#tag</code> tag</span>
        <span><code>!1</code>–<code>!4</code> priority</span>
        <span><code>~45m</code> <code>~1h30m</code> estimate</span>
        <span><code>@today</code> <code>@fri</code> <code>@dec 15</code> <code>@dec 15 2027</code> <code>@mon 14:00</code> <code>@tomorrow at 3pm</code> <code>@next mon</code> <code>@in 3 days</code> schedule</span>
        <span><code>due:fri</code> <code>due:dec 20</code> due date</span>
        <span><code>every mon</code> <code>every weekday</code> <code>every 2 weeks from completion</code> repeat</span>
        <span><code>+project</code> project (tasks, meetings, calls)</span>
        <span><code>with:Sam</code> a task that is with somebody (<code>with:Sam_Miller</code>)</span>
        <span><code>idea:</code> ideas inbox</span>
        <span><code>note:</code> quick note</span>
        <span><code>log: rang the bank</code> a line in today’s journal, with the time</span>
        <span className="wide"><code>&gt;Note title #Heading: text</code> a line in a note, without opening it (<code>&gt;</code> alone lists the last ones)</span>
        <span><code>call: Priya / topic ~30m</code> log a call</span>
        <span className="wide"><code>meeting: Planning @mon @10:00 ~1h every 2 weeks with Ana</code> add a meeting · repeats: <code>daily</code> <code>weekdays</code> <code>weekly</code> <code>monthly</code> <code>every tue,thu</code> <code>until 2027-03-01</code> <code>6 times</code></span>
        <span><Kbd>{MOD}</Kbd><Kbd>↵</Kbd> save &amp; keep open</span>
      </div>
      </details>
    </div>
  );
}

/** "with:Name" in the line: who it is, to be removed with one click; a question where it is not one person. Nothing is
 *  guessed: left alone, the word stays in the title. */
function WithChoice({ preview, take, added }: { preview: CapturePreview; take: (token: string) => void; added: () => void }) {
  const [busy, setBusy] = useState(false);
  const token = preview.with_token!;
  const said = token.slice(5).replace(/_/g, " ");
  const remove = (
    <button type="button" className="spoken-remove" aria-label={`Remove “${token}”`} title={`Remove “${token}” from the line`} onClick={() => take("")}>
      <X />
    </button>
  );
  if (preview.with_name)
    return (
      <div className="capture-with">
        <span className="chip accent spoken-chip">
          <UserRound aria-hidden /> With {preview.with_name}
          {remove}
        </span>
      </div>
    );
  const choices = preview.with_choices ?? [];
  const add = async () => {
    setBusy(true);
    try {
      await api.addPerson(said);
      added();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="capture-with" role="group" aria-label="Who is meant">
      <span className="chip orange spoken-chip">
        <UserRound aria-hidden /> {choices.length ? `Which “${said}”?` : `No “${said}” in People`}
        {remove}
      </span>
      {choices.map((name) => (
        <button key={name} type="button" className="btn sm" onClick={() => take(`with:${name.replace(/\s+/g, "_")}`)}>
          {name}
        </button>
      ))}
      {!choices.length && (
        <button type="button" className="btn sm" disabled={busy} onClick={() => void add()}>
          Add {said} to People
        </button>
      )}
      <span className="faint">Unchanged, “{token}” stays in the title.</span>
    </div>
  );
}

/** An unknown +project: offer to create it, after a confirm shown in the preview (nothing is made by accident). */
function NewProject({ name, onCreated }: { name: string; onCreated: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      await api.createProject({ name });
      toast.success(`Project “${name}” created`);
      onCreated();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <div className="capture-newproject">
      {asking ? (
        <>
          <span>Create the project “{name}” and file this under it?</span>
          <button className="btn sm primary" onClick={() => void create()} disabled={busy}>
            Create project
          </button>
          <button className="btn sm ghost" onClick={() => setAsking(false)}>
            Not now
          </button>
        </>
      ) : (
        <>
          <span className="faint">There is no project called “{name}” yet.</span>
          <button className="btn sm" onClick={() => setAsking(true)}>
            <FolderKanban /> New project “{name}”…
          </button>
        </>
      )}
    </div>
  );
}

const projectChip = (p: CapturePreview) => ({ icon: FolderKanban, text: p.project_name ?? `${p.project_hint} (unknown)`, tone: p.project_name ? undefined : "red" });

function PreviewChips({ p }: { p: CapturePreview }) {
  const chips: { icon: typeof Flag; text: string; tone?: string }[] = [];
  if (p.kind === "call") {
    chips.push({ icon: Phone, text: "Call", tone: "accent" });
    (p.people ?? []).forEach((n) => chips.push({ icon: UserRound, text: n }));
    if (p.title) chips.push({ icon: NotebookPen, text: p.title });
    chips.push({ icon: Clock, text: formatMinutes(p.estimate_minutes ?? 30) });
    chips.push({ icon: CalendarClock, text: p.start_time ? `at ${p.start_time}` : "just ended", tone: "green" });
    p.tags.slice(0, 1).forEach((t) => chips.push({ icon: Hash, text: `topic: ${t}` }));
    if (p.project_hint) chips.push(projectChip(p));
    return (
      <motion.div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        {chips.map((c, i) => (
          <motion.span key={`${c.text}-${i}`} layout className={`chip ${c.tone ?? ""}`} initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}>
            <c.icon /> {c.text}
          </motion.span>
        ))}
      </motion.div>
    );
  }
  if (p.kind === "meeting") {
    chips.push({ icon: CalendarPlus, text: p.repeat ? "Recurring meeting" : "Meeting", tone: "accent" });
    chips.push(p.title ? { icon: NotebookPen, text: p.title } : { icon: NotebookPen, text: "needs a title", tone: "red" });
    if (p.scheduled_date) chips.push({ icon: CalendarClock, text: `${p.repeat ? "from " : ""}${relativeDay(p.scheduled_date)} at ${p.start_time ?? "?"}`, tone: "green" });
    chips.push({ icon: Clock, text: formatMinutes(p.estimate_minutes ?? 30) });
    if (p.repeat) chips.push({ icon: Repeat, text: p.repeat, tone: "accent" });
    (p.people ?? []).forEach((n) => chips.push({ icon: UserRound, text: n }));
    p.tags.slice(0, 1).forEach((t) => chips.push({ icon: Hash, text: `topic: ${t}` }));
    if (p.project_hint) chips.push(projectChip(p));
    return <ChipRow chips={chips} />;
  }
  if (p.kind !== "task") chips.push({ icon: p.kind === "idea" ? Lightbulb : NotebookPen, text: p.kind === "idea" ? "Ideas inbox" : "Note", tone: "accent" });
  else chips.push({ icon: SquareCheck, text: p.scheduled_date ? "Task" : "Task → Backlog", tone: "accent" });
  if (p.priority < 4) chips.push({ icon: Flag, text: `P${p.priority}`, tone: p.priority === 1 ? "red" : "orange" });
  if (p.estimate_minutes) chips.push({ icon: Clock, text: formatMinutes(p.estimate_minutes) });
  if (p.repeat) chips.push({ icon: Repeat, text: p.repeat, tone: "accent" });
  if (p.scheduled_date) chips.push({ icon: CalendarClock, text: relativeDay(p.scheduled_date), tone: "green" });
  if (p.due_date) chips.push({ icon: AlarmClock, text: `Due ${relativeDay(p.due_date)}` });
  if (p.project_hint) chips.push(projectChip(p));
  if (p.start_time && p.kind === "task") chips.push({ icon: CalendarClock, text: `at ${p.start_time}`, tone: "green" });
  p.tags.forEach((t) => chips.push({ icon: Hash, text: t }));
  (p.unparsed ?? []).forEach((t) => chips.push({ icon: AlertTriangle, text: `didn’t understand “${t}”`, tone: "red" }));
  (p.warnings ?? []).forEach((w) => chips.push({ icon: AlertTriangle, text: w, tone: "orange" }));
  return <ChipRow chips={chips} />;
}

function ChipRow({ chips }: { chips: { icon: typeof Flag; text: string; tone?: string }[] }) {
  return (
    <motion.div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      {chips.map((c, i) => (
        <motion.span key={`${c.text}-${i}`} layout className={`chip ${c.tone ?? ""}`} initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}>
          <c.icon /> {c.text}
        </motion.span>
      ))}
    </motion.div>
  );
}

/**
 * What the small window shows (B-156). It is drawn from this page into that window, so it types into the same
 * Scratchpad store and the same note saver as the rest of the app. Timers and listeners it depends on are the small
 * window's own: a tab in the background has its timers slowed down.
 */
import { pressed } from "../../lib/keymap";
import { notifyManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Copy, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { closeFileMenu, filesIn, listenForFiles } from "../../lib/noteFiles";
import { forgetLockedContent, onUnlocked } from "../../lib/lock";
import { useTextHeldBack } from "../../lib/restoreHeld";
import { onLockSignal } from "../../lib/lockSignal";
import { makeFrom, type MakeKind, MADE } from "../../lib/makeFrom";
import { isHeld, onHold } from "../../lib/noteHold";
import { detectLayout, editorText, withLayout } from "../../lib/noteMarkdown";
import { adopt, followServer, hookUnload, type NoteSaver, peekOutboxes, type SaveState, setSecretNote, writeOutbox } from "../../lib/noteSaver";
import { noteSaverFor, rescueNote, sayIfWaitingForLock } from "../../lib/noteSaverFor";
import { keys } from "../../lib/queries";
import { scratchPanel, useScratch } from "../../lib/scratchRuntime";
import { closeSmallWindow, type SmallState, useSmallWindow } from "../../lib/smallWindow";
import { afterComposition, moveCaret, replaceFocusedText, watchCompositions } from "../../lib/takeover";
import type { Note } from "../../lib/types";
import { useBoxFollows } from "../../lib/useBoxFollows";
import { useUi } from "../../lib/ui-store";
import { cx } from "../../lib/util";
import { ScratchMenu } from "../scratch/ScratchMenu";
import { LockCover } from "../Lock";
import "../../styles/small.css";

export function SmallWindowHost() {
  const small = useSmallWindow();
  useEffect(() => {
    if (!small) return;
    const doc = small.win.document;
    const onKey = (e: KeyboardEvent) => {
      if (pressed(e, "app.small")) {
        e.preventDefault();
        closeSmallWindow();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") e.preventDefault(); // saved as typed: no "save page" dialog
    };
    doc.addEventListener("keydown", onKey);
    const unwatch = watchCompositions(doc);
    const unlisten = listenForFiles(doc);
    return () => {
      unlisten();
      doc.removeEventListener("keydown", onKey);
      unwatch();
    };
  }, [small?.win]); // eslint-disable-line react-hooks/exhaustive-deps
  // what is read reaches the screen through a timer of the app's tab, which is hidden behind other programs: not while this window is open
  const open = !!small;
  useEffect(() => {
    if (!open) return;
    notifyManager.setScheduler(queueMicrotask);
    return () => notifyManager.setScheduler((fn) => void setTimeout(fn, 0));
  }, [open]);
  if (!small) return null;
  const { target } = small;
  return createPortal(
    <>
      <div className="small-win">{target.kind === "scratch" ? <SmallScratch small={small} /> : <SmallNote key={target.id} noteId={target.id} small={small} />}</div>
      <LockCover where={small.win} />
    </>,
    small.win.document.body,
  );
}

/** Bring the app forward at `where` and put this window away. */
function useBackToApp() {
  return useCallback(
    (where: () => void) => {
      try {
        window.focus(); // the browser may only allow this from a click in the small window, or not at all
      } catch {
        /* the app is still there in its own window */
      }
      where();
      closeSmallWindow();
    },
    [],
  );
}

/**
 * Runs `fn` a moment after the last call, and after two seconds of steady calls, on the small window's clock: the
 * app's tab is usually hidden behind other programs, and the browser slows a hidden tab's timers to once a minute.
 */
function useSoon(win: Window, fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  const t = useRef<{ timer?: number; since?: number }>({});
  return useCallback(() => {
    const s = t.current;
    s.since ??= Date.now();
    win.clearTimeout(s.timer);
    s.timer = win.setTimeout(
      () => {
        s.since = undefined;
        ref.current();
      },
      Math.max(0, Math.min(600, s.since + 2000 - Date.now())),
    );
  }, [win]);
}

/** Runs `fn` on the small window's clock. */
function useEvery(win: Window, ms: number, fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const t = win.setInterval(() => ref.current(), ms);
    return () => win.clearInterval(t);
  }, [win, ms]);
}

async function copyText(el: HTMLTextAreaElement, text: string): Promise<boolean> {
  const win = el.ownerDocument.defaultView;
  try {
    await win!.navigator.clipboard.writeText(text);
    return true;
  } catch {
    const { selectionStart: s, selectionEnd: e } = el;
    el.select();
    const ok = el.ownerDocument.execCommand("copy");
    el.setSelectionRange(s, e);
    return ok;
  }
}

/** Tab types a tab; Esc, then Tab, moves on. */
function useTabKey() {
  const armed = useRef(false);
  return (e: React.KeyboardEvent<HTMLTextAreaElement>, changed: (el: HTMLTextAreaElement) => void) => {
    if (e.key === "Escape") return void (armed.current = true);
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !armed.current && !e.currentTarget.readOnly) {
      e.preventDefault();
      const el = e.currentTarget;
      if (!el.ownerDocument.execCommand("insertText", false, "\t")) {
        el.setRangeText("\t", el.selectionStart, el.selectionEnd, "end");
        changed(el);
      }
    }
    armed.current = false;
  };
}

/** The line that says what the last button did: the app's own messages are in the other window. */
interface Said {
  text: string;
  open?: () => void;
}

function Bar({ head, area, onBack, turn }: { head: React.ReactNode; area: () => HTMLTextAreaElement | null; onBack: () => void; turn: { kinds: MakeKind[]; name?: string } }) {
  const qc = useQueryClient();
  const ui = useUi();
  const [said, setSaid] = useState<Said | null>(null);
  const back = useBackToApp();
  const say = setSaid;
  const make = async (kind: MakeKind) => {
    const el = area();
    if (!el) return;
    const text = el.selectionStart !== el.selectionEnd ? el.value.slice(el.selectionStart, el.selectionEnd) : el.value;
    if (!text.trim()) return say({ text: "Nothing to turn into anything yet" });
    try {
      const id = await makeFrom(kind, text, qc, turn.name);
      say({ text: MADE[kind], open: () => (kind === "note" ? ui.navigate("notes", id) : kind === "task" ? (ui.navigate("today"), ui.openTask(id)) : ui.navigate("book", id)) });
    } catch (e) {
      say({ text: errorText(e) });
    }
  };
  const labels: Record<MakeKind, string> = { note: "Note", task: "Task", prompt: "Prompt Book page" };
  return (
    <>
      <div className="small-head">{head}</div>
      <div className="small-bar" role="toolbar" aria-label="Small window tools">
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            const el = area();
            if (el) void copyText(el, el.value).then((ok) => say({ text: ok ? "Copied all of it" : "Copying was refused: select the text and press Ctrl C" }));
          }}
        >
          <Copy /> Copy all
        </button>
        {turn.kinds.length > 0 && <ScratchMenu label="Turn into" items={turn.kinds.map((k) => ({ label: labels[k], onSelect: () => void make(k) }))} />}
        <button type="button" className="btn sm ghost small-back" onClick={onBack}>
          <ArrowUpRight /> Back to the app
        </button>
      </div>
      {said && (
        <div className="small-said" role="status">
          <span>{said.text}</span>
          {said.open && (
            <button type="button" className="btn sm" onClick={() => back(said.open!)}>
              Open
            </button>
          )}
        </div>
      )}
    </>
  );
}

function Foot({ small, tone, label, note }: { small: SmallState; tone: string; label: string; note?: string }) {
  return (
    <>
      {note && <p className="small-note">{note}</p>}
      <div className="small-foot">
        <span className="faint">{small.onTop ? "Closes with the app; your text is kept." : "This browser can’t keep it on top: other windows can cover it."}</span>
        <span className={cx("scratch-state", tone)} role="status" aria-live="polite">
          <i aria-hidden /> {label}
        </span>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------- the scratchpad

function SmallScratch({ small }: { small: SmallState }) {
  const { win } = small;
  const { store, snap } = useScratch();
  const back = useBackToApp();
  const ta = useRef<HTMLTextAreaElement>(null);
  const tabKey = useTabKey();
  // its own choice of pad, by the key that stays when a pad's id changes: a tab picked in the app does not move the typing
  const [key, setKey] = useState(() => snap.pads.find((p) => p.id === snap.activeId)?.key ?? "");
  const pad = snap.pads.find((p) => p.key === key) ?? snap.pads.find((p) => p.id === snap.activeId) ?? snap.pads[0];
  useEffect(() => {
    if (pad && pad.key !== key) setKey(pad.key);
  }, [pad?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const boxTyped = useBoxFollows(ta, pad?.body, pad?.key); // changed in the app or another window
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [pad?.key]);

  useEffect(() => {
    const leave = () => (store.flushLocal(), void store.flush());
    const look = () => void store.refresh();
    win.addEventListener("pagehide", leave);
    win.addEventListener("focus", look);
    return () => {
      win.removeEventListener("pagehide", leave);
      win.removeEventListener("focus", look);
      leave();
    };
  }, [store, win]);
  useEvery(win, 20_000, () => void store.refresh().then(() => store.flush()));
  const soon = useSoon(win, () => (store.flushLocal(), void store.flush()));
  useEvery(win, 5000, () => {
    if (store.getSnapshot().status !== "saved") void store.flush(); // the retry may sit on the app tab's slowed timers
  });
  const keep = (el: HTMLTextAreaElement, padId: string) => {
    const next = boxTyped(el, store.getSnapshot().pads.find((p) => p.id === padId)?.body ?? el.value);
    store.setBody(padId, next, next === el.value ? el.selectionStart : undefined);
    soon();
  };

  const label = snap.status === "saved" ? "Saved" : snap.status === "saving" ? "Saving…" : snap.status === "offline" ? "Offline" : "Not saved";
  const note = !snap.localOk ? "This browser can’t keep a copy: leave the app open until it says Saved." : snap.status === "offline" ? "Kept on this computer; saved when Personal OS is back." : snap.status === "error" ? snap.message : undefined;

  return (
    <>
      <Bar
        area={() => ta.current}
        turn={{ kinds: ["note", "task", "prompt"] }}
        onBack={() => back(() => window.location.hash.startsWith("#/scratch") || scratchPanel.open())}
        head={
          <div className="scratch-tabs" role="tablist" aria-label="Pads">
            {snap.pads.map((p) => (
              <div key={p.key} className={cx("scratch-tab", p.key === pad?.key && "active")}>
                <button type="button" role="tab" aria-selected={p.key === pad?.key} className="scratch-tab-label" title={p.label} onClick={() => setKey(p.key)}>
                  {p.label}
                </button>
              </div>
            ))}
            <button type="button" className="btn ghost icon sm" aria-label="New pad" title="New pad" onClick={() => setKey(store.newPad())}>
              <Plus />
            </button>
          </div>
        }
      />
      {pad && (
        <textarea
          key={pad.key}
          ref={ta}
          className="scratch-text"
          aria-label={`Scratchpad text: ${pad.label}`}
          defaultValue={pad.body}
          spellCheck={false}
          autoComplete="off"
          data-gramm="false"
          data-enable-grammarly="false"
          placeholder="Type or paste here. It is saved as you type."
          onChange={(e) => keep(e.currentTarget, pad.id)}
          onKeyDown={(e) => tabKey(e, (el) => keep(el, pad.id))}
          onBlur={() => store.flushLocal()}
        />
      )}
      <Foot small={small} tone={snap.status} label={label} note={note} />
    </>
  );
}

// ---------------------------------------------------------------------------- one note

const noSubscribe = () => () => {};

/** A closed or unreadable note: nothing of its text is on screen. */
function Shut({ icon, text, onBack }: { icon?: React.ReactNode; text: string; onBack: () => void }) {
  return (
    <div className="locked-panel" role="region" aria-label="Note">
      {icon}
      <p>{text}</p>
      <button type="button" className="btn primary" onClick={onBack}>
        Back to the app
      </button>
    </div>
  );
}

function SmallNote({ noteId, small }: { noteId: string; small: SmallState }) {
  const { win } = small;
  const qc = useQueryClient();
  const back = useBackToApp();
  const toNote = () => back(() => (window.location.hash = `/notes/${noteId}`));
  // no timer of its own here: reading a locked note counts as using the lock, which would then never close
  const query = useQuery({ queryKey: keys.note(noteId), queryFn: () => api.note(noteId), retry: false, refetchOnWindowFocus: false });
  const last = useRef<Note>();
  if (query.data) last.current = query.data;
  // a locked note that was dropped from the cache (the lock closed) is not shown from memory
  const note = query.data ?? (last.current && !last.current.locked ? last.current : undefined);
  if (note) setSecretNote(noteId, !!note.locked); // before anything is typed: a locked note's text is never stored in the browser
  const heldBack = useTextHeldBack(noteId, !!note?.locked);
  const locked = !!note?.locked;
  const lock = useQuery({ queryKey: ["lock"], queryFn: api.lockStatus, enabled: locked, refetchOnMount: "always" });
  const closed = !!note && (heldBack || !!note.sealed || (locked && lock.isFetchedAfterMount && lock.data?.unlocked === false));
  // Once for each answer about the lock. Forgetting asks about the lock again; a note that arrives before that answer
  // (the lock was opened elsewhere) must not forget again: that would cancel the question every time, without end.
  const forgotFor = useRef(0);
  useEffect(() => {
    if (!locked || note?.sealed || !lock.isFetchedAfterMount || lock.data?.unlocked !== false || forgotFor.current === lock.dataUpdatedAt) return;
    forgotFor.current = lock.dataUpdatedAt;
    forgetLockedContent(qc);
  }, [locked, note?.sealed, lock.isFetchedAfterMount, lock.data?.unlocked, lock.dataUpdatedAt, qc]);
  useEffect(
    () =>
      onLockSignal((s) => {
        if (s.type === "lock-closed" && last.current?.locked) {
          last.current = undefined;
          void qc.resetQueries({ queryKey: keys.note(noteId) });
        }
      }),
    [noteId, qc],
  );
  useEvery(win, 5000, () => {
    if (!locked) return void query.refetch();
    void lock.refetch(); // asking about the lock does not count as using it
    // reading a locked note does: it is read again only when the list of titles says it changed elsewhere
    if (!note || closed) return;
    void api.noteTitles().then(
      (all) => {
        const listed = all.find((n) => n.id === noteId);
        if (listed && Date.parse(listed.updated_at) !== Date.parse(note.updated_at)) void query.refetch();
      },
      () => undefined,
    );
  });

  // made after the pane's editor has let go of it, so that the saver stays on the list of those to save on leaving
  const [saver, setSaver] = useState<NoteSaver<Note> | null>(null);
  useEffect(() => setSaver(noteSaverFor(noteId, qc)), [noteId, qc]);
  useEffect(() => hookUnload(), []);
  const subscribe = saver?.subscribe ?? noSubscribe;
  const state: SaveState = useSyncExternalStore(subscribe, () => saver?.state ?? "saved");
  const message = useSyncExternalStore(subscribe, () => saver?.message ?? "");
  useEffect(() => {
    if (!saver) return;
    const leave = () => void saver.flush();
    win.addEventListener("pagehide", leave);
    return () => {
      win.removeEventListener("pagehide", leave);
      void sayIfWaitingForLock(noteId, qc);
      // a moment later: the pane's editor takes the saver back first, when that is where the person goes
      window.setTimeout(() => adopt(saver, rescueNote(noteId, qc)), 100);
    };
  }, [saver, win, noteId, qc]);
  // unlocked again (here, in the app or in another tab): the note is read anew and what waited is saved
  const again = useRef(() => {});
  again.current = () => {
    void query.refetch();
    void saver?.retryNow();
  };
  useEffect(() => onUnlocked(() => again.current()), []);
  const reopened = !!note?.sealed && lock.isFetchedAfterMount && lock.data?.unlocked === true;
  useEffect(() => {
    if (reopened) again.current();
  }, [reopened]);
  useEvery(win, 5000, () => {
    if (saver && !closed && saver.state === "error" && (saver.retrying || locked)) void saver.retryNow();
  });

  const gone = query.error instanceof ApiError && query.error.status === 404;
  if (closed || (!note && last.current?.locked)) return <Shut icon={<Lock size={28} />} text={saver && !saver.idle ? "This note is locked. What you typed last is saved once you unlock it: leave the app open until then." : peekOutboxes(noteId).length ? "This note is locked. Text you typed earlier is waiting: unlock the note in the app to get it back." : "This note is locked. Unlock it in the app."} onBack={toNote} />;
  if (gone && (!saver || saver.idle)) return <Shut text="This note doesn’t exist (any more)." onBack={toNote} />;
  if (!note || !saver) return <Shut text={query.isError ? "Couldn’t reach Personal OS to open this note." : "Loading…"} onBack={toNote} />;
  return <NoteText key={noteId} small={small} note={note} saver={saver} state={state} message={message} onBack={toNote} />;
}

function NoteText({ small, note, saver, state, message, onBack }: { small: SmallState; note: Note; saver: NoteSaver<Note>; state: SaveState; message: string; onBack: () => void }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const tabKey = useTabKey();
  // what the saver still holds is newer than what was read
  const [first] = useState(() => saver.unconfirmedBody ?? note.body);
  const layout = useRef(detectLayout(first));
  // text typed earlier and kept in this browser: the note's own page puts it back, and typing here could write over it
  const [waiting] = useState(() => saver.idle && peekOutboxes(note.id).length > 0);
  const held = useSyncExternalStore(onHold, () => isHeld(note.id));
  const [composed, setComposed] = useState(0);
  saver.hold(note);
  // the text is shown as it is written, so its files are listed under it, to open or save
  const [files, setFiles] = useState(() => filesIn(first));
  useEffect(() => () => closeFileMenu(), []); // gone with the note (it names one of its files)
  const soon = useSoon(small.win, () => void saver.flush());

  useEffect(() => {
    if (saver.revision === null) return void saver.setRev(note);
    const el = ta.current;
    if (!el || !followServer(note.rev, saver, false)) return;
    // a letter is being composed: look again once it is in (then the usual message tells of the other change)
    if (afterComposition(() => setComposed((n) => n + 1))) return;
    saver.setRev(note);
    layout.current = detectLayout(note.body);
    const text = editorText(note.body);
    setFiles(filesIn(text));
    if (el.value === text) return;
    const old = el.value;
    const [a, b] = [el.selectionStart, el.selectionEnd];
    replaceFocusedText(el, old, text);
    if (el.value !== text) {
      el.value = text;
      el.setSelectionRange(moveCaret(old, text, a), moveCaret(old, text, b));
    }
  }, [note.rev, note.body, saver, state, composed]);
  useEffect(() => {
    const el = ta.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const typed = (el: HTMLTextAreaElement) => {
    setFiles(filesIn(el.value));
    saver.queue({ body: withLayout(el.value, layout.current) });
    writeOutbox(note.id, saver.outboxEntry()); // at once (never for a locked note): kept even if the browser dies now
    soon();
  };

  if (waiting) return <Shut text="Text typed earlier is waiting for this note. Open it in the app first." onBack={onBack} />;

  const label = state === "saved" ? "Saved" : state === "saving" ? "Saving…" : state === "dirty" ? "Editing" : state === "conflict" ? "Not saved: changed elsewhere" : state === "deleted" ? "Not saved: deleted elsewhere" : "Not saved";
  return (
    <>
      <Bar
        area={() => ta.current}
        onBack={onBack}
        turn={{ kinds: note.locked || note.dialogue_page ? [] : ["task", "prompt"], name: note.title }}
        head={
          <h1 className="small-title" title={note.title}>
            {note.locked && <Lock aria-label="Locked note" />} {note.title}
          </h1>
        }
      />
      <textarea
        ref={ta}
        className="scratch-text"
        aria-label={`Note text: ${note.title}`}
        data-secret={note.locked ? "" : undefined}
        defaultValue={editorText(first)}
        readOnly={held}
        spellCheck={!note.locked}
        autoComplete="off"
        data-gramm="false"
        data-enable-grammarly="false"
        placeholder="Type or paste here. It is saved as you type."
        onChange={(e) => typed(e.currentTarget)}
        onKeyDown={(e) => tabKey(e, typed)}
      />
      {files.length > 0 && (
        <div className="small-files" role="group" aria-label="Files in this note">
          {files.map((f, i) => (
            <a key={i} href={f.href} title={f.size || undefined}>
              {f.label}
            </a>
          ))}
        </div>
      )}
      <Foot
        small={small}
        tone={state === "saved" ? "saved" : state === "saving" || state === "dirty" ? "saving" : "error"}
        label={label}
        note={state === "conflict" ? `${message} Your text is kept; go back to the app to choose what to do.` : state === "error" || state === "deleted" ? message : undefined}
      />
    </>
  );
}

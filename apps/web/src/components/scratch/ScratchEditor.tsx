import { useQueryClient } from "@tanstack/react-query";
import { Archive, Clipboard, Copy, ShieldAlert, Sparkles, WrapText, X } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { askToFill } from "../../lib/blankEvents";
import { blankTarget, parseBlanks } from "../../lib/blanks";
import { errorText } from "../../lib/errors";
import { invalidateTasks } from "../../lib/queries";
import { type CleanTool, CLEAN_TOOLS, countText, extendToLines, looksLikeSecret } from "../../lib/scratchClean";
import { isBig, replaceRange, targetRange } from "../../lib/scratchEdit";
import { useSpeak } from "../Speak";
import { spaced } from "../../lib/speaking";
import { getCaret, saveCaret, useScratch } from "../../lib/scratchRuntime";
import { useUi } from "../../lib/ui-store";
import { cx } from "../../lib/util";
import { addTextToNote } from "../editor/moveTextTo";
import { AddToNoteDialog } from "./AddToNoteDialog";
import { ScratchArchive } from "./ScratchArchive";
import { ScratchMenu } from "./ScratchMenu";
import { ScratchTabs } from "./ScratchTabs";

const WRAP_KEY = "ppos.scratch.wrap";
const readWrap = () => {
  try {
    return localStorage.getItem(WRAP_KEY) !== "off";
  } catch {
    return true;
  }
};

/** First line = title, the rest = description (empty lines at the top are skipped). */
function splitTitle(text: string): { title: string; rest: string } {
  const t = text.replace(/^\s*\n/, "");
  const nl = t.indexOf("\n");
  const first = (nl < 0 ? t : t.slice(0, nl)).trim();
  return { title: first.slice(0, 200) || "Scratch", rest: nl < 0 ? "" : t.slice(nl + 1).replace(/^\n+/, "") };
}

/** The pad: tabs, the text, clean-up tools, and the honest save state. Used by the slide-over panel and by the page. */
export function ScratchEditor({ mode, onClose }: { mode: "panel" | "page"; onClose?: () => void }) {
  const { store, snap } = useScratch();
  const ui = useUi();
  const qc = useQueryClient();
  const ta = useRef<HTMLTextAreaElement>(null);
  const escArmed = useRef(false);
  const [wrap, setWrap] = useState(readWrap);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [adding, setAdding] = useState<string | null>(null); // the text on its way into a note
  const [quiet, setQuiet] = useState<Set<string>>(() => new Set());
  const pad = snap.pads.find((p) => p.id === snap.activeId);
  const id = pad?.id ?? "";
  const slot = pad?.key ?? ""; // the text box: it stays when the pad only gets a new id
  // was the focus in the Scratchpad before this render takes an old box away?
  const hadFocus = useRef(false);
  hadFocus.current = !!document.activeElement?.closest("[data-scratch-editor]");

  // The text box shows the stored text; a change that came from elsewhere (another window) keeps the cursor where it was.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el || !pad || el.value === pad.body) return;
    const { selectionStart: s, selectionEnd: e } = el;
    el.value = pad.body;
    el.setSelectionRange(Math.min(s, pad.body.length), Math.min(e, pad.body.length));
  }, [pad]);

  // Focus lands in the text at the last cursor position of this pad.
  const placeCaret = useCallback(() => {
    const el = ta.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const c = getCaret(el.dataset.pad ?? "");
    const n = el.value.length;
    el.setSelectionRange(Math.min(c?.start ?? n, n), Math.min(c?.end ?? n, n));
    el.scrollTop = c?.top ?? el.scrollHeight;
  }, []);
  const opened = useRef(false);
  useEffect(() => {
    // On opening the Scratchpad the text takes the focus. Later (the open pad changed because of the server, or a
    // tab was picked) it only does so when the focus is already inside the Scratchpad: never pulled from the page.
    const inside = hadFocus.current || !!document.activeElement?.closest("[data-scratch-editor]");
    if (!showArchive && (!opened.current || inside)) placeCaret();
    opened.current = true;
    const el = ta.current;
    return () => {
      if (el && el.dataset.pad) saveCaret(el.dataset.pad, { start: el.selectionStart, end: el.selectionEnd, top: el.scrollTop });
    };
  }, [slot, showArchive, placeCaret]);
  useEffect(() => {
    const focusIt = () => (showArchive ? setShowArchive(false) : placeCaret());
    window.addEventListener("ppos-scratch-focus", focusIt);
    return () => window.removeEventListener("ppos-scratch-focus", focusIt);
  }, [showArchive, placeCaret]);

  // the cursor or selection, for "Fill in": shown only where there is a blank
  const [picked, setPicked] = useState({ pad: "", start: 0, end: 0 });
  const follow = (el: HTMLTextAreaElement) => setPicked({ pad: el.dataset.pad ?? "", start: el.selectionStart, end: el.selectionEnd });

  const boxRef = useRef<HTMLDivElement>(null);
  const speak = useSpeak({
    scope: boxRef,
    of: slot,
    insert: (heard) => {
      const el = ta.current;
      if (!el) return false;
      const words = spaced(el.value.slice(0, el.selectionStart), heard);
      const from = el.selectionStart;
      replaceRange(el, from, el.selectionEnd, words);
      el.setSelectionRange(from + words.length, from + words.length);
      return true;
    },
  });

  const remember = () => {
    const el = ta.current;
    if (el?.dataset.pad) saveCaret(el.dataset.pad, { start: el.selectionStart, end: el.selectionEnd, top: el.scrollTop });
  };

  const body = pad?.body ?? "";
  const deferred = useDeferredValue(body);
  const secret = useMemo(() => looksLikeSecret(deferred), [deferred]);
  const counts = useMemo(() => countText(body), [body]);
  const near = body.length > 200_000 && new TextEncoder().encode(body).length > 900_000;

  const fillable = useMemo(() => {
    if (picked.pad !== id) return "";
    const text = blankTarget(deferred, picked.start, picked.end);
    return parseBlanks(text).length ? text : "";
  }, [deferred, picked, id]);
  const fillIn = () => {
    const el = ta.current;
    if (!el) return;
    const text = blankTarget(el.value, el.selectionStart, el.selectionEnd); // as it is now; the pad is not touched
    if (parseBlanks(text).length) askToFill({ text, locked: false });
  };

  const closeTab = (tabId: string) => {
    const label = snap.pads.find((p) => p.id === tabId)?.label ?? "pad";
    const r = store.close(tabId);
    if (r === "refused") toast.error("This pad can’t be saved yet, so it stays open. Copy its text somewhere safe or make it shorter.", { duration: 10_000 });
    if (r === "archived") toast(`Closed “${label}”`, { duration: 8000, action: { label: "Undo", onClick: () => void store.reopen(tabId) } });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      escArmed.current = true; // Esc, then Tab, moves focus on (in the panel, Esc itself closes it)
      return;
    }
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (escArmed.current) {
        escArmed.current = false;
        return;
      }
      e.preventDefault();
      const el = e.currentTarget;
      replaceRange(el, el.selectionStart, el.selectionEnd, "\t");
      el.setSelectionRange(el.selectionEnd, el.selectionEnd);
      return;
    }
    escArmed.current = false;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      // A big clean-up is not in the browser's own undo: right after one, Ctrl+Z takes it back from here.
      const last = store.lastEdit(e.currentTarget.dataset.pad ?? id);
      if (last?.untouched && (isBig(last.rec.before) || isBig(last.rec.after))) {
        e.preventDefault();
        store.undoEdit(last.rec);
      }
    }
  };

  // ---------------------------------------------------------------- clean-up tools
  const undoClean = () => {
    const last = store.lastEdit(id);
    if (last && !store.undoEdit(last.rec)) toast.error("That part of the text changed since, so it was not undone.");
    ta.current?.focus({ preventScroll: true });
  };
  const runTool = (tool: CleanTool) => {
    const el = ta.current;
    if (!el) return;
    const picked = targetRange(el);
    const whole = picked.whole;
    // line tools work on the lines a selection touches (and keep their final line break)
    const { start, end } = tool.lines && !whole ? extendToLines(el.value, picked.start, picked.end) : picked;
    const before = el.value.slice(start, end);
    const r = tool.run(before);
    if (!r.ok) {
      toast.error(r.error);
      return;
    }
    if (r.text === before) {
      toast(whole ? "Nothing to change in this pad" : "Nothing to change in the selection");
      el.focus({ preventScroll: true });
      return;
    }
    replaceRange(el, start, end, r.text);
    if (!whole) el.setSelectionRange(start, start + r.text.length);
    if (whole) el.setSelectionRange(el.value.length, el.value.length); // never leave everything selected: the next key would replace it
    // The undo lives in the store, by pad: it still works when the panel was closed or another tab is showing.
    const rec = store.recordEdit(el.dataset.pad ?? id, start, before, r.text);
    toast(`${tool.label}: done${whole ? "" : " (selection)"}`, {
      action: {
        label: "Undo",
        onClick: () => {
          if (!store.undoEdit(rec)) toast.error("That part of the text changed since, so it was not undone.");
        },
      },
    });
    el.focus({ preventScroll: true });
  };

  // ---------------------------------------------------------------- copy / make
  const copyAll = async () => {
    const text = ta.current?.value ?? body;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = ta.current;
      if (el) {
        el.select();
        document.execCommand("copy");
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
    toast.success("Copied the whole pad");
  };
  const textToUse = () => {
    const el = ta.current;
    const sel = el && el.selectionStart !== el.selectionEnd ? el.value.slice(el.selectionStart, el.selectionEnd) : (el?.value ?? body);
    return sel.trim() === "" ? null : sel;
  };
  const make = async (kind: "note" | "task" | "prompt") => {
    const text = textToUse();
    if (!text) return void toast("The pad is empty");
    const { title, rest } = splitTitle(text);
    try {
      if (kind === "note") {
        const n = await api.createNote({ title, body: rest, kind: "general" });
        void qc.invalidateQueries({ queryKey: ["notes"] });
        toast.success("Note made", { action: { label: "Open", onClick: () => ui.navigate("notes", n.id) } });
      } else if (kind === "task") {
        const t = await api.createTask({ title, description: rest });
        invalidateTasks(qc);
        toast.success("Task made", { action: { label: "Open", onClick: () => ui.openTask(t.id) } });
      } else {
        const books = await api.books();
        const book = books[0] ?? (await api.createBook({ title: "Prompt Book" }));
        const page = await api.createNode({ book_id: book.id, kind: "page", title, body: text });
        void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("book") });
        toast.success("Added to the Prompt Book", { action: { label: "Open", onClick: () => ui.navigate("book", page.id) } });
      }
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const addToNote = () => {
    const text = textToUse();
    if (!text) return void toast("The pad is empty");
    setAdding(text);
  };

  const toggleWrap = () => {
    setWrap((w) => {
      try {
        localStorage.setItem(WRAP_KEY, w ? "off" : "on");
      } catch {
        /* a convenience only */
      }
      return !w;
    });
  };

  const stateLabel = snap.status === "saved" ? "Saved" : snap.status === "saving" ? "Saving…" : snap.status === "offline" ? "Offline" : "Not saved";
  const stateNote =
    snap.status === "offline"
      ? snap.localOk
        ? "Kept on this computer; it will be saved when Personal OS is back."
        : "This browser can’t keep a copy, so keep this window open until it is saved."
      : snap.status === "error"
        ? snap.message
        : snap.status === "saving"
          ? snap.localOk
            ? "Kept on this computer. Saving in Personal OS…"
            : "Saving in Personal OS… This browser can’t keep its own copy."
          : snap.localOk
            ? "Kept on this computer and saved in Personal OS."
            : "Saved in Personal OS. This browser can’t keep its own copy.";

  return (
    <div className={cx("scratch", `is-${mode}`)} data-scratch-editor>
      <div className="scratch-top">
        <ScratchTabs snap={snap} store={store} renaming={renaming} setRenaming={setRenaming} onClose={closeTab} />
        <button type="button" className={cx("btn ghost icon sm", showArchive && "on")} aria-pressed={showArchive} aria-label="Archive and recently deleted" title="Archive" onClick={() => setShowArchive((v) => !v)}>
          <Archive />
        </button>
        {mode === "panel" && (
          <button type="button" className="btn ghost icon sm" aria-label="Close Scratchpad" title="Close (Esc)" onClick={onClose}>
            <X />
          </button>
        )}
      </div>

      {showArchive ? (
        <ScratchArchive store={store} onOpened={() => setShowArchive(false)} />
      ) : (
        <>
          <AddToNoteDialog open={adding !== null} onClose={() => setAdding(null)} onPick={(to) => adding !== null && void addTextToNote(adding, to, qc, (n) => ui.navigate("notes", n.id))} />
          <div className="scratch-bar" role="toolbar" aria-label="Pad tools">
            <ScratchMenu label="Clean up" icon={<Sparkles />} items={[
              ...CLEAN_TOOLS.map((t) => ({ label: t.label, hint: t.hint, onSelect: () => runTool(t) })),
              { label: "Undo last clean-up", hint: "Puts back what it changed", disabled: !store.lastEdit(id), onSelect: undoClean },
            ]} />
            <button type="button" className="btn sm" onClick={() => void copyAll()}>
              <Copy /> Copy all
            </button>
            {fillable && (
              <button type="button" className="btn sm" title={picked.end > picked.start ? "Fill in the blanks of the selection, then copy" : "Fill in the blanks of this paragraph, then copy"} onClick={fillIn}>
                <Clipboard /> Fill in
              </button>
            )}
            <ScratchMenu
              label="Make…"
              items={[
                { label: "Make a note", hint: "First line is the title", onSelect: () => void make("note") },
                { label: "Add to an existing note", hint: "Goes at its end; the pad stays", onSelect: addToNote },
                { label: "Make a task", hint: "First line is the title, the rest the description", onSelect: () => void make("task") },
                { label: "Add to Prompt Book", hint: "The text becomes a page", onSelect: () => void make("prompt") },
              ]}
            />
            <ScratchMenu
              label="Tab"
              align="right"
              items={[
                { label: "Rename", hint: "F2", onSelect: () => setRenaming(slot) },
                { label: "Move left", hint: "Alt+Shift+←", disabled: snap.pads[0]?.id === id, onSelect: () => store.move(id, snap.pads.findIndex((p) => p.id === id) - 1) },
                { label: "Move right", hint: "Alt+Shift+→", disabled: snap.pads[snap.pads.length - 1]?.id === id, onSelect: () => store.move(id, snap.pads.findIndex((p) => p.id === id) + 1) },
                { label: "Close tab", hint: "Kept in the Archive", onSelect: () => closeTab(id) },
              ]}
            />
            <button type="button" className={cx("btn ghost sm", wrap && "on")} aria-pressed={wrap} onClick={toggleWrap} title="Wrap long lines">
              <WrapText /> Wrap
            </button>
            {speak.button}
          </div>

          {secret && !quiet.has(id) && (
            <div className="scratch-secret" role="note">
              <ShieldAlert aria-hidden />
              <span>This looks like a password or key. Scratchpad text is not encrypted.</span>
              <button type="button" className="btn ghost icon sm" aria-label="Dismiss this hint" onClick={() => setQuiet((q) => new Set(q).add(id))}>
                <X />
              </button>
            </div>
          )}

          {speak.panel}
          {pad && (
            <textarea
              key={pad.key}
              ref={ta}
              data-pad={pad.id}
              className={cx("scratch-text", !wrap && "nowrap")}
              aria-label={`Scratchpad text: ${pad.label}`}
              aria-describedby="scratch-hint"
              defaultValue={pad.body}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              autoComplete="off"
              data-gramm="false"
              data-enable-grammarly="false"
              wrap={wrap ? "soft" : "off"}
              placeholder="Type or paste here. It is saved as you type."
              onChange={(e) => {
                store.setBody(pad.id, e.currentTarget.value, e.currentTarget.selectionStart);
                follow(e.currentTarget);
              }}
              onSelect={(e) => follow(e.currentTarget)}
              onKeyDown={onKeyDown}
              onKeyUp={remember}
              onMouseUp={remember}
              onBlur={() => (remember(), store.flushLocal())}
              onScroll={remember}
            />
          )}

          <div className="scratch-foot">
            <span id="scratch-hint" className="faint">
              {mode === "panel" ? "Tab types a tab. Esc closes." : "Tab types a tab. Press Esc, then Tab, to move on."}
            </span>
            <span className="faint scratch-count">
              {counts.lines} {counts.lines === 1 ? "line" : "lines"} · {counts.chars.toLocaleString()} characters
              {near && " · close to the 1 MB limit"}
            </span>
            <span className={cx("scratch-state", snap.status)} role="status" aria-live="polite" title={stateNote}>
              <i aria-hidden /> {stateLabel}
              <span className="sr-only">. {stateNote}</span>
            </span>
          </div>
          {(snap.status === "error" || snap.status === "offline" || !snap.localOk) && <p className="scratch-note">{stateNote}</p>}
        </>
      )}
    </div>
  );
}

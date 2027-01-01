import { tryUndo } from "../lib/tryUndo";
import { Command, defaultFilter } from "cmdk";
import { BookOpenText, CalendarPlus, CalendarRange, ClipboardList, ClipboardPaste, ImageIcon, ImagePlus, FileText, Filter, FolderInput, Inbox, KeyRound, Keyboard, LayoutDashboard, Library, ListChecks, ListTodo, Lock, Monitor, Moon, NotebookPen, PanelLeft, PanelRight, Phone, Pin, Plus, Repeat, ScreenShare, Search, Sparkles, SquareCheck, SquarePen, Sun, Terminal, Workflow, Zap, RefreshCw, Table as TableIcon, PictureInPicture2, Flag, Mic, FolderKanban } from "lucide-react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type Action, commandHint, commandPhrases, parseCommand } from "../lib/commands";
import { invalidateTasks, useProjects } from "../lib/queries";
import { openProject } from "../lib/projects";
import { ask, askStore } from "../lib/ask";
import { dialogueArg, openNewDialogue } from "../lib/dialogues";
import { api, WROTE_EVENT } from "../lib/api";
import { loadMisc } from "../lib/miscPrefs";
import { boardCommands } from "../lib/boardCommands";
import { tableCommands } from "../lib/tableCommands";
import { promptOffer } from "../lib/promptRuns";
import { runCommand } from "../lib/commandRuns";
import { keyLabel, useKeymap } from "../lib/keymap";
import { restoreSnapshots, snapshotWithDue } from "../lib/bulk";
import { ALL_NAV } from "../lib/nav";
import { snippetParts } from "../lib/highlight";
import { clockTime, friendlyDate, isoDay } from "../lib/util";
import type { Task, TaskStatus } from "../lib/types";
import { DARK_PALETTES, type DarkPalette } from "../lib/theme";
import type { DocHit, SearchFound, SearchHit } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { openPrepare } from "../lib/prepareStore";
import { showBoardPicture, showPicture } from "../lib/readPicture";
import { openShare } from "../lib/shareView";
import { openSmallWindow, targetHere } from "../lib/smallWindow";
import { switchToLayout } from "../lib/layoutEdit";
import { comboLabel, shortcutsOf } from "../lib/layoutKeys";
import { IS_APPLE } from "../lib/platform";
import { allLayouts, useLayoutStore } from "../lib/layoutStore";
import { scratchPanel } from "../lib/scratchRuntime";
import { toggleSidebarPinned } from "../lib/sidebarState";
import { toggleLeftSide, toggleRightSide } from "../lib/sideFolds";
import { Dialog, Keys, Kbd } from "./primitives";
import { errorText } from "../lib/errors";
import { NEEDS_A_WORD, onlyLeftOut, SEARCH_TIP, suggestions } from "../lib/searchSyntax";

const LOCK_WORDS = "lock now locked notes boards password";
const LOCK_VAULT = "lock the vault now";

/**
 * How well a row matches what was typed. "Lock now" is offered for "lock" only: its other words must not put it under
 * a quick Enter.
 */
function rank(value: string, search: string, keywords?: string[]): number {
  const s = search.trim().toLowerCase();
  if (value.startsWith(SUGGEST_VALUE)) return 1; // a tag or person being typed: the first row
  if (value.startsWith(SUGGEST_NAME) || value.startsWith(SIMILAR)) return 0.01; // never above a real match
  if (value === LOCK_WORDS) return s.startsWith("lock") || (s.length >= 3 && "lock".startsWith(s)) ? 1 : 0;
  if (value === LOCK_VAULT && !s.startsWith("lock") && !s.includes("vault")) return 0;
  return defaultFilter!(value, search.trim(), keywords); // a row's value is trimmed: a space just typed must not hide it
}

// beginnings of a row's value, for its rank
const SUGGEST_VALUE = "complete-value ";
const SUGGEST_NAME = "complete-name ";
const SIMILAR = "similar-match ";
const NOTHING: SearchFound = { hits: [], documents: [], similar: [], similar_documents: [], pictures: [], notices: [] };

const OPEN: TaskStatus[] = ["backlog", "planned", "in_progress", "blocked"];
/** How many open tasks ⌘K can match by name (the newest first); beyond that it says so instead of "no match". */
const TASK_CAP = 1000;

/** Put a task back the way it was: state, day, start time and deadline. */
async function restoreTask(before: Task): Promise<void> {
  const bad = await restoreSnapshots([snapshotWithDue(before)]);
  if (bad) throw new Error("could not put it back");
}

/** The owner's key for a row of the menu, if it has one. */
function Hint({ id }: { id: string }) {
  const combo = keyLabel(id);
  return combo ? (
    <span className="cmd-hint">
      <Keys combo={combo} />
    </span>
  ) : null;
}

/** A search snippet with its matches highlighted. */
function Marked({ snippet }: { snippet: string }) {
  return <>{snippetParts(snippet).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>;
}

export function CommandMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Command menu" width={640}>
      {open && <MenuBody onClose={onClose} />}
    </Dialog>
  );
}

function MenuBody({ onClose }: { onClose: () => void }) {
  const ui = useUi();
  const layoutStore = useLayoutStore();
  const layoutKeys = shortcutsOf(allLayouts(layoutStore.doc), layoutStore.doc.quick);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<SearchFound>(NOTHING);
  const { hits, documents: docHits } = found;
  const { data: words } = useQuery({ queryKey: ["search-words"], queryFn: api.searchWords, staleTime: 60_000 });
  const complete = suggestions(q, words);

  // what was typed a moment before is still on its way to the server: once it is there, look again
  const [stored, setStored] = useState(0);
  useEffect(() => {
    const again = () => setStored((n) => n + 1);
    window.addEventListener(WROTE_EVENT, again);
    return () => window.removeEventListener(WROTE_EVENT, again);
  }, []);

  useEffect(() => {
    if (q.trim().length < 2) return setFound(NOTHING);
    let late = false; // an earlier answer must not replace a later one
    const t = setTimeout(() => {
      api.searchFind(q.slice(0, 200)).then((f) => !late && setFound(f)).catch(() => !late && setFound(NOTHING));
    }, 100);
    return () => {
      late = true;
      clearTimeout(t);
    };
  }, [q, stored]);

  const { data: projects = [] } = useProjects();
  // "prepare …": the meetings of the coming week and the people
  const preparing = /^prep/i.test(q.trim());
  const { data: dialogues = [] } = useQuery({ queryKey: ["dialogues"], queryFn: api.dialogues, enabled: q.trim().length > 2, staleTime: 15_000 });
  const { data: everyone = [] } = useQuery({ queryKey: ["people"], queryFn: api.people, enabled: preparing });
  const { data: week = [] } = useQuery({ queryKey: ["meetings", "prepare"], queryFn: () => api.meetings(isoDay(), isoDay(new Date(Date.now() + 7 * 86400_000))), enabled: preparing, staleTime: 15_000 });
  const coming = preparing ? week.filter((m) => !m.source_cancelled && new Date(m.end_at) > new Date()).slice(0, 60) : [];
  const qc = useQueryClient();
  const does = (id: string) => runCommand(id, { ui, qc });
  useKeymap();
  const { data: tasks = [] } = useQuery({ queryKey: ["tasks", "command-menu"], queryFn: () => api.tasks({ top_level: true, status: OPEN, order: "newest", limit: TASK_CAP }), staleTime: 15_000 });
  const { data: checklists = [] } = useQuery({ queryKey: ["checklists"], queryFn: api.checklists, staleTime: 60_000 });
  // Days and times are read by the same grammar as quick capture (on the server), not re-invented here.
  const phrases = commandPhrases(q);
  const phraseKey = phrases.join("\n");
  const { data: parsed, isFetching: parsing } = useQuery({
    queryKey: ["dates-parse", phraseKey],
    queryFn: async () => Object.fromEntries((await api.parseDates(phrases)).results.map((r, i) => [phrases[i]!, r])),
    enabled: phrases.length > 0,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const when = (phrase: string) => {
    const r = parsed?.[phrase];
    return r === undefined ? undefined : r && { day: r.day, start: r.start_time, deadline: r.deadline };
  };
  const today = isoDay(); // "today" is the workspace's day
  const action = parseCommand(q, tasks, today, checklists, when);
  // "Draw" is offered on an open board, while Smart drawing is on
  const onBoard = loadMisc().smart && /^#\/boards\/[^/?]/.test(location.hash);
  const hint = action ? null : commandHint(q, tasks, when, tasks.length >= TASK_CAP);
  // "ask …": the local model looks it up, on the Assistant page (only while that is on and usable)
  const { data: asking } = useQuery({ queryKey: ["ask-status"], queryFn: ask.status, staleTime: 30_000 });
  const question = asking?.on && !asking.why ? (/^ask[\s:]+(.{3,500})$/i.exec(q.trim())?.[1] ?? "") : "";
  const doAction = async (a: Action) => {
    try {
      // Remember how the task looked, so every action offers a real Undo.
      const before: Task | null = "task" in a ? await api.task(a.task.id).catch(() => null) : null;
      const undo = (what: string) =>
        before
          ? {
              action: {
                label: "Undo",
                onClick: () => tryUndo(() => restoreTask(before).then(() => invalidateTasks(qc)), what),
              },
            }
          : {};
      if (a.kind === "done") {
        await api.moveTask(a.task.id, { status: "done" });
        invalidateTasks(qc);
        toast.success(`Done: ${a.task.title}`, undo("Undo"));
      } else if (a.kind === "move") {
        await api.moveTask(a.task.id, { scheduled_date: a.day });
        invalidateTasks(qc);
        toast.success(`Moved “${a.task.title}” to ${friendlyDate(a.day, today)}`, {
          ...undo("Undo"),
          description: before?.timebox_start && before.scheduled_date !== a.day ? `Its ${before.timebox_start} start time was cleared.` : undefined,
        });
      } else if (a.kind === "due") {
        // A deadline: due that day. Work planned after the new deadline moves up to it, so the task is never left
        // planned past its own due day. Unplanned work stays unplanned (a deadline is not "do it today"), unless it is
        // due today or already late. The deadline and the re-plan go in ONE request: never half-applied.
        const planned = before?.scheduled_date ?? null;
        const replan = !planned ? (a.day <= today ? today : null) : planned > a.day ? a.day : null;
        await api.updateTask(a.task.id, replan ? { due_date: a.day, scheduled_date: replan } : { due_date: a.day });
        invalidateTasks(qc);
        const notes = [
          before?.due_date && before.due_date !== a.day ? `It was due ${friendlyDate(before.due_date, today)}.` : "",
          replan && planned ? `Planned for ${friendlyDate(replan, today)} (was ${friendlyDate(planned, today)}).` : "",
          replan && planned && before?.timebox_start ? `Its ${before.timebox_start} start time was cleared.` : "",
        ].filter(Boolean);
        toast.success(`“${a.task.title}” is due ${friendlyDate(a.day, today)}`, { ...undo("Undo"), description: notes.join(" ") || undefined });
      } else if (a.kind === "cleardue") {
        if (!before?.due_date) {
          toast.message(`“${a.task.title}” has no deadline`);
        } else {
          await api.updateTask(a.task.id, { due_date: null });
          invalidateTasks(qc);
          toast.success(`Deadline cleared on “${a.task.title}”`, { ...undo("Undo"), description: `It was due ${friendlyDate(before.due_date, today)}.` });
        }
      } else if (a.kind === "timebox") {
        await api.timebox(a.task.id, a.day, a.start);
        invalidateTasks(qc);
        const passed = a.day === today && a.start < clockTime(new Date());
        toast.success(`“${a.task.title}” at ${a.start} on ${friendlyDate(a.day, today)}`, { ...undo("Undo"), description: passed ? "That time has already passed today." : undefined });
      } else if (a.kind === "note") {
        const n = await api.createNote({ title: a.title, kind: "general" });
        void qc.invalidateQueries({ queryKey: ["notes"] });
        ui.navigate("notes", n.id);
      } else if (a.kind === "checklist") {
        const t = await api.applyChecklist(a.id, isoDay()); // the workspace's today, not the UTC date
        invalidateTasks(qc);
        toast.success(`“${t.title}” added`, { action: { label: "Open", onClick: () => ui.openTask(t.id) } });
      } else if (a.kind === "board") {
        const b = await api.createBoard({ title: a.title });
        void qc.invalidateQueries({ queryKey: ["boards"] });
        ui.navigate("boards", b.id);
      } else {
        // capture-style lines are previewed in quick capture before anything is saved
        ui.openCapture(a.kind === "call" ? a.line.replace(/\b(\d+)\s?(m|min|h)\b/g, (_m, n, u) => `~${n}${u === "h" ? "h" : "m"}`) : a.line);
      }
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  // One choice per opening: Enter pressed again while the menu fades out must not do it twice.
  const ran = useRef(false);
  const run = (fn: () => void) => () => {
    if (ran.current) return;
    ran.current = true;
    setTimeout(() => (ran.current = false), 500); // the menu is gone by then; one opened again starts afresh
    onClose();
    // let the dialog close before opening the next surface
    requestAnimationFrame(fn);
  };

  // For a moment after a keystroke no row is selected, and Enter would be lost: run the first match once it has settled.
  // Not while a date in the command is still being read, when the first row is not yet the command.
  const waiting = parsing && phrases.some((p) => parsed?.[p] === undefined);
  const enterEarly = (e: KeyboardEvent<HTMLDivElement>) => {
    const root = e.currentTarget;
    const picked = () => root.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]');
    if (e.key !== "Enter" || e.nativeEvent.isComposing || picked()) return;
    e.preventDefault();
    if (waiting) return;
    const input = root.querySelector<HTMLInputElement>("[cmdk-input]");
    const typed = input?.value;
    setTimeout(() => {
      if (input?.value !== typed) return; // the text changed since that Enter: it was not meant for this
      (picked() ?? root.querySelector<HTMLElement>("[cmdk-group]:not([hidden]) [cmdk-item]"))?.click();
    }, 120);
  };

  // A page whose name starts with what was typed is the first row, so "notes" or "board" and Enter open that page.
  // It has a group of its own at the top: the rows of the other groups keep their order whatever their score.
  const typedName = q.trim().toLowerCase();
  const named = typedName.length >= 2 ? ALL_NAV.filter((n) => n.label.toLowerCase().startsWith(typedName)) : [];
  // a project is found by its name (any word of it) and opens its page
  const projectsFound = typedName.length >= 2 ? projects.filter((p) => ` ${p.name.toLowerCase()}`.includes(` ${typedName}`)).slice(0, 5) : [];
  // the command typed exactly comes first too, also above search results
  const lockFirst = typedName.length >= 3 && ("lock".startsWith(typedName) || typedName === "lock now");
  const lockItem = (
    <Command.Item value={LOCK_WORDS} onSelect={run(() => does("cmd.lock-app"))}>
      <Lock /> Lock now <Hint id="cmd.lock-app" />
    </Command.Item>
  );
  const commandsFirst = typedName.length >= 4 && "commands".startsWith(typedName);
  const commandsItem = (
    <Command.Item value="commands snippets fill in blanks ssh git curl copy" onSelect={run(() => does("cmd.commands"))}>
      <Terminal /> Commands… <Hint id="cmd.commands" />
    </Command.Item>
  );
  const goTo = (n: (typeof ALL_NAV)[number]) => (
    <Command.Item key={n.id} value={`go to ${n.label}`} onSelect={run(() => ui.navigate(n.id))}>
      <n.icon /> {n.label}
      <span className="cmd-hint">{n.phase ? n.phase : keyLabel(`go.${n.id}`) ? <Keys combo={keyLabel(`go.${n.id}`)} /> : null}</span>
    </Command.Item>
  );

  const hitRow = (h: SearchHit, mark: string) => (
    <Command.Item
      key={`${mark}${h.entity_type}-${h.entity_id}`}
      value={`${mark}${h.title} ${h.entity_id} ${q}`}
      onSelect={run(() =>
        h.entity_type === "task" ? ui.openTask(h.entity_id) : h.entity_type === "page" ? ui.navigate("book", h.entity_id) : h.entity_type === "board" ? ui.navigate("boards", h.entity_id) : ui.navigate("notes", h.entity_id),
      )}
    >
      {h.entity_type === "task" ? <SquareCheck /> : h.entity_type === "page" ? <BookOpenText /> : h.entity_type === "board" ? <LayoutDashboard /> : <FileText />}
      <span>{h.title}</span>
      {(h.entity_type === "note" || h.entity_type === "board") && h.snippet.trim() && <span className="cmd-snippet"><Marked snippet={h.snippet} /></span>}
      <span className="cmd-hint">{h.home ?? h.entity_type}</span>
    </Command.Item>
  );
  const passageRow = (h: DocHit, mark: string) => (
    <Command.Item key={`${mark}${h.chunk_id}`} value={`${mark}${h.document_title} ${h.chunk_id} ${q}`} onSelect={run(() => ui.navigate("knowledge", `${h.document_id}~${h.chunk_id}`))}>
      <Library />
      <span>{h.document_title}</span>
      <span className="cmd-snippet"><Marked snippet={h.snippet} /></span>
      <span className="cmd-hint">p. {h.page_start ?? "–"}</span>
    </Command.Item>
  );

  return (
    <Command label="Command menu" shouldFilter filter={rank} loop onKeyDown={enterEarly}>
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input value={q} onValueChange={setQ} placeholder="Search, or do: done …, move … to tomorrow, due … fri, timebox … 2pm, note …, board …, call …" autoFocus />
      </div>
      <Command.List>
        <Command.Empty>
          No results for “{q}”.
          <div className="faint" style={{ marginTop: 4 }}>{onlyLeftOut(q) ? NEEDS_A_WORD : (hint ?? SEARCH_TIP)}</div>
        </Command.Empty>

        {lockFirst && <Command.Group heading="Command">{lockItem}</Command.Group>}

        {commandsFirst && <Command.Group heading="Command">{commandsItem}</Command.Group>}

        {named.length > 0 && <Command.Group heading="Page">{named.map(goTo)}</Command.Group>}

        {projectsFound.length > 0 && (
          <Command.Group heading="Projects">
            {projectsFound.map((p) => (
              <Command.Item key={p.id} value={`${p.name} project ${p.id}`} onSelect={run(() => openProject(p.id))}>
                {p.emoji ? <span aria-hidden>{p.emoji}</span> : <FolderKanban />} {p.name}
                <span className="cmd-hint">project</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {q.trim().length > 2 && dialogues.length > 0 && (
          <Command.Group heading="Dialogues">
            {dialogues.map((d) => (
              <Command.Item key={d.id} value={`${d.title} review dialogue ${d.person} ${d.id}`} onSelect={run(() => ui.navigate("reviews", dialogueArg(d.id)))}>
                <CalendarRange /> {d.title}
                <span className="cmd-hint">{friendlyDate(d.day)}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {preparing && (
          <Command.Group heading="Prepare">
            {coming.map((m) => (
              <Command.Item key={m.id} value={`prepare meeting ${m.title} ${m.people.join(" ")} ${m.id}`} onSelect={run(() => openPrepare({ meetingId: m.id }))}>
                <ClipboardList /> {m.title}
                <span className="cmd-hint">{friendlyDate(isoDay(new Date(m.start_at)))}</span>
              </Command.Item>
            ))}
            {everyone.map((p) => (
              <Command.Item key={p.id} value={`prepare 1:1 one-to-one with ${p.name} ${p.id}`} onSelect={run(() => openPrepare({ personId: p.id }))}>
                <ClipboardList /> 1:1 with {p.name}
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {question && (
          <Command.Group heading="Ask">
            <Command.Item value={`ask ${q}`} onSelect={run(() => (askStore.later(question), ui.navigate("ai")))} className="cmd-do">
              <Sparkles /> <span>Ask: {question}</span>
              <span className="cmd-hint">looks it up</span>
            </Command.Item>
          </Command.Group>
        )}

        {action && (
          <Command.Group heading="Do">
            <Command.Item value={`do ${q}`} onSelect={run(() => void doAction(action))} className="cmd-do">
              <Zap /> <span>{action.label}</span>
              <span className="cmd-hint">Enter</span>
            </Command.Item>
          </Command.Group>
        )}

        {complete.length > 0 && (
          <Command.Group heading="Narrow the search">
            {complete.map((s) => (
              <Command.Item key={s.label} value={`${s.value ? SUGGEST_VALUE : SUGGEST_NAME}${s.label}`} onSelect={() => setQ(s.text)}>
                <Filter /> <span>{s.label}</span>
                <span className="cmd-hint">{s.hint}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {hits.length > 0 && <Command.Group heading="Results">{hits.map((h) => hitRow(h, ""))}</Command.Group>}

        {docHits.length > 0 && <Command.Group heading="Documents">{docHits.map((h) => passageRow(h, ""))}</Command.Group>}

        {(found.pictures?.length ?? 0) > 0 && (
          <Command.Group heading="In pictures">
            {found.pictures!.map((h) => (
              <Command.Item
                key={`pic-${h.picture}`}
                value={`pic ${h.title} ${h.picture} ${q}`}
                onSelect={run(() => {
                  ui.navigate(h.entity_type === "board" ? "boards" : "notes", h.entity_id);
                  if (h.entity_type === "note") showPicture(h.picture);
                  else showBoardPicture(h.entity_id, h.picture);
                })}
              >
                <ImageIcon />
                <span>{h.title}</span>
                <span className="cmd-snippet">
                  <Marked snippet={h.snippet} />
                </span>
                <span className="cmd-hint">in a picture</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {found.similar.length + found.similar_documents.length > 0 && (
          <Command.Group heading="Similar (spelled a little differently)">
            {found.similar.map((h) => hitRow(h, SIMILAR))}
            {found.similar_documents.map((h) => passageRow(h, SIMILAR))}
          </Command.Group>
        )}

        {found.notices.length > 0 && (
          <div className="search-notices" role="status">
            {found.notices.map((n) => (
              <div key={n}>{n}</div>
            ))}
          </div>
        )}

        <Command.Group heading="Actions">
          <Command.Item value="prepare for a meeting or one-to-one 1:1" onSelect={() => setQ("prepare ")}>
            <ClipboardList /> Prepare for a meeting…
          </Command.Item>
          <Command.Item value="new review or dialogue development performance conversation" onSelect={run(() => (ui.navigate("reviews", "dialogues"), openNewDialogue()))}>
            <CalendarRange /> New review or dialogue
          </Command.Item>
          <Command.Item value="new task capture" onSelect={run(() => ui.openCapture())}>
            <Plus /> New task or capture <Hint id="app.capture" />
          </Command.Item>
          <Command.Item value="paste a screenshot picture image clipboard" onSelect={run(() => does("cmd.paste-screenshot"))}>
            <ClipboardPaste /> Paste a screenshot <Hint id="cmd.paste-screenshot" />
          </Command.Item>
          <Command.Item value="picture from a file image upload" onSelect={run(() => does("cmd.picture-file"))}>
            <ImagePlus /> Picture from a file <Hint id="cmd.picture-file" />
          </Command.Item>
          <Command.Item value="new meeting add schedule one-time" onSelect={run(() => does("cmd.new-meeting"))}>
            <CalendarPlus /> New meeting <Hint id="cmd.new-meeting" />
          </Command.Item>
          <Command.Item value="new recurring meeting series repeat weekly daily" onSelect={run(() => does("cmd.new-recurring-meeting"))}>
            <Repeat /> New recurring meeting <Hint id="cmd.new-recurring-meeting" />
          </Command.Item>
          {onBoard && (
            <Command.Item value="draw a diagram flowchart tree from words" onSelect={run(() => does("cmd.draw"))}>
              <Workflow /> Draw a diagram <Hint id="cmd.draw" />
            </Command.Item>
          )}
          {promptOffer() && (
            <Command.Item value="run a prompt on this note prompt book ai" onSelect={run(promptOffer()!)}>
              <Sparkles /> Run a prompt on this note…
            </Command.Item>
          )}
          {document.querySelector(".prompt-proposal") && (
            <Command.Item value="go to the proposal prompt" onSelect={run(() => void setTimeout(() => document.querySelector<HTMLElement>(".prompt-proposal")?.focus(), 60))}>
              <Sparkles /> Go to the proposal
            </Command.Item>
          )}
          {tableCommands().map((t) => (
            <Command.Item key={t.label} value={t.label} onSelect={run(t.run)}>
              <TableIcon /> {t.label}
            </Command.Item>
          ))}
          {boardCommands().map((b) => (
            // a window is opened straight from the key press, or the browser blocks it
            <Command.Item key={b.label} value={`${b.label} on this board`} onSelect={b.label.startsWith("Share view") ? () => (onClose(), b.run()) : run(b.run)}>
              <LayoutDashboard /> {b.label}
            </Command.Item>
          ))}
          <Command.Item value="share view new empty board sketch present draw only" onSelect={() => { onClose(); void openShare(null); /* at once: a later window is blocked */ }}>
            <ScreenShare /> Share view: new empty board {keyLabel("app.share") && <span className="cmd-hint">on a board: <Keys combo={keyLabel("app.share")} /></span>}
          </Command.Item>
          <Command.Item value="checklists templates release onboarding" onSelect={run(() => does("cmd.checklists"))}>
            <ListChecks /> Checklists… <Hint id="cmd.checklists" />
          </Command.Item>
          {!lockFirst && lockItem}
          {!commandsFirst && commandsItem}
          <Command.Item value="new vault entry password login key secret add" onSelect={run(() => does("cmd.new-vault-entry"))}>
            <KeyRound /> New vault entry <Hint id="cmd.new-vault-entry" />
          </Command.Item>
          <Command.Item value={LOCK_VAULT} onSelect={run(() => does("cmd.lock-vault"))}>
            <Lock /> Lock the vault <Hint id="cmd.lock-vault" />
          </Command.Item>
          <Command.Item value="scratchpad scratch pad notepad drafts commands" onSelect={run(scratchPanel.open)}>
            <SquarePen /> Scratchpad (open over this page) <Hint id="app.scratch" />
          </Command.Item>
          {/* at once, not after a frame: a window opens only straight from the key or the click */}
          <Command.Item value="small window scratchpad on top floating mini picture in picture" onSelect={() => (onClose(), openSmallWindow({ kind: "scratch" }))}>
            <PictureInPicture2 /> Scratchpad in a small window <Hint id="cmd.scratch-small" />
          </Command.Item>
          {targetHere(location.hash).kind === "note" && (
            <Command.Item value="small window this note on top floating mini picture in picture" onSelect={() => (onClose(), openSmallWindow(targetHere(location.hash)))}>
              <PictureInPicture2 /> This note in a small window <Hint id="app.small" />
            </Command.Item>
          )}
          <Command.Item value="tidy the inbox weekly notes file sort" onSelect={run(() => does("cmd.tidy"))}>
            <Inbox /> Tidy the Inbox <Hint id="cmd.tidy" />
          </Command.Item>
          <Command.Item value="log a call" onSelect={run(() => does("cmd.log-call"))}>
            <Phone /> Log a call <Hint id="cmd.log-call" />
          </Command.Item>
          <Command.Item value="voice note record dictate microphone" onSelect={run(() => does("cmd.voice-note"))}>
            <Mic /> Voice note <Hint id="cmd.voice-note" />
          </Command.Item>
          <Command.Item value="new idea inbox" onSelect={run(() => does("cmd.new-idea"))}>
            <NotebookPen /> New idea <Hint id="cmd.new-idea" />
          </Command.Item>
          {/^#\/notes\/[0-9a-f-]{20,}/i.test(location.hash) && (
            <Command.Item value="move this note to folder home project area archive library inbox" onSelect={run(() => does("cmd.move-note"))}>
              <FolderInput /> Move this note to… <Hint id="cmd.move-note" />
            </Command.Item>
          )}
          <Command.Item value="check for updates upgrade new version software update" onSelect={run(() => does("cmd.updates"))}>
            <RefreshCw /> Check for updates <Hint id="cmd.updates" />
          </Command.Item>
          <Command.Item value="keyboard shortcuts help" onSelect={run(ui.openShortcuts)}>
            <Keyboard /> Keyboard shortcuts <Hint id="app.help" />
          </Command.Item>
        </Command.Group>

        <Command.Group heading="Go to">
          {ALL_NAV.filter((n) => !named.includes(n)).map(goTo)}
          <Command.Item value="go to open points" keywords={["checklist", "unticked", "notes"]} onSelect={run(() => does("cmd.open-points"))}>
            <ListTodo /> Open points <Hint id="cmd.open-points" />
          </Command.Item>
          <Command.Item value="go to marks" keywords={["important", "question", "decision", "follow up", "notes"]} onSelect={run(() => does("cmd.marks"))}>
            <Flag /> Marks <Hint id="cmd.marks" />
          </Command.Item>
        </Command.Group>

        <Command.Group heading="Layout">
          {(
            [
              ["always", "Sidebar: always shown", "sidebar always show left navigation"],
              ["hover", "Sidebar: show on hover", "sidebar hover auto hide reveal left edge"],
              ["icons", "Sidebar: icons only", "sidebar icons rail narrow collapse"],
            ] as const
          ).map(([mode, label, words]) => (
            <Command.Item key={mode} value={words} onSelect={run(() => does(`cmd.sidebar-${mode}`))}>
              <PanelLeft /> {label} <Hint id={`cmd.sidebar-${mode}`} />
            </Command.Item>
          ))}
          <Command.Item value="sidebar fold unfold collapse expand left side" onSelect={run(toggleLeftSide)}>
            <PanelLeft /> Sidebar: fold / unfold <Hint id="app.sidebar" />
          </Command.Item>
          <Command.Item value="gadgets fold unfold collapse expand right side dock panel" onSelect={run(toggleRightSide)}>
            <PanelRight /> Gadgets on the right: fold / unfold <Hint id="app.dock" />
          </Command.Item>
          <Command.Item value="sidebar pin unpin toggle open hover" onSelect={run(toggleSidebarPinned)}>
            <Pin /> Sidebar: pin / unpin (Show on hover)
          </Command.Item>
          {(
            [
              ["shown", "Right dock: always shown", "dock gadgets right panel always show"],
              ["hover", "Right dock: show on hover", "dock gadgets right panel hover reveal"],
              ["hidden", "Right dock: hidden", "dock gadgets right panel hide"],
            ] as const
          ).map(([mode, label, words]) => (
            <Command.Item key={mode} value={words} onSelect={run(() => does(`cmd.dock-${mode}`))}>
              <PanelRight /> {label} <Hint id={`cmd.dock-${mode}`} />
            </Command.Item>
          ))}
          <Command.Item value="edit layout widgets arrange resize move customise customize grid tabs" onSelect={run(() => does("cmd.edit-layout"))}>
            <LayoutDashboard /> Edit layout… <Hint id="cmd.edit-layout" />
          </Command.Item>
          {allLayouts(layoutStore.doc).map((l) => (
            <Command.Item key={l.id} value={`layout switch use ${l.name} ${l.id === layoutStore.activeId ? "current active" : ""}`} onSelect={run(() => switchToLayout(l.id))}>
              <LayoutDashboard /> Layout: {l.name}
              {(l.id === layoutStore.activeId || layoutKeys.has(l.id)) && (
                <span className="cmd-hint">
                  {l.id === layoutStore.activeId && "in use "}
                  {layoutKeys.has(l.id) && <Keys combo={comboLabel(layoutKeys.get(l.id)!, IS_APPLE)} />}
                </span>
              )}
            </Command.Item>
          ))}
          <Command.Item value="layouts settings manage duplicate rename export import screen size" onSelect={run(() => does("cmd.layouts"))}>
            <LayoutDashboard /> Layouts settings… <Hint id="cmd.layouts" />
          </Command.Item>
          <Command.Item value="settings sidebar layout navigation items reorder" onSelect={run(() => does("cmd.sidebar-settings"))}>
            <PanelLeft /> Sidebar settings… <Hint id="cmd.sidebar-settings" />
          </Command.Item>
        </Command.Group>

        <Command.Group heading="Appearance">
          {(
            [
              ["light", "Light theme", Sun],
              ["dark", "Dark theme", Moon],
              ["system", "System theme", Monitor],
            ] as const
          ).map(([mode, label, Icon]) => (
            <Command.Item key={mode} value={`theme ${label}`} onSelect={run(() => does(`cmd.theme-${mode}`))}>
              <Icon /> {label} <Hint id={`cmd.theme-${mode}`} />
            </Command.Item>
          ))}
          {(Object.keys(DARK_PALETTES) as DarkPalette[]).map((d) => (
            <Command.Item key={d} value={`theme dark palette ${DARK_PALETTES[d].label}`} onSelect={run(() => does(`cmd.palette-${d}`))}>
              <Moon /> Dark · {DARK_PALETTES[d].label}
              <span className="cmd-hint">{DARK_PALETTES[d].hint} {keyLabel(`cmd.palette-${d}`) && <Keys combo={keyLabel(`cmd.palette-${d}`)} />}</span>
            </Command.Item>
          ))}
        </Command.Group>
      </Command.List>
      <div className="cmdk-footer">
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
        <span><Kbd>↵</Kbd> open</span>
        <span><Kbd>esc</Kbd> close</span>
      </div>
    </Command>
  );
}

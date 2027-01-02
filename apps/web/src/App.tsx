import { BlanksHost } from "./components/blanks/BlanksHost";
import { TASK_HREF } from "./lib/taskLinks";
import { ResumeKept } from "./components/ResumeKept";
import { TidyInbox } from "./components/tidy/TidyInbox";
import { motion } from "framer-motion";
import { Ellipsis, NotebookPen, PanelLeft, Plus, Search, Sun, Inbox } from "lucide-react";
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DrawingOverlay } from "./components/drawing/DrawingOverlay";
import { CommandMenu } from "./components/CommandMenu";
import { QuickCapture } from "./components/QuickCapture";
import { ShotHost } from "./components/ShotHost";
import { SpokenLeft } from "./components/SpokenLeft";
import { VoiceButton } from "./components/voice/VoiceButton";
import { VoiceHost } from "./components/voice/VoiceHost";
import "./styles/speak.css";
import { RightRail } from "./components/RightRail";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { ScratchPanel } from "./components/scratch/ScratchPanel";
import { scratchPanel, scratchStore } from "./lib/scratchRuntime";
import { Sidebar } from "./components/Sidebar";
import { TaskSheet } from "./components/TaskSheet";
import { WithDialog } from "./components/with/WithDialog";
import { NewDialogueDialog } from "./components/dialogues/NewDialogue";
import { PrepareSheet } from "./components/prepare/PrepareSheet";
import { ALL_NAV } from "./lib/nav";
import { type ScheduleOptions, UiContext, type UiActions, type ViewId } from "./lib/ui-store";
import { cx } from "./lib/util";
import { ComingSoonView } from "./views/ComingSoonView";
import { BacklogView, UpcomingView } from "./views/ListViews";
import { MeetingsView } from "./views/MeetingsView";
import { PromptBookView } from "./views/PromptBookView";
import { AssistantView } from "./views/AssistantView";
import { BoardView } from "./views/BoardView";
import { CareerView } from "./views/CareerView";
import { GoalsView } from "./views/GoalsView";
import { InsightsView } from "./views/InsightsView";
import { ScheduledWorkflowRunner, WorkflowsView } from "./views/WorkflowsView";
import { RecoveryNotice } from "./components/RecoveryNotice";
import { LockCover, UnlockDialog } from "./components/Lock";
import { BoardAt } from "./components/boardAt";
import { PeopleView } from "./views/PeopleView";
import { MandalaView } from "./views/MandalaView";
import { RenewalsView } from "./views/RenewalsView";
import { VaultView } from "./views/VaultView";
import { VaultClip } from "./components/vault/VaultClip";
import { runVault } from "./lib/vault";
import { useGadgetPrefs } from "./lib/gadgets";
import { ReminderRunner } from "./components/Reminders";
import { ReviewsView } from "./views/ReviewsView";
import { SkillsView } from "./views/SkillsView";
import { KnowledgeView } from "./views/KnowledgeView";
import { SprintView } from "./views/SprintView";
import { RoadmapView } from "./views/RoadmapView";
import { WeekView } from "./views/WeekView";
import { LogCallDialog, type CallDraft } from "./components/meetings";
import { ScheduleMeetingDialog } from "./components/ScheduleMeeting";
import { toggleFocusMode, useFocusMode } from "./lib/weekPrefs";
import { LeftoverDraftBar } from "./components/LeftoverDraftBar";
import { adoptServerLayouts, cancelEdit, draftChanged, getLayoutStore, isEditing, useEditing } from "./lib/layoutStore";
import { LayoutEditBar, LeaveEditDialog } from "./components/LayoutEditBar";
import { useAppearance } from "./lib/theme";
import { panelHeld, useEdgeReveal } from "./lib/edgeReveal";
import { toggleLeftSide, toggleRightSide } from "./lib/sideFolds";
import { toggleSidebarPinned, useSidebarPinned } from "./lib/sidebarState";
import { useZoomShortcuts } from "./lib/zoom";
import { layoutForPress, switchToLayout } from "./lib/layoutEdit";
import { appAction, endChord, pressed, setOverrides } from "./lib/keymap";
import { type CommandContext, runCommand } from "./lib/commandRuns";
import { SmallWindowHost } from "./components/small/SmallWindow";
import { targetHere, toggleSmallWindow } from "./lib/smallWindow";
import { openShare } from "./lib/shareView";
import { parseBoardArg } from "./lib/boardAt";
import { SeasonDecor } from "./components/SeasonDecor";
import { ChecklistsDialog } from "./components/Checklists";
import { MoreMenu } from "./components/MoreMenu";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { api } from "./lib/api";
import { queryClient, useSettings } from "./lib/queries";
import { cachedTimeZone, getWorkspaceTimeZone, setWorkspaceTimeZone } from "./lib/util";
import { ProjectPage } from "./views/ProjectPage";
import { ProjectsView } from "./views/ProjectsView";
import { ScratchView } from "./views/ScratchView";
import { SettingsView } from "./views/SettingsView";
import { TodayView } from "./views/TodayView";

// The rich-text editor is heavy; load it only when Notes is opened.
const NotesView = lazy(() => import("./views/NotesView").then((m) => ({ default: m.NotesView })));

function routeFromHash(): { view: ViewId; arg?: string } {
  const [first, raw] = window.location.hash.replace(/^#\/?/, "").split("/");
  const view = first === "project" ? "projects" : first; // #/project/<id>: one project's page, under Projects
  const found = ALL_NAV.find((n) => n.id === view);
  let arg = raw || undefined;
  try {
    arg = raw ? decodeURIComponent(raw) : undefined; // e.g. a question from the Assistant gadget
  } catch {
    /* malformed escape: use it as is */
  }
  return { view: found ? found.id : "today", arg };
}

/** The edit bar, told whether the grid is down to one column (a narrow window) so it can say why widgets cannot be moved. */
function LayoutEditBarHost() {
  const [narrow, setNarrow] = useState(false);
  const [fewer, setFewer] = useState(false);
  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    const read = () => {
      const g = document.querySelector<HTMLElement>(".lw-grid");
      setNarrow(!!g && g.dataset.cols !== "12");
      setFewer(!!g && g.dataset.cols !== g.dataset.realCols);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(main);
    // the grid comes later than the bar, and changes its columns without the page changing its size
    const mo = new MutationObserver(read);
    mo.observe(main, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-cols", "data-real-cols"] });
    return () => (ro.disconnect(), mo.disconnect());
  }, []);
  return <LayoutEditBar narrow={narrow} fewer={fewer} />;
}

export function App() {
  const [{ view, arg }, setRoute] = useState(routeFromHash);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [capture, setCapture] = useState<{ open: boolean; initial?: string }>({ open: false });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [callDraft, setCallDraft] = useState<CallDraft | null>(null);
  const [schedule, setSchedule] = useState<ScheduleOptions | null>(null);
  const [checklistsOpen, setChecklistsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  useZoomShortcuts(); // Ctrl/Cmd+Alt+= / - / 0
  const [appearance] = useAppearance();
  const pinned = useSidebarPinned();
  const editingLayout = useEditing();
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  // "Show on hover": the sidebar is an overlay unless it is pinned; a pinned sidebar is docked like "Always shown". Edit layout shows both in full.
  const sidebarMode = editingLayout || (appearance.sidebar === "hover" && pinned) ? "always" : appearance.sidebar;
  const sb = useEdgeReveal(sidebarMode === "hover", () => panelHeld(".sidebar"));
  const dockMode = editingLayout ? "shown" : appearance.dock;
  const dock = useEdgeReveal(dockMode === "hover", () => panelHeld(".rail"));
  const shellRef = useRef<HTMLDivElement>(null);
  const { data: settings, isPending: settingsPending } = useSettings();
  if (settings) setWorkspaceTimeZone(settings.timezone);
  const serverLayouts = settings?.layouts;
  useEffect(() => {
    // the stored layouts arrived (or changed after a restore): a reason to compare them with what this window has
    if (settings) adoptServerLayouts(serverLayouts ?? {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings === undefined, JSON.stringify(serverLayouts ?? null)]);
  // no remembered zone and the settings are not here yet: "today" would be the browser's day, so wait for them
  const zoneKnown = !!settings || !settingsPending || cachedTimeZone() !== undefined;
  const confirmedZone = settings?.timezone_confirmed;
  useEffect(() => {
    // First run: adopt this device's time zone, unless one was already chosen. Asked once.
    if (confirmedZone !== false) return;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone) return;
    api
      .detectTimezone(zone)
      .then((s) => {
        queryClient.setQueryData(["settings"], s);
        setWorkspaceTimeZone(s.timezone);
        void queryClient.invalidateQueries();
      })
      .catch(() => undefined); // an unknown zone name: keep the default; Settings can change it
  }, [confirmedZone]);
  useEffect(() => {
    scratchStore(); // recovers text left unsaved by the last session and sends it, even if the pad is never opened
  }, []);
  useEffect(() => {
    if (view === "scratch") scratchPanel.close(); // the page is the pad
  }, [view]);

  const navigate = useCallback((v: ViewId, a?: string) => {
    window.location.hash = a ? `/${v}/${encodeURIComponent(a)}` : `/${v}`;
  }, []);

  const ui = useMemo<UiActions>(
    () => ({
      navigate,
      openTask: setTaskId,
      openCapture: (initial) => setCapture({ open: true, initial }),
      openPalette: () => setPaletteOpen(true),
      openShortcuts: () => setShortcutsOpen(true),
      openLogCall: (draft) => setCallDraft(draft ?? {}),
      openScheduleMeeting: (opts) => setSchedule(opts ?? {}),
      openChecklists: () => setChecklistsOpen(true),
    }),
    [navigate],
  );

  useEffect(() => {
    const onHash = (e?: HashChangeEvent) => {
      // a task link of a note followed outside the editor (an embed, a copied address): the task opens over the page
      const task = TASK_HREF.exec(window.location.hash)?.[1];
      if (task) {
        const back = e?.oldURL.split("#")[1];
        window.history.replaceState(null, "", back && !TASK_HREF.test(`#${back}`) ? `#${back}` : "#/today");
        setTaskId(task);
        setRoute(routeFromHash());
        return;
      }
      const next = routeFromHash();
      // Edit layout lives on Today: going anywhere else asks what to do with the changes first
      if (isEditing() && next.view !== "today") {
        const target = window.location.hash;
        window.history.replaceState(null, "", "#/today");
        if (draftChanged(getLayoutStore().draft)) setLeaveTo(target);
        else {
          cancelEdit();
          window.location.hash = target;
        }
        return;
      }
      setRoute(next);
    };
    window.addEventListener("hashchange", onHash);
    if (TASK_HREF.test(window.location.hash)) onHash(); // the page was opened at a task's address
    if (isEditing() && routeFromHash().view !== "today") window.location.hash = "#/today"; // a reload in edit mode comes back to the page being edited
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // the owner's own keys, from the workspace settings
  useEffect(() => void (settings && setOverrides(settings.shortcuts)), [settings]);
  const commandContext = useRef<CommandContext>(null!);
  commandContext.current = { ui, qc: queryClient };

  // before the first paint: a key pressed as soon as the app is on screen counts
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // every key here comes from the one list of actions, with the owner's own keys over it (lib/keymap)
      if (pressed(e, "app.palette")) {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      // Scratchpad: a held key does not toggle it again and again
      if (pressed(e, "app.scratch") || pressed(e, "app.scratch2")) {
        e.preventDefault();
        if (!e.repeat && !document.querySelector('[role="dialog"], .board-shell.presenting')) {
          if (view === "scratch") window.dispatchEvent(new Event("ppos-scratch-focus"));
          else scratchPanel.toggle();
        }
        return;
      }
      // Share view: the open board on its own, else a new empty one
      if (pressed(e, "app.share")) {
        e.preventDefault();
        if (!e.repeat && !isEditing() && !document.querySelector('[role="dialog"], .board-shell.presenting')) void openShare(view === "boards" && arg ? parseBoardArg(arg).boardId! : null);
        return;
      }
      // the small window: from a click or a key press only, so at once
      if (pressed(e, "app.small")) {
        e.preventDefault();
        if (!e.repeat && !document.querySelector('[role="dialog"], .board-shell.presenting')) toggleSmallWindow(targetHere(window.location.hash));
        return;
      }
      // a layout's own shortcut: also while typing (it needs two modifiers), not over a dialog or while editing a layout
      const layout = layoutForPress(e);
      if (layout) {
        e.preventDefault();
        if (!e.repeat && !isEditing() && !document.querySelector('[role="dialog"], .board-shell.presenting')) switchToLayout(layout);
        return;
      }
      // while presenting, the plain keys are the show's (G is its grid: "G then S" must not leave for another screen)
      if (document.querySelector(".board-shell.presenting")) return;
      const overlayOpen = moreOpen || capture.open || paletteOpen || shortcutsOpen || taskId !== null || callDraft !== null || schedule !== null;
      if (overlayOpen) return;
      if (pressed(e, "app.sidebar")) {
        e.preventDefault();
        toggleLeftSide();
        return;
      }
      if (pressed(e, "app.dock")) {
        e.preventDefault();
        toggleRightSide();
        return;
      }
      // "go to" and commands first, so that the second key of "g c" is not also "c"
      const hit = appAction(e, (a) => a.id.startsWith("go.") || a.id.startsWith("cmd."));
      if (hit) {
        e.preventDefault();
        endChord();
        if (e.repeat) return;
        if (hit.id.startsWith("go.")) navigate(hit.id.slice(3) as ViewId);
        else runCommand(hit.id, commandContext.current);
      } else if (pressed(e, "app.capture")) {
        e.preventDefault();
        setCapture({ open: true });
      } else if (pressed(e, "app.help")) {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (pressed(e, "app.search")) {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (view === "week" && pressed(e, "app.week-focus")) {
        e.preventDefault();
        toggleFocusMode(); // Week focus mode: hides the sidebar, the dock and the Topics panel
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, view, arg, moreOpen, capture.open, paletteOpen, shortcutsOpen, taskId, callDraft, schedule, sb, dock]);

  // Escape hides an open hover panel, in the capture phase and only when no dialog or menu is open (that Escape belongs to it).
  // It stops there, so nothing else (Settings going back, a dialog closing) also reacts to the same key press.
  const panels = useRef({ sb, dock, overlay: false });
  panels.current = { sb, dock, overlay: moreOpen || capture.open || paletteOpen || shortcutsOpen || taskId !== null || callDraft !== null || schedule !== null || checklistsOpen };
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      const p = panels.current;
      if (e.key !== "Escape" || (!p.sb.open && !p.dock.open) || p.overlay || document.querySelector('[role="dialog"]')) return;
      const inside = document.activeElement instanceof Element && document.activeElement.closest(".sidebar, .rail");
      e.preventDefault();
      e.stopImmediatePropagation();
      p.sb.hide();
      p.dock.hide();
      if (inside) document.getElementById("main")?.focus();
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, []);

  useEffect(() => runVault(), []);

  const gadgets = useGadgetPrefs();
  const current = ALL_NAV.find((n) => n.id === view)!;
  let page: JSX.Element;
  if (current.phase) page = <ComingSoonView view={view} />;
  else if (view === "today") page = <TodayView initialDay={arg} />;
  else if (view === "board") page = <BoardView />;
  else if (view === "upcoming") page = <UpcomingView />;
  else if (view === "week") page = <WeekView initialTab={arg === "review" ? "review" : "plan"} />;
  else if (view === "sprint") page = <SprintView />;
  else if (view === "roadmap") page = <RoadmapView />;
  else if (view === "meetings") page = <MeetingsView />;
  else if (view === "book") page = <PromptBookView pageId={arg} />;
  else if (view === "knowledge") page = <KnowledgeView arg={arg} />;
  else if (view === "career") page = <CareerView />;
  else if (view === "goals") page = <GoalsView />;
  else if (view === "skills") page = <SkillsView />;
  else if (view === "reviews") page = <ReviewsView reviewId={arg} />;
  else if (view === "analytics") page = <InsightsView />;
  else if (view === "ai") page = <AssistantView initialQuestion={arg} />;
  else if (view === "workflows") page = <WorkflowsView runId={arg} />;
  else if (view === "boards") page = <BoardAt arg={arg} />;
  else if (view === "people") page = <PeopleView personId={arg} />;
  else if (view === "vault") page = <VaultView />;
  else if (view === "mandala") page = <MandalaView arg={arg} />;
  else if (view === "renewals") page = <RenewalsView />;
  else if (view === "backlog") page = <BacklogView />;
  else if (view === "projects") page = arg && arg !== "side-by-side" ? <ProjectPage key={arg} id={arg} /> : <ProjectsView side={arg === "side-by-side"} />;
  else if (view === "notes") page = <NotesView noteId={arg} />;
  else if (view === "scratch") page = <ScratchView />;
  else page = <SettingsView section={arg} />;

  const slimRail = !editingLayout && gadgets.isCollapsed(view);
  const focusMode = useFocusMode();

  // the dock's scrollbar-free edge: the hot zone on the right must not cover the page's own scrollbar
  useEffect(() => {
    const main = document.getElementById("main");
    const shell = shellRef.current;
    if (!main || !shell) return;
    const measure = () => shell.style.setProperty("--main-sb", `${main.offsetWidth - main.clientWidth}px`);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    if (main.firstElementChild) ro.observe(main.firstElementChild);
    const t = window.setTimeout(measure, 400);
    return () => {
      ro.disconnect();
      window.clearTimeout(t);
    };
  }, [view, dockMode]);

  // The edges are found from the pointer position, not from covering elements, so clicks, drags, the wheel and the page's own
  // scrollbar are never blocked. A mouse at the left edge (4 px) or on the panel keeps the sidebar open; the right edge is the last
  // pixels of the window (the page's scrollbar sits just inside them).
  const track = (clientX: number, el: Element | null, immediate = false) => {
    if (sidebarMode === "hover") (clientX <= 4 || el?.closest(".sidebar") ? sb.enter(immediate) : sb.leave());
    if (dockMode === "hover") {
      const sbw = parseFloat(shellRef.current?.style.getPropertyValue("--main-sb") || "0") || 0;
      const edge = sbw > 0 ? 2 : 4;
      (clientX >= window.innerWidth - edge || el?.closest(".rail") ? dock.enter() : dock.leave());
    }
  };
  const onShellMove = (e: React.PointerEvent) => {
    if (e.pointerType === "touch" || window.matchMedia?.("(hover: none)").matches) return; // touch screens use the button
    track(e.clientX, e.target instanceof Element ? e.target : null);
  };
  const onShellDrag = (e: React.DragEvent) => {
    // a task (or file) dragged to the left edge opens the sidebar at once (Today, Backlog and Sprint are drop targets there);
    // dragged away it closes again, since no mouse events arrive during a drag
    if (sidebarMode !== "hover") return;
    const el = e.target instanceof Element ? e.target : null;
    if (e.clientX <= 4 || el?.closest(".sidebar")) sb.enter(true);
    else sb.leave();
  };
  const onShellFocus = (e: React.FocusEvent) => {
    const el = e.target instanceof Element ? e.target : null;
    if (sidebarMode === "hover" && el?.closest(".sidebar")) sb.show();
    if (dockMode === "hover" && el?.closest(".rail")) dock.show();
  };
  const onShellBlur = (e: React.FocusEvent) => {
    const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (sidebarMode === "hover" && e.target instanceof Element && e.target.closest(".sidebar") && !to?.closest(".sidebar")) sb.leave();
    if (dockMode === "hover" && e.target instanceof Element && e.target.closest(".rail") && !to?.closest(".rail")) dock.leave();
  };

  return (
    <UiContext.Provider value={ui}>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>
        Skip to content
      </a>
      {sidebarMode === "hover" && (
        <a className="skip-link" href="#primary-nav" onClick={(e) => { e.preventDefault(); sb.show(); document.querySelector<HTMLElement>("#primary-nav a")?.focus(); }}>
          Skip to navigation
        </a>
      )}
      <div
        ref={shellRef}
        className={cx("shell", slimRail && "slim-rail")}
        data-focus={view === "week" && focusMode ? "true" : undefined}
        data-sidebar={sidebarMode}
        data-sbw={appearance.sidebarWidth}
        data-dock={dockMode}
        data-sb-open={sb.open ? "true" : undefined}
        data-dock-open={dock.open ? "true" : undefined}
        onPointerMove={onShellMove}
        onPointerOver={onShellMove}
        onMouseLeave={() => {
          sb.leave();
          dock.leave();
        }}
        onDragOver={onShellDrag}
        onDragEnd={() => sb.leave()}
        onDrop={() => sb.leave()}
        onFocus={onShellFocus}
        onBlur={onShellBlur}
      >
        {sidebarMode === "hover" && <div className="edge-hot edge-hot-left" aria-hidden />}
        {dockMode === "hover" && <div className="edge-hot edge-hot-right" aria-hidden />}
        {sidebarMode === "hover" && (
          <button type="button" className="sb-toggle" aria-label="Show navigation" aria-expanded={sb.open} onClick={sb.toggle}>
            <PanelLeft />
          </button>
        )}
        <Sidebar view={view} mode={sidebarMode} hoverMode={appearance.sidebar === "hover"} pinned={pinned} onTogglePin={toggleSidebarPinned} counts={appearance.navCounts} />
        <main className="main" id="main" tabIndex={-1}>
          {editingLayout && <LayoutEditBarHost />}
          {view === "today" && !editingLayout && <LeftoverDraftBar />}
          {/* The new page fades in; the old one is not faded out first. Waiting for that (AnimatePresence "wait") could
              leave the old page, or none, on screen when the address changed again before it was done. */}
          <motion.div key={view} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.14 }} style={{ height: "100%" }}>
            <ErrorBoundary inline resetKey={`${view}/${arg ?? ""}`}>
              <Suspense fallback={<div className="page faint">Loading…</div>}>{zoneKnown ? <Fragment key={getWorkspaceTimeZone()}>{page}</Fragment> : <div className="page faint">Loading…</div>}</Suspense>
            </ErrorBoundary>
          </motion.div>
        </main>
        <RightRail view={view} />
        <VoiceButton className="voice-fab" />
        <ReminderRunner />
        <TidyInbox />
        <ResumeKept />
        <ScheduledWorkflowRunner />
        <UnlockDialog />
        <LockCover />
        <RecoveryNotice />
        <VaultClip />
      </div>
      <SeasonDecor />
      {view !== "scratch" && <ScratchPanel />}
      <BlanksHost />
      <SmallWindowHost />

      <nav className="mobile-bar" aria-label="Mobile navigation">
        {(
          [
            ["today", Sun],
            ["backlog", Inbox],
            ["notes", NotebookPen],
          ] as const
        ).map(([v, Icon]) => (
          <button key={v} className={cx(view === v && "active")} onClick={() => navigate(v)} aria-label={v}>
            <Icon />
          </button>
        ))}
        <button onClick={() => setMoreOpen(true)} aria-label="More views">
          <Ellipsis />
        </button>
        <button onClick={() => setPaletteOpen(true)} aria-label="Search">
          <Search />
        </button>
        <VoiceButton className="bar-mic" />
        <button onClick={() => setCapture({ open: true })} aria-label="Capture" style={{ background: "var(--accent)", color: "#fff" }}>
          <Plus />
        </button>
      </nav>

      <LeaveEditDialog open={leaveTo !== null} onClose={() => setLeaveTo(null)} onDone={() => { const t = leaveTo; setLeaveTo(null); if (t) window.location.hash = t; }} />
      <MoreMenu open={moreOpen} view={view} onClose={() => setMoreOpen(false)} onNavigate={navigate} />
      <QuickCapture open={capture.open} initial={capture.initial} onClose={() => setCapture({ open: false })} />
      <ShotHost view={view} />
      <DrawingOverlay />
      <SpokenLeft />
      <VoiceHost />
      <CommandMenu open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <LogCallDialog open={callDraft !== null} draft={callDraft ?? undefined} onClose={() => setCallDraft(null)} />
      <ScheduleMeetingDialog open={schedule !== null} options={schedule ?? {}} onClose={() => setSchedule(null)} />
      <ChecklistsDialog open={checklistsOpen} onClose={() => setChecklistsOpen(false)} />
      <PrepareSheet />
      <NewDialogueDialog />
      <TaskSheet taskId={taskId} onClose={() => setTaskId(null)} onOpenTask={setTaskId} />
      <WithDialog />
    </UiContext.Provider>
  );
}

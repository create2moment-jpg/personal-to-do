import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type BoardItem, bounds, commentAnchor, findItems, fitBox, PIN, slideArea, slides } from "../../lib/board";
import { arrowShape } from "../../lib/boardArrows";
import { slideNumbers } from "../../lib/slideOrder";
import { zoomView } from "../../lib/slideZoom";
import { framesOfItems, moveShow, type ShowAt, type ShowMove, slidePlan } from "../../lib/boardSteps";
import type { BoardState } from "./useBoardState";
import { useLiveView } from "./useLiveView";
import { SHOW_ON_BOARD, boardPictureShown, wantedOnBoard } from "../../lib/readPicture";

/** The view of a board: zoom and position, bringing things into view, find, the minimap and presenting. */
export function useBoardView(board: BoardState) {
  const { boardId, items, refs, setSel, setEditing, stage, itemsRef, setOpenComment, setVoting, setSteps, setSlidesOpen, announce } = board;
  const { liveView, vp } = useLiveView();
  // ---- find, minimap, present (B-046, B-047)
  const [finder, setFinder] = useState<string | null>(null);
  const [hit, setHit] = useState(0);
  const [showMap, setShowMap] = useState(() => {
    try {
      return localStorage.getItem("ppos-board-minimap") !== "0";
    } catch {
      return true;
    }
  });
  /** Presenting: the slide, how many of its steps are shown, and whether the last move brought something new. */
  const [show, setShow] = useState<(ShowAt & { came: boolean }) | null>(null);
  /** While presenting: all slides at once (G), and the slide number being typed (then Enter). */
  const [overview, setOverview] = useState(false);
  const [typed, setTyped] = useState("");
  const typedRef = useRef("");
  const type = (digits: string) => setTyped((typedRef.current = digits.slice(-3)));
  useEffect(() => {
    if (!typed) return;
    const timer = setTimeout(() => type(""), 4000);
    return () => clearTimeout(timer);
  });
  /** The speaker's own window, when the show began, and a word to the speaker (the app's toasts are not shown on a slide). */
  const [presenter, setPresenter] = useState<Window | null>(null);
  const presenterRef = useRef<Window | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  const keepPresenter = (win: Window | null) => setPresenter((presenterRef.current = win));
  const openPresenter = () => {
    setNotice("");
    if (presenterRef.current && !presenterRef.current.closed) return presenterRef.current.focus();
    const win = window.open("", "ppos-presenter", "popup,width=1100,height=720");
    if (!win) return setNotice("The browser blocked the presenter window. Allow pop-ups for this page, then press S again.");
    keepPresenter(win);
  };
  /** While presenting: the item zoomed in on, and whether the view is on its way there or back (then it glides). */
  const [zoomed, setZoomed] = useState<string | null>(null);
  const zoomedRef = useRef(zoomed);
  zoomedRef.current = zoomed;
  const overviewRef = useRef(overview);
  overviewRef.current = overview;
  const [gliding, setGliding] = useState(false);
  useEffect(() => {
    if (!gliding) return;
    const timer = setTimeout(() => setGliding(false), 450);
    return () => clearTimeout(timer);
  }, [gliding, zoomed]);
  const zoomTo = (id: string | null) => {
    zoomedRef.current = id; // two keys in one go must not zoom out twice
    setZoomed(id);
    setGliding(true);
  };
  /** Another slide or the end: no way back to glide along. */
  const unzoom = () => {
    zoomedRef.current = null;
    setZoomed(null);
    setGliding(false);
  };
  const [exportOpen, setExportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [screen, setScreen] = useState({ w: 800, h: 600 });
  /** The view never leaves the board's limits (±1,000,000): what is placed in the middle of it must be something the server accepts. */
  const setVp = (v: { x: number; y: number; zoom: number }) => liveView.jump(v);
  liveView.screen = screen;
  const savedVp = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const presentingRef = useRef<number | null>(null);
  const observed = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null);
  useEffect(() => {
    // the stage element changes when the board loads or unlocks: observe the current one
    const el = stage.current;
    if (observed.current?.el === el) return;
    observed.current?.ro.disconnect();
    observed.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => setScreen((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    observed.current = { el, ro };
  });
  useEffect(() => () => observed.current?.ro.disconnect(), []);
  const matches = useMemo(() => (finder === null ? [] : findItems(items, refs, finder)), [finder, items, refs]);
  const slideList = useMemo(() => slides(items), [items]);
  const stepCounts = useMemo(() => {
    const on = framesOfItems(items);
    return slideList.map((s) => slidePlan(items, s.id, on).count);
  }, [items, slideList]);
  // a slide taken away meanwhile (another tab) must not leave the show past the last one, with everything uncovered
  const presenting = show ? Math.max(0, Math.min(show.slide, slideList.length - 1)) : null;
  const showing = show && { ...show, slide: presenting! };
  presentingRef.current = presenting;
  const centerOn = (wx: number, wy: number, zoom = liveView.current.zoom) => setVp({ zoom, x: screen.w / 2 - wx * zoom, y: screen.h / 2 - wy * zoom });
  const showMatch = (n: number) => {
    const m = matches[n];
    if (!m) return;
    setHit(n);
    setSel(new Set([m.id]));
    centerOn(m.x + m.w / 2, m.y + m.h / 2, Math.max(liveView.current.zoom, 0.8));
  };
  // a search result that is a picture on this board: the view goes to it and it is selected
  useEffect(() => {
    const go = () => {
      const name = wantedOnBoard(boardId);
      const it = name && itemsRef.current.find((i) => i.kind === "image" && i.text === name);
      const r = stage.current?.getBoundingClientRect();
      if (!it || !r) return;
      boardPictureShown();
      const zoom = Math.max(0.1, Math.min(1, (r.width - 120) / it.w, (r.height - 120) / it.h));
      setVp({ zoom, x: r.width / 2 - (it.x + it.w / 2) * zoom, y: r.height / 2 - (it.y + it.h / 2) * zoom });
      setSel(new Set([it.id]));
    };
    go();
    window.addEventListener(SHOW_ON_BOARD, go);
    return () => window.removeEventListener(SHOW_ON_BOARD, go);
  });
  const toggleMap = () => {
    setShowMap(!showMap);
    try {
      localStorage.setItem("ppos-board-minimap", showMap ? "0" : "1");
    } catch {
      /* per-browser preference only */
    }
  };
  const startPresent = () => {
    if (!slideList.length) return toast("Add something to the board first");
    const first = slideList.findIndex((s) => !s.skip);
    if (first < 0) return toast("Every slide is skipped", { description: "Open the slide list and take one back in." });
    savedVp.current = liveView.current;
    setSlidesOpen(false);
    unzoom();
    setOverview(false);
    type("");
    setVoting(false);
    setOpenComment(null);
    setSel(new Set());
    setEditing(null);
    setFinder(null);
    setSteps(null);
    announce(""); // what was said before must not give away what has not come yet
    setShow({ slide: first, step: 0, came: false });
    setStartedAt(Date.now());
    setNotice("");
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  const stopPresent = () => {
    setShow(null);
    unzoom();
    keepPresenter(null); // its component closes the window
    if (savedVp.current) setVp(savedVp.current);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  const present = (move: ShowMove) => {
    if (zoomedRef.current) return zoomTo(null); // back to the slide first; the next press goes on
    setShow((p) => (p === null ? p : { ...moveShow(p, stepCounts, move, slideList.map((s) => s.skip)), came: move === "next" }));
  };
  const goToSlide = (slide: number) => {
    setOverview(false);
    unzoom();
    type("");
    setShow((p) => (p === null ? p : { slide, step: 0, came: false }));
  };
  /** The typed number, taken as the number a slide is shown with; a number there is no slide for does nothing. */
  const goToTyped = () => {
    const at = slideNumbers(slideList.map((s) => s.skip)).indexOf(Number(typedRef.current));
    type("");
    if (at >= 0) goToSlide(at);
  };
  // before the screen is painted: a new slide is never seen at the place of the one before it
  useLayoutEffect(() => {
    if (presenting === null) return;
    const s = slideList[presenting];
    const item = zoomed ? itemsRef.current.find((i) => i.id === zoomed) : undefined;
    if (s) setVp(item ? zoomView(item, slideArea(s), screen) : fitBox(slideArea(s), screen.w, screen.h, 64));
  }, [presenting, screen, slideList, zoomed]);
  useEffect(() => {
    const onFs = () => {
      // with the speaker's window open, leaving full screen (to move the slides to another screen) is not the end
      const speaker = presenterRef.current && !presenterRef.current.closed;
      if (!document.fullscreenElement && presentingRef.current !== null && (zoomedRef.current || overviewRef.current)) {
        // the browser takes Esc for itself in full screen: it still means "back" here, not the end of the show
        if (zoomedRef.current) zoomTo(null);
        setOverview(false);
        setNotice("Press F for full screen again.");
      } else if (!document.fullscreenElement && presentingRef.current !== null && !speaker) {
        setShow(null);
        if (savedVp.current) setVp(savedVp.current);
      }
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // ---- geometry
  const toWorld = (sx: number, sy: number) => {
    const r = stage.current!.getBoundingClientRect();
    const vp = liveView.current; // as of this moment, not of the last render
    return { x: (sx - r.left - vp.x) / vp.zoom, y: (sy - r.top - vp.y) / vp.zoom };
  };
  const zoomAt = (factor: number, sx?: number, sy?: number) => {
    const r = stage.current!.getBoundingClientRect();
    liveView.zoomBy(factor, sx === undefined ? r.width / 2 : sx - r.left, sy === undefined ? r.height / 2 : sy - r.top);
  };
  const fit = () => {
    const bb = bounds(items);
    const r = stage.current?.getBoundingClientRect();
    if (!bb || !r) return setVp({ x: 120, y: 120, zoom: 1 });
    const zoom = Math.max(0.1, Math.min(2, Math.min((r.width - 120) / bb.w, (r.height - 120) / bb.h)));
    setVp({ zoom, x: r.width / 2 - (bb.x + bb.w / 2) * zoom, y: r.height / 2 - (bb.y + bb.h / 2) * zoom });
  };

  // ---- keyboard and screen-reader access to items
  /** True when keyboard focus is on a board item (arrows then move between items instead of nudging). */
  const kbdItem = () => !!(document.activeElement as HTMLElement | null)?.closest?.("[data-item]");
  const focusItem = (id: string) => {
    const it = itemsRef.current.find((i) => i.id === id);
    if (!it) return;
    const at = it.kind === "connector" ? arrowShape(it, new Map(itemsRef.current.map((i) => [i.id, i])))?.mid : null; // an arrow is where its line is
    const c = at ?? { x: it.x + it.w / 2, y: it.y + it.h / 2 };
    setSel(new Set([id]));
    // bring it into view first when it is off screen
    const vp = liveView.current;
    const sx = c.x * vp.zoom + vp.x;
    const sy = c.y * vp.zoom + vp.y;
    if (sx < 0 || sy < 0 || sx > screen.w || sy > screen.h) centerOn(c.x, c.y);
    requestAnimationFrame(() => {
      if ((document.activeElement as HTMLElement | null)?.closest?.(".b-editor")) return; // Enter was pressed before this frame: the editor keeps focus
      stage.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    });
  };
  /** Focus an item, an arrow or a comment pin. */
  const focusStop = (i: BoardItem) => {
    if (i.kind !== "comment") return focusItem(i.id);
    const a = commentAnchor(i, itemsRef.current);
    const vp = liveView.current;
    const sx = (a.x + PIN / 2) * vp.zoom + vp.x;
    const sy = (a.y + PIN / 2) * vp.zoom + vp.y;
    if (sx < 0 || sy < 0 || sx > screen.w || sy > screen.h) centerOn(a.x + PIN / 2, a.y + PIN / 2);
    setSel(new Set());
    requestAnimationFrame(() => stage.current?.querySelector<HTMLElement>(`[data-pin="${CSS.escape(i.id)}"]`)?.focus({ preventScroll: true }));
  };
  return {
    liveView, vp, finder, setFinder, hit, setHit, showMap, presenting, show: showing, stepCounts, present, exportOpen, setExportOpen, moreOpen, setMoreOpen, screen, setVp,
    presentingRef, matches, slideList, centerOn, showMatch, toggleMap, startPresent, stopPresent, zoomed, zoomedRef, zoomTo, gliding, presenter, keepPresenter, openPresenter, startedAt, notice, overview, setOverview, typed, typedRef, type, goToSlide, goToTyped, toWorld, zoomAt, fit, kbdItem, focusItem,
    focusStop,
  };
}
export type WithView = BoardState & ReturnType<typeof useBoardView>;

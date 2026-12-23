/**
 * "Update now" (B-111), followed outside the Settings screen so that leaving it does not stop the page from
 * reloading once the new version answers.
 */
import { useSyncExternalStore } from "react";
import { api } from "./api";
import { lettingSavesThrough } from "./appVersion";
import { saveEverything } from "./saveAll";
import type { UpdateJob } from "./types";

const POLL_MS = 1000;
/** An update that has said nothing final by now needs a person. */
const GIVE_UP_MS = 45 * 60_000;

export interface UpdateRun {
  job: UpdateJob | null;
  /** Why nothing was started, or that it cannot be followed. */
  problem: string | null;
  starting: boolean;
  /** Ctrl+K "Check for updates": the section looks as soon as it shows. */
  checkAsked: boolean;
}

let state: UpdateRun = { job: null, problem: null, starting: false, checkAsked: false };
const listeners = new Set<() => void>();
let following = false;

function set(patch: Partial<UpdateRun>) {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
}

export const useUpdateRun = () =>
  useSyncExternalStore(
    (f) => (listeners.add(f), () => void listeners.delete(f)),
    () => state,
  );

export const askForCheck = () => set({ checkAsked: true });
export const tookCheck = () => set({ checkAsked: false });

/** Save what is open, then reload. False: something could not be saved, and the page stayed. */
export async function saveAndReload(): Promise<string | null> {
  const unsaved = await lettingSavesThrough(() => saveEverything());
  if (unsaved === null) window.location.reload();
  return unsaved;
}

function follow() {
  if (following) return;
  following = true;
  const since = Date.now();
  const look = async () => {
    try {
      const job = await api.updateJob();
      set({ job, problem: null });
      if (job.status !== "running") {
        following = false;
        // the new version answers: a page that cannot save everything stays, and the bar offers the reload
        if (job.status === "done") void saveAndReload();
        return;
      }
    } catch {
      /* the server is restarting */
    }
    if (Date.now() - since > GIVE_UP_MS) {
      following = false;
      set({ problem: "No word from the update for a long time. Look at the terminal, then reload this page." });
      return;
    }
    window.setTimeout(() => void look(), POLL_MS);
  };
  void look();
}

/** An update started earlier (or in another window) that still runs is followed; the last failure stays shown. */
export async function resumeUpdate(): Promise<void> {
  try {
    const job = await api.updateJob();
    if (job.status === "idle") return;
    set({ job });
    if (job.status === "running") follow();
  } catch {
    /* not on this computer, or the server is away: the section says so */
  }
}

/** `source`: the new address the person agreed to, when it is not the last one. */
export async function startUpdate(source?: string): Promise<void> {
  set({ starting: true, problem: null });
  try {
    const unsaved = await saveEverything();
    if (unsaved !== null) return set({ problem: `Not started: ${unsaved} could not be saved yet.` });
    set({ job: await api.updateRun(source) });
    follow();
  } catch (e) {
    set({ problem: e instanceof Error ? e.message : "The update could not be started." });
  } finally {
    set({ starting: false });
  }
}

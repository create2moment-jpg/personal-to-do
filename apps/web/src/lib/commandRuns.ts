import { startVoiceNote } from "./voice/note";
/**
 * What the command menu's commands do, by the id they have in the list of actions, so that the menu and a key of the
 * owner's own do the same thing (B-159).
 */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { lockNow } from "../components/Lock";
import { askToMoveNote } from "../components/notes/moves";
import { pasteScreenshot, pictureFromFile } from "../components/ShotHost";
import { openCommands } from "./blankEvents";
import { beginLayoutEdit } from "./layoutEdit";
import { loadMisc } from "./miscPrefs";
import { openTidy } from "./noteTidy";
import { scratchPanel } from "./scratchRuntime";
import { toggleLeftSide, toggleRightSide } from "./sideFolds";
import { openSmallWindow } from "./smallWindow";
import { DARK_PALETTES, type DarkPalette, loadAppearance, setAppearance } from "./theme";
import type { UiActions } from "./ui-store";
import { askForCheck } from "./updateRun";
import { vault } from "./vault";

export interface CommandContext {
  ui: UiActions;
  qc: QueryClient;
}

const look = (patch: Partial<ReturnType<typeof loadAppearance>>) => setAppearance({ ...loadAppearance(), ...patch });

export const onBoard = () => loadMisc().smart && /^#\/boards\/[^/?]/.test(location.hash);
export const onNote = () => /^#\/notes\/[0-9a-f-]{20,}/i.test(location.hash);

const RUNS: Record<string, (c: CommandContext) => void> = {
  "cmd.new-meeting": ({ ui }) => ui.openScheduleMeeting(),
  "cmd.new-recurring-meeting": ({ ui }) => ui.openScheduleMeeting({ recurring: true }),
  "cmd.new-idea": ({ ui }) => ui.openCapture("idea: "),
  "cmd.voice-note": ({ qc }) => void startVoiceNote(qc),
  "cmd.log-call": ({ ui }) => ui.openLogCall(),
  "cmd.paste-screenshot": () => void pasteScreenshot(),
  "cmd.picture-file": () => void pictureFromFile(),
  "cmd.checklists": ({ ui }) => ui.openChecklists(),
  "cmd.tidy": () => openTidy(),
  "cmd.move-note": () => void (onNote() && askToMoveNote()),
  "cmd.draw": () => void (onBoard() && window.dispatchEvent(new Event("ppos:draw"))),
  "cmd.scratch-small": () => void openSmallWindow({ kind: "scratch" }),
  "cmd.new-vault-entry": ({ ui }) => (vault.want("new"), ui.navigate("vault")),
  "cmd.lock-vault": () => void vault.lock().then(() => toast("The vault is locked"), (e: Error) => toast.error(e.message)),
  "cmd.open-points": ({ ui }) => ui.navigate("notes", "open-points"),
  "cmd.marks": ({ ui }) => ui.navigate("notes", "marks"),
  "cmd.updates": ({ ui }) => (askForCheck(), ui.navigate("settings", "about-update")),
  "cmd.commands": () => openCommands(),
  "cmd.lock-app": ({ qc }) => void lockNow(qc),
  "cmd.edit-layout": () => beginLayoutEdit(),
  "cmd.layouts": ({ ui }) => ui.navigate("settings", "layouts"),
  "cmd.sidebar-settings": ({ ui }) => ui.navigate("settings", "sidebar"),
  "cmd.sidebar-always": () => look({ sidebar: "always" }),
  "cmd.sidebar-hover": () => look({ sidebar: "hover" }),
  "cmd.sidebar-icons": () => look({ sidebar: "icons" }),
  "cmd.dock-shown": () => look({ dock: "shown" }),
  "cmd.dock-hover": () => look({ dock: "hover" }),
  "cmd.dock-hidden": () => look({ dock: "hidden" }),
  "cmd.theme-light": () => look({ theme: "light" }),
  "cmd.theme-dark": () => look({ theme: "dark" }),
  "cmd.theme-system": () => look({ theme: "system" }),
  "app.sidebar": () => toggleLeftSide(),
  "app.dock": () => toggleRightSide(),
  "app.scratch": () => scratchPanel.open(),
  ...Object.fromEntries((Object.keys(DARK_PALETTES) as DarkPalette[]).map((d) => [`cmd.palette-${d}`, () => look({ theme: "dark", dark: d, season: "off" })])),
};

export function runCommand(id: string, context: CommandContext) {
  RUNS[id]?.(context);
}

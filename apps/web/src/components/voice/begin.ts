/** Where words asked for with the key or the microphone go: the place the cursor is in, else quick capture. */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { useUi } from "../../lib/ui-store";
import { PENDING, refusal, register, sessions, start, targetAt, type VoiceTarget } from "../../lib/voice/controller";
import { fieldCaret, insertWords, mayStartHere, mayTakeWords, takesText } from "../../lib/voice/fields";
import { noteRecords } from "../../lib/voice/note";
import { useSpeechOn } from "../Speak";

/** The last thing that had the focus before a microphone was tabbed to. */
let lastFocus: Element | null = null;
if (typeof document !== "undefined")
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof Element && !e.target.closest("[data-voice-control]")) lastFocus = e.target;
  });

/** Plain text fields that were spoken into: each is a place of its own while it is on the page. */
export const fields = new Map<HTMLElement, { owner: symbol; key: string; forget: () => void }>();
let count = 0;

/** The note or board a field belongs to. A field outside them (a dialog, menu or toolbar drawn over the page) belongs to
 *  what is open beneath it, a locked one first: better one password too many than words of a locked board in the open. */
function itemOf(el: Element) {
  const own = el.closest<HTMLElement>("[data-lock-id]");
  const open = own ? [own] : [...document.querySelectorAll<HTMLElement>("[data-lock-id]")];
  const item = open.find((o) => o.matches("[data-secret]")) ?? open[0];
  const { lockKind, lockId } = item?.dataset ?? {};
  return {
    noteId: lockKind === "note" ? lockId : undefined,
    boardId: lockKind === "board" ? lockId : undefined,
    others: open.filter((o) => o !== item).map((o) => o.dataset.lockId!),
    locked: !!el.closest("[data-secret]") || !!item?.matches("[data-secret]"),
  };
}

function fieldPlace(el: HTMLElement): [symbol, VoiceTarget] {
  const key = fields.get(el)?.key ?? `field:${++count}`;
  const owner = fields.get(el)?.owner ?? Symbol(key);
  const target: VoiceTarget = {
    get place() {
      return { key, field: true, ...itemOf(el), gone: () => !el.isConnected, show: () => el.focus() };
    },
    insert: (words) => insertWords(el, words),
    caret: () => fieldCaret(el),
    owns: (other) => other === el,
    scope: () => el,
  };
  if (!fields.has(el)) fields.set(el, { owner, key, forget: register(owner, target) });
  return [owner, target];
}

export function useBegin(): (held: boolean, stillHeld?: () => boolean) => void {
  const qc = useQueryClient();
  const ui = useUi();
  const on = useSpeechOn();
  const now = useRef({ ui, on });
  now.current = { ui, on };
  return useCallback(function begin(held: boolean, stillHeld?: () => boolean) {
    const { ui, on } = now.current;
    if (on === undefined) {
      // pressed before the page knows whether speaking is set up: asked now, and then done if the key is still down
      void qc.fetchQuery({ queryKey: ["speech"], queryFn: api.speechStatus, staleTime: 30_000 }).then((status) => {
        now.current.on = !!status.enabled && !!status.available;
        if (!stillHeld || stillHeld()) begin(held);
      }, () => undefined);
      return;
    }
    if (!on) return refusal("Speaking is not set up yet. Settings, Notes has the one step it needs.");
    if (document.querySelector(".board-shell.presenting")) return;
    if (noteRecords() || sessions().some((s) => s.phase.at === "starting" || s.phase.at === "recording")) {
      toast("A recording is running already", { id: "spoken-first" });
      return;
    }
    let el = document.activeElement;
    if (el?.closest("[data-voice-control]")) el = lastFocus?.isConnected ? lastFocus : document.body;
    el ??= document.body;
    const typing = takesText(el);
    if (!mayStartHere(el) || (typing && !mayTakeWords(el))) return refusal(typing ? "Speaking is not offered in this field." : "Speaking is not offered here.");
    const found = targetAt(el, typing) ?? (takesText(el) ? fieldPlace(el) : undefined);
    if (found) return void start(found[1].place, found[0], held);
    ui.openCapture();
    void start({ key: "capture", show: () => ui.openCapture() }, PENDING, held);
  }, [qc]);
}

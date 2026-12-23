/**
 * Save everything this page still holds, before an update or before reloading after one (B-111).
 * Returns null when all of it is stored, else what is not, in words a person can act on.
 */
import { allSavers } from "./noteSaver";
import { scratchStore } from "./scratchRuntime";
import { inShareView } from "./shareView";
import { flushRegistered, hasUnsavedWork } from "./unsaved";
import { isDirty, vault } from "./vault";

/** None in the share view: merely asking for the store reads the scratchpad from the server. */
const pad = () => (inShareView ? null : scratchStore());

const vaultWaiting = () => Object.values(vault.get().drafts).some((d) => d.state === "saving" || isDirty(d));

function left(): string | null {
  if (vaultWaiting()) return "an entry in the Vault (open the Vault and save or discard it)";
  if (allSavers().some((s) => !s.idle)) return "text in a note or page (open it and see what it says)";
  if (pad()?.allSaved === false) return "text in the scratchpad";
  if (hasUnsavedWork()) return "text in a field or on a board";
  return null;
}

export async function saveEverything(waitMs = 8000): Promise<string | null> {
  // leaving a field is what saves a title or a name
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const end = Date.now() + waitMs;
  for (;;) {
    const sent = Promise.all([...allSavers().map((s) => (s.idle ? true : s.flush())), pad()?.flush(), flushRegistered()]).catch(() => undefined);
    // a server that does not answer must not keep the button waiting for ever
    await Promise.race([sent, new Promise((r) => setTimeout(r, Math.max(0, end - Date.now())))]);
    const what = left();
    if (what === null || vaultWaiting() || Date.now() >= end) return what;
    await new Promise((r) => setTimeout(r, 300));
  }
}

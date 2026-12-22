import { lazy, Suspense, useEffect, useState } from "react";
import { onOpenTidy } from "../../lib/noteTidy";

// Loaded when first opened. It must stay out of the first bundle: the sheet brings the Notes styles with it, and those
// have to come after the base styles they refine.
const TidySheet = lazy(() => import("./TidySheet"));

/** Weekly tidy: the Inbox one note at a time. Mounted once; opened by openTidy() from the Inbox, Ctrl+K and Friday's review. */
export function TidyInbox() {
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => onOpenTidy(() => (setRound((r) => r + 1), setOpen(true))), []);
  return round ? (
    <Suspense fallback={null}>
      <TidySheet key={round} open={open} onClose={() => setOpen(false)} />
    </Suspense>
  ) : null;
}

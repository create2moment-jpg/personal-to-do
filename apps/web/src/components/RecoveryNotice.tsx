import { useEffect } from "react";
import { toast } from "sonner";
import { waitingOutboxes } from "../lib/outboxScan";
import { useUi } from "../lib/ui-store";

/** At start-up: unsaved text from an earlier session is waiting in some notes or pages: say so, and take the person to it. */
export function RecoveryNotice() {
  const ui = useUi();
  useEffect(() => {
    const t = setTimeout(() => {
      const waiting = waitingOutboxes();
      if (!waiting.length) return;
      const first = waiting[0]!;
      toast.warning(`Unsaved text from an earlier session is waiting in ${waiting.length} ${waiting.length === 1 ? "note" : "notes"}`, {
        id: "outbox-waiting",
        description: "It is put back when you open the note.",
        duration: Infinity,
        action: { label: "Review", onClick: () => ui.navigate(first.kind === "page" ? "book" : "notes", first.id) },
      });
    }, 1200); // after the app has opened the note it was on (that one recovers by itself)
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

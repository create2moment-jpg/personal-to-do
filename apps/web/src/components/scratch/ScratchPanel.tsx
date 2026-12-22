import { AnimatePresence, motion } from "framer-motion";
import { useRef } from "react";
import { scratchPanel, useScratchPanelOpen } from "../../lib/scratchRuntime";
import { ScratchEditor } from "./ScratchEditor";

/**
 * The Scratchpad slid over any page. It is not a modal: the page behind stays usable, nothing is dimmed. Esc closes it
 * and gives the focus back to where it was.
 */
export function ScratchPanel() {
  const open = useScratchPanelOpen();
  const opener = useRef<HTMLElement | null>(null);
  const was = useRef(false);
  if (open && !was.current) opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  was.current = open;

  // once the panel has slid away: the focus goes back to where it was (unless the person has already moved it elsewhere)
  const giveBack = () => {
    const back = opener.current;
    opener.current = null;
    const now = document.activeElement;
    if (back?.isConnected && (!now || now === document.body || now.closest(".scratch-panel"))) back.focus({ preventScroll: true });
  };

  return (
    <AnimatePresence onExitComplete={giveBack}>
      {open && (
        <motion.aside
          className="scratch-panel"
          role="complementary"
          aria-label="Scratchpad"
          initial={{ x: 32, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 32, opacity: 0 }}
          transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[role="dialog"]')) {
              e.preventDefault();
              scratchPanel.close();
            }
          }}
        >
          <ScratchEditor mode="panel" onClose={scratchPanel.close} />
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

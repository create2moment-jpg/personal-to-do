import "@fontsource-variable/inter";
import { captureBindFromUrl } from "./lib/bind";
import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import type { ReactNode } from "react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { Messages } from "./components/Messages";
import { App } from "./App";
import { answerSaveAsks } from "./lib/saveTabs";
import { ShareApp } from "./components/share/ShareApp";
import { readShare, SHARE } from "./lib/shareView";
import { BindGate } from "./components/BindGate";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { quietWhileFull } from "./lib/diskFull";
import { cachedTimeZone, setWorkspaceTimeZone } from "./lib/util";
import { queryClient } from "./lib/queries";
import { adoptStandardLook, applyAppearance, loadAppearance, useAppearance } from "./lib/theme";
import { applyZoom, loadZoom } from "./lib/zoom";
import "./lib/noteFiles"; // a click on a kept file asks what to do with it, wherever a note is shown
import "./styles.css";
import "./styles/text-format.css";
import "./styles/boards-fixes.css";
import "./styles/themes.css";
import "./styles/settings.css";
import "./styles/layout.css";
import "./styles/look.css";
import "./styles/scratch.css";
import "./styles/vault.css";
import "./styles/renewals.css";
import "./styles/backlog.css";
import "./styles/upcoming.css";
import "./styles/mandala.css";
import "./styles/blanks.css";

// the workspace zone of the last visit: "today" is right from the first render (settings confirm it a moment later)
{
  const z = cachedTimeZone();
  if (z) setWorkspaceTimeZone(z);
}
captureBindFromUrl(); // first: before anything reads the address (the pairing secret rides in its fragment)
quietWhileFull(toast);
adoptStandardLook();
applyAppearance(loadAppearance());
applyZoom(loadZoom());
// "Open at launch": an address with no route yet (the app was just started) goes to the chosen view; any real link is left alone
if (!SHARE && !/^#\/?[a-z]/.test(window.location.hash)) {
  const start = loadAppearance().startView;
  if (start !== "today") window.history.replaceState(null, "", `#/${start}`);
}

/** Framer Motion's reduced-motion switch follows the Motion setting (System = the operating system's). */
function Motion({ children }: { children: ReactNode }) {
  const [a] = useAppearance();
  return <MotionConfig reducedMotion={a.motion === "reduced" ? "always" : a.motion === "full" ? "never" : "user"}>{children}</MotionConfig>;
}

function ThemedToaster() {
  const [a] = useAppearance();
  return <Messages theme={a.theme} />;
}

// a tab that became a share view and then went Back to the app's page: the browser may bring that page back as it was
window.addEventListener("pageshow", (e) => {
  if (e.persisted && readShare()) window.location.reload();
});

answerSaveAsks();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Motion>
        <BindGate>
          {/* a share view is its own small app: nothing of App is mounted in it */}
          <ErrorBoundary quiet={!!SHARE}>{SHARE ? <ShareApp board={SHARE.board} /> : <App />}</ErrorBoundary>
          <ConnectionBanner quiet={!!SHARE} />
        </BindGate>
        <ThemedToaster />
      </Motion>
    </QueryClientProvider>
  </StrictMode>,
);

// Installable app: register the shell-only service worker in production builds.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(String(import.meta.env.VITE_BUILD_ID ?? "dev"))}`).catch(() => {
      /* not fatal: the app works without it */
    });
  });
}

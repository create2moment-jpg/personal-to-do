import "@fontsource-variable/inter";
import { captureBindFromUrl } from "./lib/bind";
import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { App } from "./App";
import { BindGate } from "./components/BindGate";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { queryClient } from "./lib/queries";
import { applyAppearance, loadAppearance, useAppearance } from "./lib/theme";
import { applyZoom, loadZoom } from "./lib/zoom";
import "./styles.css";
import "./styles/boards-fixes.css";
import "./styles/themes.css";

captureBindFromUrl(); // first: before anything reads the address (the pairing secret rides in its fragment)
applyAppearance(loadAppearance());
applyZoom(loadZoom());

function ThemedToaster() {
  const [a] = useAppearance();
  return <Toaster position="bottom-center" theme={a.theme} richColors={false} closeButton toastOptions={{ style: { fontFamily: "var(--font)" } }} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <BindGate>
          <ErrorBoundary>
            <App />
          </ErrorBoundary>
          <ConnectionBanner />
        </BindGate>
        <ThemedToaster />
      </MotionConfig>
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

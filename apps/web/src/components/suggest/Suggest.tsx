/** What the sheet and a dialogue share of the local model's proposals (B-180). */
import { useQuery } from "@tanstack/react-query";
import { Loader2, Sparkles, Square } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "../../lib/api";
import "../../styles/suggest.css";

/** Whether a local model is set up and switched on; without one nothing of this is shown. */
export function useModelReady() {
  return useQuery({ queryKey: ["suggest-ready"], queryFn: api.suggestReady, staleTime: 10_000, refetchOnMount: "always" }).data;
}

export const modelName = (model: string) => model || "the local model";

export const whatGoes = (lines: number, model: string) =>
  `${lines === 1 ? "This line goes" : `These ${lines} lines go`} to ${modelName(model)} on this computer. Nothing is kept there by Personal OS.`;

/** One button: it asks, and while the model works it stops. The focus stays on it. */
export function AskButton({ busy, onAsk, onStop, label = "Suggest", disabled }: { busy: boolean; onAsk: () => void; onStop: () => void; label?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="btn sm ghost sug-ask"
      disabled={disabled && !busy}
      // the second click of a double click is not "stop"
      onClick={(e) => e.detail < 2 && (busy ? onStop() : onAsk())}
    >
      {busy ? <Square aria-hidden /> : <Sparkles aria-hidden />} {busy ? "Stop" : label}
    </button>
  );
}

export function Working({ model }: { model: string }) {
  return (
    <span className="faint sug-working" role="status">
      <Loader2 className="spin" aria-hidden /> Asking {modelName(model)}…
    </span>
  );
}

export function Failed({ children }: { children: ReactNode }) {
  return (
    <p className="sug-failed" role="alert">
      {children}
    </p>
  );
}

/** A doubt about a proposal, said as the app says it elsewhere. */
export const Doubt = ({ flag }: { flag: string }) => (flag ? <span className="chip orange sug-flag">{flag}</span> : null);

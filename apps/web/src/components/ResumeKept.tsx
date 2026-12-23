import { useEffect } from "react";
import { resumeKept } from "../lib/keptFields";

/** Text an earlier visit could not save is sent once the app is up. */
export function ResumeKept() {
  useEffect(() => {
    void resumeKept();
    // once more: the page before a reload may not have been gone yet
    const again = setTimeout(() => void resumeKept(), 5000);
    return () => clearTimeout(again);
  }, []);
  return null;
}

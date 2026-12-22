import { useEffect } from "react";
import { resumeKept } from "../lib/keptFields";

/** Text an earlier visit could not save is sent once the app is up. */
export function ResumeKept() {
  useEffect(resumeKept, []);
  return null;
}

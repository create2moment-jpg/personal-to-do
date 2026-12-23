import { useEffect } from "react";
import { resumeAdds } from "../lib/addsUnderWay";
import { resumeKept } from "../lib/keptFields";

/** Text an earlier visit could not save is sent once the app is up; a quick add goes back into its row. */
const resume = () => void Promise.all([resumeKept(), resumeAdds()]);

export function ResumeKept() {
  useEffect(() => {
    resume();
    // once more: the page before a reload may not have been gone yet
    const again = setTimeout(resume, 5000);
    return () => clearTimeout(again);
  }, []);
  return null;
}

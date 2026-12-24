import { useEffect, useState } from "react";

/** How long a model has been at it, so that a long wait does not look stuck. Counts from when it appears. */
export function Waited() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const from = Date.now();
    const tick = setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 1000);
    return () => clearInterval(tick);
  }, []);
  return seconds >= 3 ? <span aria-hidden> {seconds} s</span> : null;
}

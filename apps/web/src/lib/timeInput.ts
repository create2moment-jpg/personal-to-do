/**
 * A start time typed by hand -> "HH:MM", or null. Accepts what quick capture accepts and a little more:
 * 14:30, 9, 930, 0930, 9.30, 9am, 9:30pm, noon. Midnight must be explicit (0:00, 00:30, 12am): a bare "0" is a typo.
 */
export function parseTimeInput(text: string): string | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, "");
  if (s === "noon") return "12:00";
  const m = /^(\d{1,2})(?:[:.]?([0-5]\d))?(am|pm|a|p)?$/.exec(s) ?? /^(\d{1,2})(\d{2})(am|pm|a|p)?$/.exec(s);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ?? "00";
  const half = m[3]?.[0];
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  } else if (hour > 23 || (hour === 0 && m[2] === undefined)) return null; // a bare "0" is not midnight: type 0:00 or 12am
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

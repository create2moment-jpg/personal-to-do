/** The small label of a callout: its icon and name, drawn in place of the `[!tip]` in the text. */

const DOT = '<circle cx="12" cy="12" r="10"/>';
const ICONS: Record<string, string> = {
  note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  info: `${DOT}<path d="M12 16v-4"/><path d="M12 8h.01"/>`,
  tip: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  success: `${DOT}<path d="m9 12 2 2 4-4"/>`,
  question: `${DOT}<path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>`,
  warning: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  danger: `${DOT}<path d="M12 8v4"/><path d="M12 16h.01"/>`,
  important: `${DOT}<path d="M12 8v4"/><path d="M12 16h.01"/>`,
  example: '<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>',
  decision: '<path d="M12 3v3"/><path d="M12 13v8"/><path d="M4 6h13l3 3.5-3 3.5H4Z"/>',
  quote: '<path d="M17 6H3"/><path d="M21 12H8"/><path d="M21 18H8"/><path d="M3 12v6"/>',
};

/** `name` is left out when the title says it already ("Warning Warning"). */
export function calloutLabel(kind: string, name: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "callout-label";
  el.contentEditable = "false";
  el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[kind] ?? ICONS.note}</svg>`;
  if (name) el.append(name); // as text: it comes from the note
  return el;
}

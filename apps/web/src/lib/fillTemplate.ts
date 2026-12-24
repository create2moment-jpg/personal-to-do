import { fillBlanks, parseBlanks } from "./blanks";
const QUOTE = /^(?:[ \t]{0,3}>[ \t]?)*/;
const ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const OPENING = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/;
const SPAN = /(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])+?(?<!`)\1(?!`)/g;

/** Where a template is code (blocks and spans); the same reading as the server's (domain/wikilinks.py). */
function codeRanges(body: string): [number, number][] {
  const ranges: [number, number][] = [];
  let outside = ""; // the text with the blocks blanked, for the spans
  let fence = "";
  let indented = false;
  let inList = false;
  let blank = true;
  let at = 0;
  for (const line of body.split(/(?<=\n)/)) {
    const text = line.replace(/\r?\n$/, "").replace(QUOTE, "");
    let code = !!fence;
    const open = fence ? null : OPENING.exec(text);
    if (fence) {
      const closing = text.trim();
      if (closing.startsWith(fence) && [...closing].every((c) => c === fence[0])) fence = "";
    } else if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
      fence = open[1]!;
      code = true;
    } else if (/^(?: {4}|\t)/.test(text) && (blank || indented) && !inList) code = true;
    indented = code && !fence;
    if (ITEM.test(text)) inList = true;
    else if (text && !/^\s/.test(text) && (blank || line.startsWith(">"))) inList = false;
    blank = !text.trim();
    if (code) ranges.push([at, at + line.length]);
    outside += code ? line.replace(/[^\n]/g, " ") : line;
    at += line.length;
  }
  for (const m of outside.matchAll(SPAN)) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

/** Date and time as the workspace's clock shows them (the browser's own when the zone is unknown). */
function clock(now: Date, timeZone?: string): Record<string, string> {
  const parts = (zone?: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "long" }).formatToParts(now);
  let found: Intl.DateTimeFormatPart[];
  try {
    found = parts(timeZone);
  } catch {
    found = parts();
  }
  const get = (type: Intl.DateTimeFormatPartTypes) => found.find((p) => p.type === type)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}`, weekday: get("weekday") };
}

/** A template's {{date}}, {{time}}, {{weekday}} and {{title}} filled in, as for a new note; other braces, and any in code, stay. */
export function fillTemplate(body: string, title: string, now = new Date(), timeZone?: string): string {
  const values: Record<string, string> = { ...clock(now, timeZone), title };
  const code = codeRanges(body);
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name: string, at: number) => (code.some(([a, b]) => at >= a && at < b) ? all : (values[name.toLowerCase()] ?? all)));
}

/** A template with its code blanked out, so that only the blanks a person is asked for are left to read. */
export function outsideCode(body: string): string {
  let out = body;
  for (const [a, b] of codeRanges(body)) out = out.slice(0, a) + out.slice(a, b).replace(/[^\n]/g, " ") + out.slice(b);
  return out;
}

/** The answers put into the blanks outside code; one left empty takes its default or first choice, else stays. */
export function fillOutsideCode(body: string, values: Record<string, string>): string {
  const all = Object.fromEntries(parseBlanks(outsideCode(body)).map((b) => [b.name, values[b.name] || b.def || b.options?.[0] || ""]));
  const code = codeRanges(body).sort((a, b) => a[0] - b[0]);
  let out = "";
  let at = 0;
  for (const [a, b] of code) {
    if (a < at) continue; // inside one already taken
    out += fillBlanks(body.slice(at, a), all) + body.slice(a, b);
    at = b;
  }
  return out + fillBlanks(body.slice(at), all);
}

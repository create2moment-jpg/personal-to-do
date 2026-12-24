/**
 * Dates said aloud, in quick capture (B-178): a small fixed reader for English and German, no AI. It reads only what came
 * by voice, says what it read as chips that can be removed, and never guesses: "at three" asks which three. The box keeps
 * the words as they were said; only what is sent on saving is written in the typed syntax, which the server reads as ever.
 */

export type Kind = "day" | "due" | "time" | "length" | "remind" | "with";
export interface Choice {
  label: string;
  /** In the typed syntax; empty for words that are only left out of the title. */
  token: string;
}
export interface Reading {
  id: string;
  kind: Kind;
  /** As it was said. */
  said: string;
  /** More than one: the person picks, and until then nothing of it is used. */
  choices: Choice[];
  /** The words that leave the title when it is used. */
  spans: [number, number][];
  /** "in the morning", which settled this time: it leaves with it (and, where it names the day too, only with that). */
  halfDay?: { span: [number, number]; namesDay: boolean }[];
}

const EN_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DE_DAYS = ["montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag", "sonntag"];
const DAY_NAME: Record<string, number> = { sonnabend: 5 };
EN_DAYS.forEach((d, i) => (DAY_NAME[d] = i));
DE_DAYS.forEach((d, i) => (DAY_NAME[d] = i));

const NUMBERS: Record<string, number> = {};
"one two three four five six seven eight nine ten eleven twelve".split(" ").forEach((w, i) => (NUMBERS[w] = i + 1));
"eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn zwanzig einundzwanzig zweiundzwanzig dreiundzwanzig"
  .split(" ")
  .forEach((w, i) => (NUMBERS[w] = i + 1));
const MINUTES: Record<string, number> = { "o'clock": 0, fifteen: 15, twenty: 20, thirty: 30, "forty five": 45, "forty-five": 45, fünfzehn: 15, dreißig: 30, fünfundvierzig: 45 };
const WORDS = Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join("|");

// word edges that know umlauts (\b does not); a following apostrophe is part of the word ("Friday's")
const L = "(?<![\\p{L}\\p{N}_@:~+#'’-])";
const R = "(?![\\p{L}\\p{N}_'’-])";
const re = (body: string) => new RegExp(`${L}(?:${body})${R}`, "giu");
const HOUR = `(?:[01]?\\d|2[0-3]|${WORDS})`;
const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUMBERS[s.toLowerCase()]!);
const two = (n: number) => String(n).padStart(2, "0");

const PARTS: [string, "am" | "pm"][] = [
  ["in the morning|morgens|vormittags|am vormittag|am morgen|früh", "am"],
  ["in the afternoon|in the evening|nachmittags|am nachmittag|abends|am abend", "pm"],
];

const MONTHS = [
  ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"],
  ["januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"],
];
const MONTH_OF: Record<string, number> = { jänner: 0 };
for (const list of MONTHS) list.forEach((m, i) => (MONTH_OF[m] = i));
const MONTH = Object.keys(MONTH_OF).join("|");
const SHORT = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** A day that is talked about, not one to plan on. */
const TALKED = /(?:last|every|since|past|previous|the|a|of|from|about|for|letzten?|letztem|jeden|jedem|seit|der|die|das|den|dem|vom|über|für) $/i;
/** Where a sentence can go on after "on the 5th": not "on the 5th floor". */
const AFTER_DATE = /^(?:\s*$|\s*[.,;!?]| (?:at|for|with|to|and|we|i|um|für|mit|zu|und|ich|wir|die|das|den)(?![\p{L}]))/iu;

interface Found {
  kind: Kind;
  span: [number, number];
  choices: Choice[];
  /** "tomorrow morning": the day is read, the words stay unless a time needs them. */
  keepWords?: boolean;
  /** The half of the day said beside it settled this time. */
  usedPart?: boolean;
}

interface Part {
  part: "am" | "pm";
}
type HalfDay = NonNullable<Reading["halfDay"]>;

function all(text: string, pattern: RegExp): RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) found.push(m);
  return found;
}
const spanOf = (m: RegExpExecArray): [number, number] => [m.index, m.index + m[0].length];

function days(text: string, parts: Part[], partSpans: HalfDay, today: Date): Found[] {
  const found: Found[] = [];
  const add = (m: RegExpExecArray, due: boolean, label: string, when: string) =>
    found.push({ kind: due ? "due" : "day", span: spanOf(m), choices: [{ label: due ? `Due ${label.toLowerCase()}` : label, token: due ? `due:${when}` : `@${when}` }] });
  // "heute morgen" is this morning, "tonight" is today, "tomorrow morning" settles the half of the day too
  let rest = text;
  // "from Monday to Tuesday", "zwischen Montag und Mittwoch": a span of days is no one date
  const dayish = `(?:(?:next|this|nächsten?|kommenden) )?(?:${Object.keys(DAY_NAME).join("|")}|today|tomorrow|heute|morgen|(?:${MONTH}) (?:the )?\\d{1,2}(?:st|nd|rd|th)?|(?:the )?\\d{1,2}(?:st|nd|rd|th|\\.)?(?: of)? (?:${MONTH})|(?:the )?\\d{1,2}(?:st|nd|rd|th|\\.))`;
  for (const m of all(text, re(`(?:(?:from|von|vom) )?${dayish} (?:to|till|until|through|bis(?: zum)?|-|–) ${dayish}|(?:between|zwischen) ${dayish} (?:and|und) ${dayish}`)))
    rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length);
  const withPart = "heute (?:morgen|früh|vormittag|nachmittag|abend)|morgen (?:früh|vormittag|nachmittag|abend)|this (?:morning|afternoon|evening)|tonight|tomorrow (?:morning|afternoon|evening)";
  for (const m of all(rest, re(withPart))) {
    const later = /^(morgen|tomorrow)/i.test(m[0]);
    add(m, false, later ? "Tomorrow" : "Today", later ? "tomorrow" : "today");
    found[found.length - 1]!.keepWords = true;
    parts.push({ part: /(morg\S*|früh|vormittag|morning)$/i.test(m[0].replace(/^(morgen|tomorrow) /i, "")) ? "am" : "pm" });
    partSpans.push({ span: spanOf(m), namesDay: true });
    rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length);
  }
  const blank = (m: RegExpExecArray) => (rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length));
  const before = (m: RegExpExecArray) => rest.slice(0, m.index);
  const isDue = (word?: string) => /^(by|until|bis)/i.test(word ?? "");
  const lead = "(?:(by|until|bis(?: zum| spätestens)?|on|am|zum) )?";
  // "December 15", "December 15th 2027", "the 15th of December", "am 15. Januar"
  const dated = `${lead}(?:(?<m1>${MONTH}) (?:the )?(?<d1>\\d{1,2})(?:st|nd|rd|th)?|(?:the )?(?<d2>\\d{1,2})(?:st|nd|rd|th|\\.)?(?: of)? (?<m2>${MONTH}))(?: (?<y>20\\d\\d))?`;
  for (const m of all(rest, re(dated))) {
    const g = m.groups!;
    const month = MONTH_OF[(g.m1 ?? g.m2)!.toLowerCase()]!;
    const day = Number(g.d1 ?? g.d2);
    const talked = TALKED.test(before(m));
    blank(m);
    // 30 February is no day; 29 is left to a leap year
    if (talked || day < 1 || day > new Date(Number(g.y ?? 2028), month + 1, 0).getDate()) continue;
    const short = SHORT[month]!;
    add(m, isDue(m[1]), `${day} ${short.replace(/^./, (c) => c.toUpperCase())}${g.y ? ` ${g.y}` : ""}`, `${short} ${day}${g.y ? ` ${g.y}` : ""}`);
  }
  // "on the 5th", "bis zum 5.": the next one to come
  for (const m of all(rest, re("(?:(on|by|until) the (\\d{1,2})(?:st|nd|rd|th)|(am|bis(?: zum| spätestens)?) (\\d{1,2})\\.)"))) {
    const day = Number(m[2] ?? m[4]);
    // a repeat ("every month on the 5th") is the typed grammar's
    const talked = /(?:every|jeden|monthly|monatlich)(?![\p{L}])/iu.test(rest) || !(AFTER_DATE.test(rest.slice(m.index + m[0].length)) || (m[3] && /^ \p{Ll}/u.test(rest.slice(m.index + m[0].length)))); // "am 5. Stock" is a floor, "am 5. zahlen" a day
    blank(m);
    if (talked || day < 1 || day > 31) continue;
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    let next = from;
    for (let month = from.getMonth(); ; month++) {
      next = new Date(from.getFullYear(), month, day);
      if (next.getDate() === day && next >= from) break; // a month without that day is passed over
    }
    const label = `${day} ${SHORT[next.getMonth()]!.replace(/^./, (c) => c.toUpperCase())}`;
    add(m, isDue(m[1] ?? m[3]), label, `${next.getFullYear()}-${two(next.getMonth() + 1)}-${two(day)}`);
  }
  // "in 3 days", "in drei Tagen", "in two weeks"
  for (const m of all(rest, re(`in (\\d{1,3}|${WORDS}|a|one|einem|einer) (days?|tagen?|weeks?|wochen?)`))) {
    if (/(?:once|twice|times|mal|within|done|finished) $/i.test(before(m))) continue;
    const n = /^(a|einem|einer)$/i.test(m[1]!) ? 1 : num(m[1]!);
    const weeks = /^(w)/i.test(m[2]!);
    const unit = weeks ? "week" : "day";
    blank(m);
    add(m, false, `In ${n} ${unit}${n === 1 ? "" : "s"}`, `in ${n} ${unit}s`);
  }
  const by = "(?:(by|until|bis(?: zum)?) )?";
  for (const m of all(rest, re(`${by}(day after tomorrow|the day after tomorrow|übermorgen|today|heute|tomorrow|morgen)`))) {
    const word = m[2]!.toLowerCase();
    // "am Morgen", "guten Morgen": the morning, not tomorrow
    if (word === "morgen" && /(?:am|guten|jeden|der|den|dem|einen|the) $/i.test(before(m))) continue;
    if (/(?:after|since|seit|than|als) $/i.test(before(m))) continue;
    const [label, when] = /after|über/.test(word) ? ["In 2 days", "in 2 days"] : /today|heute/.test(word) ? ["Today", "today"] : ["Tomorrow", "tomorrow"];
    add(m, !!m[1], label!, when!);
  }
  const names = Object.keys(DAY_NAME).join("|");
  const weekday = (name: string) => {
    const n = DAY_NAME[name.toLowerCase()]!;
    return { label: EN_DAYS[n]!.replace(/^./, (c) => c.toUpperCase()), short: EN_DAYS[n]!.slice(0, 3) };
  };
  const nextWeek = "(?:next week|nächste(?:n|r)? woche|kommende(?:n|r)? woche)";
  // "next week Friday", "Friday next week": that day of next week
  for (const m of all(rest, re(`(?:(by|until|bis(?: zum)?|on|am|in der) )?(?:${nextWeek}(?: on| am)? (?<a>${names})|(?<b>${names}) (?:of )?${nextWeek})`))) {
    const d = weekday((m.groups!.a ?? m.groups!.b)!);
    blank(m);
    add(m, isDue(m[1]), `Next ${d.label}`, `next ${d.short}`);
  }
  // "next week" is its Monday, and the chip says so
  for (const m of all(rest, re(`(?:in der )?${nextWeek}`))) {
    // "plan for next week" is about that week; "by next week" could be either end of it
    if (TALKED.test(before(m)) || /(?:by|until|bis(?: zum)?) $/i.test(before(m))) continue;
    blank(m);
    add(m, false, "Monday next week", "next week");
  }
  for (const m of all(rest, re(`(?:(by|until|bis(?: zum)?|on|am|next|this|coming|nächsten|nächste|kommenden|diesen) )?(?:(next|nächsten|kommenden) )?(${names})`))) {
    if (TALKED.test(before(m))) continue;
    const next = /next|nächste/i.test(`${m[1] ?? ""} ${m[2] ?? ""}`);
    const d = weekday(m[3]!);
    add(m, isDue(m[1]), next ? `Next ${d.label}` : d.label, `${next ? "next " : ""}${d.short}`);
  }
  return found;
}

function times(text: string, parts: Part[]): Found[] {
  const found: Found[] = [];
  const taken: [number, number][] = [];
  const add = (m: RegExpExecArray, hour: number, minute: number, half?: "am" | "pm") => {
    const span = spanOf(m);
    if (hour > 23 || minute > 59 || taken.some(([a, b]) => span[0] < b && span[1] > a)) return;
    taken.push(span);
    const beside = new Set(parts.map((p) => p.part)).size === 1 ? parts[0]!.part : undefined;
    const said = half ?? beside;
    const at = (h: number): Choice => ({ label: `${two(h)}:${two(minute)}`, token: `@${two(h)}:${two(minute)}` });
    let hours = [hour];
    if (said && hour <= 12) hours = [(hour % 12) + (said === "pm" ? 12 : 0)];
    // one to twelve without saying which half of the day: asked, the likelier one first
    else if (hour >= 1 && hour <= 12 && !/^0/.test(m.groups?.h ?? "")) hours = hour === 12 ? [12, 0] : hour >= 7 ? [hour, hour + 12] : [hour + 12, hour];
    found.push({ kind: "time", span, choices: hours.map(at), usedPart: !half && !!beside && hour <= 12 });
  };
  const half = (s?: string) => (s ? (s.toLowerCase().startsWith("a") ? "am" : "pm") : undefined);
  const ampm = "(a\\.?m\\.?|p\\.?m\\.?)";
  for (const m of all(text, re("(?:at )?(noon|midnight)|(?:um )?(mitternacht)|um (mittag)"))) add(m, /midnight|mitternacht/i.test(m[0]) ? 0 : 12, 0, /midnight|mitternacht/i.test(m[0]) ? "am" : "pm");
  for (const m of all(text, re(`(?:at )?(half past|quarter past|quarter to) (?<h>${HOUR})(?: ?${ampm})?|(?:um )?(halb|viertel nach|viertel vor) (?<g>${HOUR})(?: uhr)?`))) {
    const how = (m[1] ?? m[4])!.toLowerCase();
    let hour = num((m.groups!.h ?? m.groups!.g)!);
    let minute = how.includes("past") || how.includes("nach") ? 15 : how === "half past" ? 30 : 0;
    if (how === "half past") minute = 30;
    // "halb vier" is half an hour before four; "quarter to" a quarter before
    if (how === "halb" || how.endsWith("to") || how.endsWith("vor")) {
      minute = how === "halb" ? 30 : 45;
      hour = hour === 0 ? 23 : hour === 1 ? 12 : hour - 1;
    }
    add(m, hour, minute, half(m[3]));
  }
  const minuteWords = Object.keys(MINUTES).join("|");
  // where a sentence can go on after a bare hour
  const bareEnd = new RegExp(`^(?:\\s*$|\\s*[.,;!?]| (?:for|with|on|today|tomorrow|tonight|in the|and|mit|für|am|heute|morgen|morgens|abends|nachmittags|und|${Object.keys(DAY_NAME).join("|")})(?![\\p{L}]))`, "iu");
  // "at 3", "at 3:30", "at 3 30", "at 3.30", "at three thirty", "um 14.30 Uhr", "um drei"
  for (const m of all(text, re(`(at|um) (?<h>${HOUR})(?:(?:[:.h]| )(?<m>[0-5]\\d)| (?<w>${minuteWords}))?(?: ?${ampm})?( uhr(?: (?<x>${minuteWords}|[0-5]?\\d)(?![\\p{L}\\d]))?)?`))) {
    const g = m.groups!;
    const exact = g.m ?? g.w ?? m[5] ?? m[6];
    // "at three options", "um 3 Prozent": a bare number is a time only where a sentence can end after it
    const after = text.slice(m.index + m[0].length);
    // "three fifty", "14 Uhr fünfundzwanzig": minutes this reader does not know are not dropped, nothing is read
    if (!g.x && new RegExp(`^ (?:${WORDS}|fifty|forty|zehn|fünfundzwanzig|zwanzig)(?![\\p{L}])`, "iu").test(after) && (g.w || m[6])) continue;
    if (!exact && !bareEnd.test(after)) continue;
    const minutes = g.w ?? g.x;
    add(m, num(g.h!), minutes ? (MINUTES[minutes.toLowerCase()] ?? Number(minutes)) : Number(g.m ?? 0), half(m[5]));
  }
  // "3pm", "3:30 p.m." need no "at"
  for (const m of all(text, re(`(?<h>\\d{1,2})(?:[:.](?<m>[0-5]\\d))? ?${ampm}`))) {
    const h = num(m.groups!.h!);
    if (h >= 1 && h <= 12) add(m, h, Number(m.groups!.m ?? 0), half(m[3]));
  }
  return found;
}

function lengths(text: string): Found[] {
  const found: Found[] = [];
  const amount = `\\d{1,3}|${WORDS}|a|an|eine|einen|ein`;
  const fixed: [string, number][] = [
    ["for an hour and a half|für anderthalb stunden|für eineinhalb stunden", 90],
    ["for half an hour|for a half hour|für eine halbe stunde", 30],
    ["for a quarter of an hour|für eine viertelstunde", 15],
  ];
  const add = (m: RegExpExecArray, minutes: number) => {
    if (minutes < 1 || minutes > 24 * 60 || found.some((f) => m.index < f.span[1] && m.index + m[0].length > f.span[0])) return;
    const label = minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
    found.push({ kind: "length", span: spanOf(m), choices: [{ label, token: `~${minutes}m` }] });
  };
  for (const [words, minutes] of fixed) for (const m of all(text, re(words))) add(m, minutes);
  for (const m of all(text, re(`(?:for|für) (${amount}) (minutes?|mins?|minuten|hours?|stunden?)`))) {
    const n = /^(a|an|eine|einen|ein)$/i.test(m[1]!) ? 1 : num(m[1]!);
    add(m, n * (/^(h|stu)/i.test(m[2]!) ? 60 : 1));
  }
  return found;
}

// "with Sam" alone is only words ("lunch with Sam"): a task is handed over only when it is said so
const HANDED = "(?:(?:hand|give) (?:this|it) (?:over )?to|hand(?:ed)? (?:this |it )?over to|delegate(?: this| it)? to|(?:this|it) is with|(?:das )?liegt (?:jetzt )?bei|(?:das )?(?:geht|übergebe ich|gib das) an)";

function handed(text: string, people: string[]): Found[] {
  const found: Found[] = [];
  // the longest name first, so that "Sam Miller" is not read as "Sam"
  const known = [...new Set([...people, ...people.map((n) => n.split(/\s+/)[0]!)])].sort((a, b) => b.length - a.length);
  const escape = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  for (const m of all(text, re(HANDED))) {
    const after = text.slice(m.index + m[0].length);
    const named = known.map((n) => new RegExp(`^\\s+${escape(n)}(?![\\p{L}\\p{N}_])`, "iu").exec(after)).find(Boolean);
    // somebody who is not known: a capitalised word, and the person is asked about
    const other = named ?? /^\s+\p{Lu}[\p{L}'’-]*/u.exec(after);
    if (!other) continue;
    const name = other[0].trim();
    found.push({ kind: "with", span: [m.index, m.index + m[0].length + other[0].length], choices: [{ label: `With ${name}`, token: `with:${name.replace(/\s+/g, "_")}` }] });
  }
  return found;
}

/** The phrases that were said, found in what the box holds now. ``people``: the names on the People page. */
export function readSpoken(text: string, spoken: string[], today = new Date(), people: string[] = []): Reading[] {
  const heard = spoken.join("\n").toLowerCase();
  // notes, calls and lines for a note keep their words as they are
  if (!heard || /^\s*(idea|note|call|meeting|mtg|log)\s*:|^\s*>/i.test(text)) return [];
  const said = (f: Found) => heard.includes(text.slice(...f.span).toLowerCase());
  const parts: Part[] = [];
  const partSpans: HalfDay = [];
  for (const [words, part] of PARTS)
    for (const m of all(text, re(words))) {
      if (!heard.includes(m[0].toLowerCase())) continue;
      parts.push({ part });
      partSpans.push({ span: spanOf(m), namesDay: false });
    }
  const day = days(text, parts, partSpans, today).filter(said);
  const time = times(text, parts).filter(said);
  const length = lengths(text).filter(said);
  // what was typed wins over what was said
  const typed = { with: /(^|\s)with:/i.test(text), day: /(^|\s)@/.test(text), due: /(^|\s)due:/i.test(text), time: /(^|\s)@/.test(text), length: /(^|\s)~\d/.test(text) };
  const readings: Reading[] = [];
  for (const [kind, found] of [["day", day.filter((f) => f.kind === "day")], ["due", day.filter((f) => f.kind === "due")], ["time", time], ["length", length], ["with", handed(text, people).filter(said)]] as const) {
    if (!found.length || typed[kind]) continue;
    // two different days (or times) said: the person picks
    const choices = [...new Map(found.flatMap((f) => f.choices).map((c) => [c.token, c])).values()];
    const spans = found.filter((f) => !f.keepWords).map((f) => f.span);
    readings.push({ kind, id: `${kind}:${found.map((f) => text.slice(...f.span).toLowerCase()).join("|")}`, said: found.map((f) => text.slice(...f.span)).join(", "), choices, spans });
  }
  // "morning" leaves the title only with a time it settled; else it says something and stays
  const at = readings.find((r) => r.kind === "time");
  if (at && time.some((f) => f.usedPart)) {
    const inDay = (a: number, b: number) => partSpans.some((p) => p.namesDay && a >= p.span[0] && b <= p.span[1]);
    at.halfDay = partSpans.filter((p) => p.namesDay || !inDay(...p.span));
  }
  for (const m of all(text, re("(?:please )?remind me(?: to| that| about| of)?|(?:bitte )?erinnere? mich(?: bitte)?(?: daran)?"))) {
    if (!heard.includes(m[0].toLowerCase())) continue;
    readings.push({ kind: "remind", id: "remind", said: m[0], choices: [{ label: `Without “${m[0].toLowerCase()}”`, token: "" }], spans: [spanOf(m)] });
    break;
  }
  // nothing but dates said: there is nothing to call it, so nothing is offered that would not be saved
  return titleLeft(text, readings) ? readings : [];
}

/** The words of the line that are not used by these readings, as a title. */
function titleLeft(text: string, used: Reading[]): string {
  const namesDay = used.some((r) => r.kind === "day");
  const cut = used.flatMap((r) => [...r.spans, ...(r.halfDay ?? []).filter((h) => namesDay || !h.namesDay).map((h) => h.span)]).sort((a, b) => a[0] - b[0]);
  let title = "";
  let at = 0;
  for (const [a, b] of cut) {
    if (a >= at) title += `${text.slice(at, a)} `;
    at = Math.max(at, b);
  }
  title += text.slice(at);
  title = title
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1")
    .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, "")
    // "Bitte, die ..." is what is left of "Bitte erinnere mich daran, die ..."
    .replace(/^(?:please|bitte|and|und)(?![\p{L}])[,\s]*/iu, "")
    .replace(/,(?=,)/g, "");
  // "remind me tomorrow to call": the "to" was not beside "remind me"
  if (used.some((r) => r.kind === "remind")) title = title.replace(/^(?:to|that|about|of|daran)(?![\p{L}])[,\s]*/iu, "");
  return title;
}

/** The line to save: the title without what was used, and the rest in the typed syntax. */
export function compose(text: string, readings: Reading[], removed: ReadonlySet<string>, chosen: Readonly<Record<string, string>>): string {
  const used = readings.flatMap((r) => {
    if (removed.has(r.id)) return [];
    const choice = r.choices.length === 1 ? r.choices[0] : r.choices.find((c) => c.token === chosen[r.id]);
    return choice ? [{ reading: r, choice }] : [];
  });
  if (!used.length) return text;
  let title = titleLeft(text, used.map((u) => u.reading));
  if (!title) return text; // nothing would be left to call it
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return [title, ...used.map((u) => u.choice.token).filter(Boolean)].join(" ");
}

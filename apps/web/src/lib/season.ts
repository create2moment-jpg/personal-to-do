/**
 * Seasonal themes: which one is "now", for which hemisphere. Pure logic (no DOM, no clock of its own) so the
 * boundaries are unit-tested; theme.ts applies the result and Settings shows it.
 *
 * Seasons are the meteorological ones (whole months): northern winter is December-February, spring March-May,
 * summer June-August, autumn September-November; the southern hemisphere is six months apart. The festive
 * variant of winter runs from 1 December to 6 January and only exists in the northern hemisphere.
 */
export type Hemisphere = "north" | "south";
export type HemisphereChoice = "auto" | Hemisphere;
export type SeasonalTheme = "winter-festive" | "winter" | "spring" | "summer" | "autumn";
export type SeasonChoice = "off" | "auto" | SeasonalTheme;

export const SEASONAL_THEMES: SeasonalTheme[] = ["winter-festive", "winter", "spring", "summer", "autumn"];

export function isSeasonalTheme(v: unknown): v is SeasonalTheme {
  return typeof v === "string" && (SEASONAL_THEMES as string[]).includes(v);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Zones in the southern hemisphere, by prefix (the whole region) or by exact name. */
const SOUTH_PREFIXES = ["Australia/", "Antarctica/", "America/Argentina/"];
const SOUTH_ZONES = new Set([
  "Pacific/Auckland", "Pacific/Chatham", "Pacific/Fiji", "Pacific/Tongatapu", "Pacific/Apia", "Pacific/Pago_Pago", "Pacific/Samoa",
  "Pacific/Tahiti", "Pacific/Noumea", "Pacific/Port_Moresby", "Pacific/Norfolk", "Pacific/Efate", "Pacific/Rarotonga", "Pacific/Easter",
  "America/Sao_Paulo", "America/Buenos_Aires", "America/Cordoba", "America/Mendoza", "America/Montevideo", "America/Santiago",
  "America/Asuncion", "America/La_Paz", "America/Lima", "America/Bahia", "America/Fortaleza", "America/Recife", "America/Belem",
  "America/Manaus", "America/Cuiaba", "America/Campo_Grande", "America/Porto_Velho", "America/Rio_Branco", "America/Maceio",
  "America/Araguaina", "America/Noronha", "America/Santarem", "Atlantic/Stanley", "Atlantic/South_Georgia",
  "Africa/Johannesburg", "Africa/Maseru", "Africa/Mbabane", "Africa/Windhoek", "Africa/Gaborone", "Africa/Harare", "Africa/Lusaka",
  "Africa/Maputo", "Africa/Luanda", "Africa/Lubumbashi", "Africa/Blantyre", "Africa/Dar_es_Salaam", "Africa/Bujumbura", "Africa/Kigali",
  "Indian/Antananarivo", "Indian/Mauritius", "Indian/Reunion", "Indian/Comoro", "Indian/Mayotte",
]);

/** The hemisphere a time zone name (IANA, e.g. "Australia/Sydney") lies in. Unknown or empty: north. */
export function hemisphereFromZone(zone: string | undefined | null): Hemisphere {
  if (!zone) return "north";
  if (SOUTH_ZONES.has(zone) || SOUTH_PREFIXES.some((p) => zone.startsWith(p))) return "south";
  return "north";
}

export function resolveHemisphere(choice: HemisphereChoice, zone: string | undefined | null): Hemisphere {
  return choice === "auto" ? hemisphereFromZone(zone) : choice;
}

/** The device's own zone (what the person sees on their clock), "" when unknown. */
export function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** A calendar day (month 1-12), so the logic never depends on a time zone or the clock. */
export interface Day {
  year: number;
  month: number;
  day: number;
}

export function dayOf(d: Date): Day {
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

/** Last day of a month (handles leap years). */
function lastDay(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** The seasonal theme in force on a day. */
export function seasonFor(d: Day, hemisphere: Hemisphere): SeasonalTheme {
  if (hemisphere === "north" && ((d.month === 12) || (d.month === 1 && d.day <= 6))) return "winter-festive";
  // shift the southern calendar by six months, then read it as northern
  const m = hemisphere === "north" ? d.month : ((d.month + 5) % 12) + 1;
  if (m === 12 || m <= 2) return "winter";
  if (m <= 5) return "spring";
  if (m <= 8) return "summer";
  return "autumn";
}

export interface SeasonInfo {
  theme: SeasonalTheme;
  label: string;
  /** The last day of this season, e.g. "6 Jan". */
  until: string;
}

export const SEASON_LABELS: Record<SeasonalTheme, string> = {
  "winter-festive": "Winter festive",
  winter: "Winter",
  spring: "Spring",
  summer: "Summer",
  autumn: "Autumn",
};

/** The last day the season in force on `d` lasts (it changes on the day after). */
export function seasonEnd(d: Day, hemisphere: Hemisphere): { month: number; day: number } {
  const theme = seasonFor(d, hemisphere);
  if (theme === "winter-festive") return { month: 1, day: 6 };
  // walk forward to the day before the theme changes: seasons end on month ends, except the festive window
  const probe = new Date(d.year, d.month - 1, d.day);
  for (let i = 0; i < 400; i++) {
    probe.setDate(probe.getDate() + 1);
    const next = seasonFor(dayOf(probe), hemisphere);
    if (next !== theme) {
      probe.setDate(probe.getDate() - 1);
      return { month: probe.getMonth() + 1, day: probe.getDate() };
    }
  }
  return { month: d.month, day: lastDay(d.year, d.month) };
}

export function seasonInfo(d: Day, hemisphere: Hemisphere): SeasonInfo {
  const theme = seasonFor(d, hemisphere);
  const end = seasonEnd(d, hemisphere);
  return { theme, label: SEASON_LABELS[theme], until: `${end.day} ${MONTHS[end.month - 1]}` };
}

/** What "Seasonal (auto)" shows on a given day, or the fixed choice; null when seasonal themes are off. */
export function resolveSeason(choice: SeasonChoice, d: Day, hemisphere: Hemisphere): SeasonalTheme | null {
  if (choice === "off") return null;
  if (choice === "auto") return seasonFor(d, hemisphere);
  return choice;
}

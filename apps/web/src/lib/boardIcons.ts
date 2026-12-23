/** Icons on boards: loading the set when it is needed, searching it offline with everyday words, the last used ones,
 *  and an icon as SVG for the exports. */
import { useEffect, useSyncExternalStore } from "react";
import type { BoardItem } from "./board";
import type { IconNode } from "./boardIconSet";

let nodes: ReadonlyMap<string, IconNode> | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function loadIcons(): Promise<void> {
  loading ??= import("./boardIconSet").then(
    (m) => {
      nodes = m.ICON_NODES;
      listeners.forEach((f) => f());
    },
    (e: unknown) => {
      loading = null; // the next try may get it
      throw e;
    },
  );
  return loading;
}
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));

/** The set, or null while it is not here; asking for it (`wanted`) fetches it. */
export function useIcons(wanted: boolean): ReadonlyMap<string, IconNode> | null {
  const now = useSyncExternalStore(subscribe, () => nodes);
  useEffect(() => {
    if (wanted && !now) void loadIcons().catch(() => undefined);
  }, [wanted, now]);
  return now;
}

/** Before an export: the set is here if any item shows an icon. */
export async function needIcons(items: BoardItem[]): Promise<void> {
  if (items.some((i) => i.style.icon)) await loadIcons();
}
export const iconNode = (name: string): IconNode | null => nodes?.get(name) ?? null;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
/** The icon as SVG elements with its top left corner at (x, y); "" while the set is not loaded or the name is unknown. */
export function iconSvg(name: string, x: number, y: number, size: number, ink: string): string {
  const node = iconNode(name);
  if (!node) return "";
  const body = node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => k !== "key").map(([k, v]) => `${k}="${esc(String(v))}"`).join(" ")}/>`).join("");
  return `<g transform="translate(${x} ${y}) scale(${size / 24})" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

/** "ArrowDownToLine" as words: "arrow down to line". */
export const iconWords = (name: string) => name.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/([A-Z0-9])([A-Z][a-z])/g, "$1 $2").toLowerCase();

/** Everyday words → names of icons that the word does not appear in. */
const SYNONYMS: Record<string, string> = {
  database: "Database", db: "Database", storage: "Database HardDrive Archive", disk: "HardDrive", cylinder: "Database",
  person: "User UserRound", people: "Users UsersRound", team: "Users UsersRound", customer: "User UserRound", actor: "User PersonStanding", human: "PersonStanding User", account: "CircleUser User",
  company: "Building Building2 Factory", office: "Building Building2", home: "House", house: "House",
  computer: "Computer Monitor Laptop", pc: "Monitor Computer", phone: "Smartphone Phone", mobile: "Smartphone TabletSmartphone", screen: "Monitor", server: "Server", internet: "Globe Wifi", web: "Globe", website: "Globe AppWindow", world: "Globe Earth", network: "Network Share2 Wifi", api: "Webhook Plug Braces", code: "Code Braces Terminal", app: "AppWindow Smartphone",
  email: "Mail", message: "MessageSquare MessageCircle Mail", chat: "MessageCircle MessagesSquare", notification: "Bell", alert: "TriangleAlert Bell", warning: "TriangleAlert", error: "CircleX OctagonAlert", ok: "Check CircleCheck", done: "Check CircleCheck", yes: "Check", no: "X Ban", delete: "Trash2", remove: "Trash2 Minus", add: "Plus CirclePlus",
  security: "Shield Lock", secure: "Lock ShieldCheck", password: "Key Lock RectangleEllipsis", login: "LogIn Key", logout: "LogOut",
  money: "Banknote Coins DollarSign Wallet", pay: "CreditCard Banknote", payment: "CreditCard Banknote", price: "Tag", shop: "Store ShoppingCart", cart: "ShoppingCart", order: "ShoppingCart Package", delivery: "Truck Package", car: "Car", truck: "Truck", plane: "Plane",
  document: "File FileText", doc: "FileText", report: "FileText ChartColumn", chart: "ChartColumn ChartLine ChartPie", graph: "ChartLine Network", data: "Database Table ChartColumn", spreadsheet: "Table Sheet", folder: "Folder",
  time: "Clock Timer", date: "Calendar", schedule: "CalendarClock", meeting: "Users Presentation", present: "Presentation", goal: "Target Goal", idea: "Lightbulb", task: "ListTodo SquareCheck", bug: "Bug", test: "FlaskConical TestTube", deploy: "Rocket", launch: "Rocket", settings: "Settings Cog SlidersHorizontal", gear: "Cog Settings", tool: "Wrench Hammer", search: "Search", sync: "RefreshCw", upload: "Upload CloudUpload", download: "Download CloudDownload", ai: "Bot Sparkles BrainCircuit", robot: "Bot", model: "Brain Box", question: "CircleHelp", help: "CircleHelp LifeBuoy", location: "MapPin Map", print: "Printer", camera: "Camera", image: "Image", video: "Video", music: "Music", sound: "Volume2", power: "Power Zap", fast: "Zap Gauge", star: "Star", heart: "Heart", love: "Heart", fire: "Flame", light: "Sun Lightbulb", queue: "ListOrdered Layers", process: "Cog Workflow", flow: "Workflow GitBranch", decision: "GitFork Split",
};

/** The names that fit what was typed, best first; the last used ones lead. Without words: the last used, then common ones. */
export function searchIcons(query: string, names: Iterable<string>, recent: readonly string[] = [], limit = 60): string[] {
  const all = [...names];
  const has = new Set(all);
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return [...new Set([...recent, ..."Database Server Cloud User Users Monitor Smartphone Globe Lock Key Mail Bell FileText Folder Settings Cog Zap Workflow Check X TriangleAlert Info Lightbulb Target".split(" ")])].filter((n) => has.has(n)).slice(0, limit);
  const score = new Map<string, number>();
  const texts = all.map((n) => [n, ` ${iconWords(n)}`] as const);
  words.forEach((word, at) => {
    const now = new Map<string, number>();
    const give = (name: string, points: number) => has.has(name) && points > (now.get(name) ?? 0) && now.set(name, points);
    for (const [name, text] of texts) {
      if (text === ` ${word}`) give(name, 100);
      else if (text.startsWith(` ${word}`)) give(name, 60);
      else if (text.includes(` ${word}`)) give(name, 40);
      else if (word.length > 2 && text.includes(word)) give(name, 10);
    }
    const plural = word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
    for (const [key, list] of Object.entries(SYNONYMS)) if (key === word || key === plural || (word.length > 2 && key.startsWith(word))) list.split(" ").forEach((n, k) => give(n, (key === word ? 90 : 50) - k));
    for (const n of at ? [...score.keys()] : now.keys()) {
      if (!now.has(n)) score.delete(n); // every word must fit
      else score.set(n, (at ? score.get(n)! : 0) + now.get(n)!);
    }
  });
  const used = (n: string) => (recent.includes(n) ? recent.length - recent.indexOf(n) : 0);
  return [...score.keys()].sort((a, b) => used(b) - used(a) || score.get(b)! - score.get(a)! || a.length - b.length || a.localeCompare(b)).slice(0, limit);
}

const RECENT = "ppos-board-icons";
export function recentIcons(): string[] {
  try {
    const got: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(got) ? got.filter((n): n is string => typeof n === "string").slice(0, 12) : [];
  } catch {
    return [];
  }
}
export function rememberIcon(name: string): void {
  try {
    localStorage.setItem(RECENT, JSON.stringify([name, ...recentIcons().filter((n) => n !== name)].slice(0, 12)));
  } catch {
    /* storage may be blocked */
  }
}

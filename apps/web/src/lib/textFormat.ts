/** One set of names, icons, keys, fonts and colours for formatted text, used by the toolbar of Notes and by the one of boards, so that
 *  the same button looks, reads and works the same in both. Only what a place can do is shown there; the order stays this one. */
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, ALargeSmall, Baseline, Bold, Highlighter, Italic, Link2, List, ListChecks, ListOrdered, type LucideIcon, RemoveFormatting, Strikethrough, Type, Underline } from "lucide-react";
import { MOD } from "./platform";

export interface TextTool {
  label: string;
  icon: LucideIcon;
  /** The keys as they are shown in the tooltip. */
  keys?: string;
}

/** The button that opens the rest: it shows the letters "Aa". */
export const MORE_LABEL = "Text format";

export const TEXT_TOOLS = {
  bold: { label: "Bold", icon: Bold, keys: `${MOD} B` },
  italic: { label: "Italic", icon: Italic, keys: `${MOD} I` },
  underline: { label: "Underline", icon: Underline, keys: `${MOD} U` },
  strike: { label: "Strikethrough", icon: Strikethrough, keys: `${MOD} Shift S` },
  link: { label: "Link", icon: Link2, keys: `${MOD} K` },
  bullets: { label: "Bulleted list", icon: List, keys: `${MOD} Shift 8` },
  numbers: { label: "Numbered list", icon: ListOrdered, keys: `${MOD} Shift 7` },
  checks: { label: "Checklist", icon: ListChecks, keys: `${MOD} Shift 9` },
  left: { label: "Align left", icon: AlignLeft },
  center: { label: "Align centre", icon: AlignCenter },
  right: { label: "Align right", icon: AlignRight },
  justify: { label: "Justify", icon: AlignJustify },
  top: { label: "Text at the top", icon: AlignVerticalJustifyStart },
  middle: { label: "Text in the middle", icon: AlignVerticalJustifyCenter },
  bottom: { label: "Text at the bottom", icon: AlignVerticalJustifyEnd },
  font: { label: "Font", icon: Type },
  size: { label: "Text size", icon: ALargeSmall },
  color: { label: "Text colour", icon: Baseline },
  highlight: { label: "Highlight", icon: Highlighter, keys: `${MOD} Shift H` },
  clear: { label: "Clear formatting", icon: RemoveFormatting },
} satisfies Record<string, TextTool>;
export type TextToolId = keyof typeof TEXT_TOOLS;

/** The groups of the opened toolbar, from left to right. */
export const TEXT_GROUPS: readonly (readonly TextToolId[])[] = [
  ["font", "size"],
  ["bold", "italic", "underline", "strike", "link"],
  ["color", "highlight"],
  ["left", "center", "right", "justify"],
  ["top", "middle", "bottom"],
  ["bullets", "numbers", "checks"],
  ["clear"],
];

export const tip = (t: TextTool) => (t.keys ? `${t.label} (${t.keys})` : t.label);

/** Fonts: the one the app ships and those a system has. Nothing is loaded from the internet, so a font can look a little different on
 *  another computer. The id is what is stored; `sans` is the usual one and is not stored. In CSS: `--tf-font-<id>`. */
export const FONTS = [
  { id: "sans", label: "Sans", stack: '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif' },
  { id: "serif", label: "Serif", stack: '"Iowan Old Style", Charter, "Palatino Linotype", Palatino, Georgia, "Noto Serif", serif' },
  { id: "mono", label: "Mono", stack: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace' },
  { id: "hand", label: "Handwriting", stack: '"Segoe Print", "Bradley Hand", "Chalkboard SE", "Comic Sans MS", "Comic Neue", "URW Chancery L", cursive' },
] as const;
export type FontId = (typeof FONTS)[number]["id"];
export const isFont = (f: unknown): f is FontId => FONTS.some((x) => x.id === f);

/** Sizes of words in a note, beside the normal one. (An item on a board has its own sizes.) */
export const SIZES = [
  { id: "small", label: "Small", em: 0.85 },
  { id: "large", label: "Large", em: 1.25 },
  { id: "larger", label: "Larger", em: 1.5 },
  { id: "huge", label: "Huge", em: 2 },
] as const;

/** Text colours; the id is stored, none is the normal colour. In CSS: `--tf-<id>` (styles/text-format.css), which is light or dark as the
 *  theme is. The values are the same as there; `light` is what a picture on white paper is drawn with. */
export const COLORS = [
  { id: "gray", label: "Gray", light: "#55555F", dark: "#CFCFD8" },
  { id: "red", label: "Red", light: "#A61B12", dark: "#FFBAB3" },
  { id: "orange", label: "Orange", light: "#8A4200", dark: "#FFC28A" },
  { id: "yellow", label: "Yellow", light: "#6B5200", dark: "#F2D45C" },
  { id: "green", label: "Green", light: "#155C34", dark: "#8BE6A9" },
  { id: "teal", label: "Teal", light: "#0B5A60", dark: "#7FE0E4" },
  { id: "blue", label: "Blue", light: "#1B49AB", dark: "#B2CEFF" },
  { id: "purple", label: "Purple", light: "#642AA8", dark: "#DBC5FF" },
  { id: "pink", label: "Pink", light: "#9B1959", dark: "#FFB8D7" },
] as const;
export type ColorId = (typeof COLORS)[number]["id"];
export const isColor = (c: unknown): c is ColorId => COLORS.some((x) => x.id === c);

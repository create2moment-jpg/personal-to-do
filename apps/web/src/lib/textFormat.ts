/** One set of names, icons, keys, fonts and colours for formatted text, used by the toolbar of Notes and by the one of boards, so that
 *  the same button looks, reads and works the same in both. Only what a place can do is shown there; the order stays this one. */
import { AlignCenter, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, ALargeSmall, Baseline, Bold, Italic, Link2, List, ListChecks, ListOrdered, type LucideIcon, Strikethrough, Type, Underline } from "lucide-react";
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
  top: { label: "Text at the top", icon: AlignVerticalJustifyStart },
  middle: { label: "Text in the middle", icon: AlignVerticalJustifyCenter },
  bottom: { label: "Text at the bottom", icon: AlignVerticalJustifyEnd },
  font: { label: "Font", icon: Type },
  size: { label: "Text size", icon: ALargeSmall },
  color: { label: "Text colour", icon: Baseline },
} satisfies Record<string, TextTool>;
export type TextToolId = keyof typeof TEXT_TOOLS;

/** The groups of the opened toolbar, from left to right. */
export const TEXT_GROUPS: readonly (readonly TextToolId[])[] = [
  ["bold", "italic", "underline", "strike", "link"],
  ["bullets", "numbers", "checks"],
  ["left", "center", "right"],
  ["top", "middle", "bottom"],
  ["font", "size", "color"],
];

export const tip = (t: TextTool) => (t.keys ? `${t.label} (${t.keys})` : t.label);

/** Fonts: the one the app ships and those a system has. Nothing is loaded from the internet, so a font can look a little different on
 *  another computer. The key is what is stored; `sans` is the usual one and is not stored. */
export const FONTS = {
  sans: { label: "Sans", css: "var(--font)" },
  serif: { label: "Serif", css: '"Iowan Old Style", Charter, "Palatino Linotype", Palatino, Georgia, "Noto Serif", serif' },
  mono: { label: "Mono", css: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace' },
  hand: { label: "Handwriting", css: '"Segoe Print", "Bradley Hand", "Chalkboard SE", "Comic Sans MS", "Comic Neue", "URW Chancery L", cursive' },
} as const;
export type FontId = keyof typeof FONTS;
export const isFont = (f: unknown): f is FontId => typeof f === "string" && Object.hasOwn(FONTS, f);

/** Text colours by name (the name is stored): one for light paper, one for dark. All can be read on every item colour and on the page. */
export const TEXT_COLORS = {
  gray: { label: "Gray", light: "#55555F", dark: "#CFCFD8" },
  red: { label: "Red", light: "#A61B12", dark: "#FFB3AC" },
  orange: { label: "Orange", light: "#8A4200", dark: "#FFC28A" },
  green: { label: "Green", light: "#155C34", dark: "#8BE6A9" },
  blue: { label: "Blue", light: "#1B49AB", dark: "#B2CEFF" },
  purple: { label: "Purple", light: "#642AA8", dark: "#DBC5FF" },
  pink: { label: "Pink", light: "#9B1959", dark: "#FFB8D7" },
} as const;
export type TextColorId = keyof typeof TEXT_COLORS;
export const isTextColor = (c: unknown): c is TextColorId => typeof c === "string" && Object.hasOwn(TEXT_COLORS, c);

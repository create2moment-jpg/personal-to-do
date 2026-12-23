/** What a model proposed and was left out because it names something locked; "" when nothing was. */
export function leftOutLocked(n: number | undefined, what = "line"): string {
  if (!n) return "";
  return ` ${n} ${what}${n === 1 ? "" : "s"} left out: ${n === 1 ? "it names" : "they name"} something locked.`;
}

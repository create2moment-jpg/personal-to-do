/** A template's {{date}}, {{time}}, {{weekday}} and {{title}} filled in, as for a new note; other braces stay as written. */
export function fillTemplate(body: string, title: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const values: Record<string, string> = {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    weekday: now.toLocaleDateString("en-US", { weekday: "long" }),
    title,
  };
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name: string) => values[name.toLowerCase()] ?? all);
}

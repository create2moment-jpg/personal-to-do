import { expect, test, type Page } from "@playwright/test";

/**
 * A night run, not part of every run: PPOS_NIGHT=1 npx playwright test e2e/night-prepare.spec
 * A random walk through the real preparation sheet in two windows: typing, putting (also typing meanwhile), Undo,
 * reload, closing, a failed write. After every step each typed line is in a box, stored or in the note, and none is in
 * the note twice.
 */
test.skip(!process.env.PPOS_NIGHT, "a night test: set PPOS_NIGHT=1");
test.use({ serviceWorkers: "block" });

const STEPS = Number(process.env.PPOS_NIGHT_STEPS ?? 120);

for (const seed of [1, 2, 3])
  test(`random walk through the sheet, seed ${seed}`, async ({ page, context, request }) => {
    test.setTimeout(STEPS * 8000);
    let state = seed;
    const pick = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const title = `Night ${seed} ${Date.now()}`;
    const start = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const { id } = (await (await request.post("/api/meetings", { data: { title, start_at: start, minutes: 30, people: [`Who ${title}`] } })).json()) as { id: string };
    const other = await context.newPage();
    const pages = [page, other];
    const typed: string[] = [];
    let count = 0;

    const sheetIn = (p: Page) => p.getByRole("dialog", { name: "Prepare" });
    const boxIn = (p: Page) => sheetIn(p).getByLabel("Your own lines");
    const open = async (p: Page) => {
      await p.getByRole("button", { name: /Search or jump to/ }).click();
      await expect(p.getByPlaceholder(/^Search, or do/)).toBeFocused();
      await p.keyboard.type(`prepare meeting ${title}`);
      await p.getByRole("option", { name: new RegExp(title) }).first().click();
      await expect(boxIn(p)).toBeVisible();
    };
    const type = async (p: Page) => {
      const line = `line ${seed} ${++count};`;
      typed.push(line);
      await boxIn(p).click();
      await p.keyboard.press("Control+End");
      await p.keyboard.type(`${(await boxIn(p).inputValue()) ? "\n" : ""}${line}`);
    };
    const stored = async () => ((await (await request.get(`/api/prepare/lines?key=${encodeURIComponent(`meeting:${id}`)}`)).json()) as { text: string }).text;
    const note = async () => {
      const found = ((await (await request.get("/api/notes/titles")).json()) as { id: string; title: string }[]).find((n) => n.title.startsWith(title));
      return found ? ((await (await request.get(`/api/notes/${found.id}`)).json()) as { body: string }).body : "";
    };

    for (const p of pages) {
      await p.goto("/#/today");
      await open(p);
    }
    for (let step = 0; step < STEPS; step++) {
      const p = pages[pick(2)]!;
      const act = ["type", "type", "type", "put", "put", "putTyping", "putFailed", "undo", "reload", "close"][pick(10)]!;
      const put = sheetIn(p).getByRole("button", { name: "Put into the note" });
      await test.step(`${step} ${act}`, async () => {
        if (act === "type") await type(p);
        else if (act === "undo") {
          const undo = p.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).first();
          if (await undo.isVisible()) await undo.click({ timeout: 2000 }).catch(() => undefined);
        } else if (act === "reload") {
          await p.reload();
          await open(p);
        } else if (act === "close") {
          await p.keyboard.press("Escape");
          await expect(sheetIn(p)).toHaveCount(0);
          await open(p);
        } else if (await put.isEnabled()) {
          if (act === "putFailed") await p.route("**/api/prepare/note", (r) => r.abort(), { times: 1 });
          if (act === "putTyping") {
            await p.route("**/api/prepare/note", async (r) => (await new Promise((done) => setTimeout(done, 700)), r.continue()), { times: 1 });
            await put.click();
            await type(p);
          } else await put.click();
          await expect(put.or(boxIn(p)).first()).toBeVisible();
        }
        await expect
          .poll(async () => {
            const everywhere = [await stored(), await note(), ...(await Promise.all(pages.map((x) => boxIn(x).inputValue())))].join("\n");
            return typed.filter((l) => !everywhere.includes(l));
          })
          .toEqual([]);
        const body = await note();
        expect(typed.filter((l) => body.split(l).length > 2)).toEqual([]);
        // two windows are merged line by line: no second text, and the box never grows by itself
        for (const text of [await stored(), ...(await Promise.all(pages.map((x) => boxIn(x).inputValue())))]) {
          expect(text).not.toContain("Conflict copy");
          expect(text.split("\n").length).toBeLessThanOrEqual(typed.length + 2);
        }
      });
    }
  });

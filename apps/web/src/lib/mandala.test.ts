import { describe, expect, it } from "vitest";
import type { MandalaOut } from "./api.gen";
import { asList, nextUp, neighbour, nextSpot, pastedLines, placeAt, summary } from "./mandala";

const chart = (cells: Record<string, string>): MandalaOut => ({ id: "m", topic: cells["0"] ?? "", created_at: "", updated_at: "", cells: Object.fromEntries(Object.entries(cells).map(([k, text]) => [k, { text: text.replace("*", ""), task_id: null, done: text.endsWith("*") }])) });

describe("mandala chart", () => {
  it("shows a part twice, from one cell", () => {
    for (let n = 1; n <= 8; n++) expect(placeAt(0, n)).toBe(placeAt(n, 0));
    const places = new Set(Array.from({ length: 81 }, (_, i) => placeAt(Math.floor(i / 9), i % 9)));
    expect(places.size).toBe(73); // 81 on the page, 8 of them again
  });
  it("Enter visits every cell once and ends", () => {
    let at: [number, number] | null = [0, 0];
    const seen: string[] = [];
    while (at) {
      seen.push(placeAt(...at));
      at = nextSpot(...at);
    }
    expect(new Set(seen).size).toBe(73);
    expect(seen).toHaveLength(73);
  });
  it("arrows cross the edge of a box and stop at the edge of the page", () => {
    expect(neighbour(0, 5, 1, 0)).toEqual([5, 4]);
    expect(neighbour(0, 2, 0, -1)).toEqual([2, 7]);
    expect(neighbour(1, 1, -1, 0)).toBeNull();
    expect(neighbour(8, 8, 0, 1)).toBeNull();
  });
  it("reads a pasted list", () => expect(pastedLines("- one\n\n2) two\n * [x] three\r\n4 wheels")).toEqual(["one", "two", "three", "4 wheels"]));
  it("sums up and copies as a list", () => {
    const m = chart({ "0": "Radar", "2": "Data", "2.1": "Ask*", "3.4": "Alone" });
    expect(summary(m)).toBe("1 of 8 parts, 1 of 2 steps done");
    expect(asList(m)).toBe("# Radar\n\n- Data\n  - [x] Ask\n- Part 3\n  - [ ] Alone\n");
  });
  it("says what is next: an open step here, one elsewhere, then something to write", () => {
    const cells = { "0": "T", "1": "A", "2": "B", "1.2": "a2", "2.3": "b3" };
    expect(nextUp(chart(cells), 0)).toEqual({ at: [1, 2], text: "a2", write: false });
    expect(nextUp(chart(cells), 2)?.at).toEqual([2, 3]);
    expect(nextUp(chart({ ...cells, "2.3": "b3*" }), 2)?.at).toEqual([1, 2]);
    expect(nextUp(chart({ ...cells, "1.2": "a2*", "2.3": "b3*" }), 2)).toEqual({ at: [2, 1], text: "B", write: true });
    expect(nextUp(chart({ "0": "T" }), 0)).toBeNull();
  });
});

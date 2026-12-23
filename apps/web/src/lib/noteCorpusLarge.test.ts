// @vitest-environment jsdom
// The slowest sample of noteCorpusStable.test.ts.
import { describe } from "vitest";
import { slowest, stable } from "./noteCorpusKit";

describe("every corpus is stable: saving what was saved changes nothing", () => stable(slowest));

import { describe, expect, test } from "vitest";
import { picturesAsText } from "../components/prompt/ProposalText";
import { besideText } from "../components/prompt/usePlace";
import { fillOutsideCode, outsideCode } from "./fillTemplate";
import { parseBlanks } from "./blanks";

describe("a template's own blanks", () => {
  const body = "With {{who}} ({{kind:call|visit}}), {{room=lab}}, {{left}}.\n`{{code}}`\n```\n{{who}}\n```";
  test("only those outside code are asked", () => expect(parseBlanks(outsideCode(body)).map((b) => b.name)).toEqual(["who", "kind", "room", "left"]));
  test("filled as the server fills them; one left empty stays", () => expect(fillOutsideCode(body, { who: "Ada" })).toBe("With Ada (call), lab, {{left}}.\n`{{code}}`\n```\n{{who}}\n```"));
});

test("beside the text only where the pane has room", () => {
  expect(besideText(900, 1300, 14)).toBe(907);
  expect(besideText(900, 1200, 14)).toBeNull();
});

test("a preview asks for no picture", () => {
  expect(picturesAsText('a ![p](https://x.test/b.png) <img src="https://x.test/a.png">')).toBe("a (picture: p, `https://x.test/b.png`) `(a picture)`");
});

import { describe, expect, it } from "vitest";
import {
  CLEAN_TOOLS,
  countText,
  formatJson,
  joinLines,
  joinShellLines,
  looksLikeSecret,
  minifyJson,
  padLabel,
  removeBlankLines,
  removeDuplicateLines,
  sortLines,
  straightenText,
  stripPrompt,
  stripPrompts,
  trimLineEnds,
  extendToLines,
} from "./scratchClean";

describe("line tools", () => {
  it("trims the end of every line and nothing else", () => {
    expect(trimLineEnds("a  \n\tb\t \n  c\nd \u00a0")).toBe("a\n\tb\n  c\nd");
    expect(trimLineEnds("x  \r\ny")).toBe("x\r\ny");
    expect(trimLineEnds("")).toBe("");
  });

  it("joins lines into one with single spaces", () => {
    expect(joinLines("a\n  b  \n\n c\r\nd")).toBe("a b c d");
    expect(joinLines("\n\n")).toBe("");
  });

  it("joins shell lines that end in a backslash, only those", () => {
    const text = "docker run \\\n  -p 80:80 \\   \n  --name x \\\n  img\nnext line\n";
    expect(joinShellLines(text)).toBe("docker run -p 80:80 --name x img\nnext line\n");
    expect(joinShellLines("a\nb")).toBe("a\nb");
    expect(joinShellLines("path C:\\dir\\\nrest")).toBe("path C:\\dir rest");
  });

  it("removes blank lines and keeps a final line break", () => {
    expect(removeBlankLines("a\n\n  \nb\n\n")).toBe("a\nb\n");
    expect(removeBlankLines("a\n\nb")).toBe("a\nb");
    expect(removeBlankLines("\n\n")).toBe("");
  });

  it("sorts lines, numbers by value, case together", () => {
    expect(sortLines("b\nA\na\nB")).toBe("A\na\nB\nb");
    expect(sortLines("item10\nitem2\nitem1\n")).toBe("item1\nitem2\nitem10\n");
    expect(sortLines("b\n\na")).toBe("\na\nb");
  });

  it("removes duplicate lines keeping the first", () => {
    expect(removeDuplicateLines("a\nb\na\nc\nb\n")).toBe("a\nb\nc\n");
    expect(removeDuplicateLines("A\na\nA")).toBe("A\na"); // exact match
    expect(removeDuplicateLines("x\n\n\ny")).toBe("x\n\ny");
  });
});

describe("straightenText", () => {
  it("curly quotes, dashes, non-breaking and zero-width spaces", () => {
    expect(straightenText("“hi” ‘there’ it’s")).toBe(`"hi" 'there' it's`);
    expect(straightenText("ls –la —version a — b")).toBe("ls -la --version a -- b");
    expect(straightenText("a\u00a0b\u202fc\u200bd\ufeffe…")).toBe("a b cde...");
  });
  it("leaves plain text alone", () => {
    expect(straightenText("plain \"text\" -- with 'quotes'\ttab")).toBe("plain \"text\" -- with 'quotes'\ttab");
  });
});

describe("stripPrompts", () => {
  it("strips $ and > prompts, keeps indentation", () => {
    expect(stripPrompts("$ ls -la\n  $ cd /tmp\n> echo hi\nplain")).toBe("ls -la\n  cd /tmp\necho hi\nplain");
  });
  it("only touches a # that is followed by a command", () => {
    expect(stripPrompt("# systemctl restart nginx", true)).toBe("systemctl restart nginx");
    expect(stripPrompt("# rm -rf /tmp/x", true)).toBe("rm -rf /tmp/x");
    expect(stripPrompt("# ./deploy.sh", true)).toBe("./deploy.sh");
    expect(stripPrompt("# make sure you back up")).toBe("# make sure you back up");
    expect(stripPrompt("# install the package")).toBe("# install the package");
    expect(stripPrompt("# cd to the folder first.")).toBe("# cd to the folder first.");
    expect(stripPrompt("#!/bin/bash")).toBe("#!/bin/bash");
    expect(stripPrompt("## Title")).toBe("## Title");
    expect(stripPrompt("#hashtag")).toBe("#hashtag");
  });
  it("does not touch money, shell variables or a bare >", () => {
    expect(stripPrompt("$5 for lunch")).toBe("$5 for lunch");
    expect(stripPrompt("$HOME/bin")).toBe("$HOME/bin");
    expect(stripPrompt(">")).toBe(">");
    expect(stripPrompt("a > b")).toBe("a > b");
  });
  it("knows user@host prompts and PowerShell prompts", () => {
    expect(stripPrompt("me@box:~/src$ git status")).toBe("git status");
    expect(stripPrompt("root@srv:/etc# ls")).toBe("ls");
    expect(stripPrompt("[me@box src]$ make")).toBe("make");
    expect(stripPrompt("PS C:\\Users\\me> Get-Date")).toBe("Get-Date");
  });
});

describe("JSON", () => {
  it("formats with two spaces and keeps every value exactly", () => {
    const r = formatJson('{"a":1,"b":[1,2,{"c":"x, y: z"}],"e":{},"f":[],"big":12345678901234567890,"s":"q\\"uote"}');
    expect(r).toEqual({
      ok: true,
      text: '{\n  "a": 1,\n  "b": [\n    1,\n    2,\n    {\n      "c": "x, y: z"\n    }\n  ],\n  "e": {},\n  "f": [],\n  "big": 12345678901234567890,\n  "s": "q\\"uote"\n}',
    });
  });
  it("minifies", () => {
    expect(minifyJson('{\n  "a": [1, 2],\n  "t": "a  b"\n}\n')).toEqual({ ok: true, text: '{"a":[1,2],"t":"a  b"}\n' });
  });
  it("round trips format then minify", () => {
    const src = '{"k":[true,false,null,-1.5e3,"é \\u00e9"],"n":{"m":[]}}';
    const f = formatJson(src);
    expect(f.ok && minifyJson(f.text)).toEqual({ ok: true, text: src });
  });
  it("says so and changes nothing for invalid JSON", () => {
    const r = formatJson("{a: 1}");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/isn’t valid JSON, so nothing was changed/);
    expect(minifyJson("").ok).toBe(false);
    expect(formatJson("1 2").ok).toBe(false);
  });
  it("accepts a bare value", () => {
    expect(formatJson('"x"')).toEqual({ ok: true, text: '"x"' });
    expect(formatJson(" 42 ")).toEqual({ ok: true, text: " 42 " });
  });
});

describe("tool list", () => {
  it("has the tools the page offers, each with a unique id", () => {
    const ids = CLEAN_TOOLS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["trim", "join", "join-shell", "blank", "sort", "dedupe", "straight", "prompts", "json", "json-min", "upper", "lower"]));
  });
  it("upper and lower case", () => {
    const run = (id: string, t: string) => CLEAN_TOOLS.find((x) => x.id === id)!.run(t);
    expect(run("upper", "aé\nb")).toEqual({ ok: true, text: "AÉ\nB" });
    expect(run("lower", "AÉ\nB")).toEqual({ ok: true, text: "aé\nb" });
  });
});

describe("looksLikeSecret", () => {
  it("spots keys, passwords and tokens", () => {
    expect(looksLikeSecret("-----BEGIN OPENSSH " + "PRIVATE KEY-----\nabc")).toBe(true); // built in two parts: the repository scanner must not see a key here
    expect(looksLikeSecret("db password = hunter2hunter")).toBe(true);
    expect(looksLikeSecret("PASSWORD=s3cretvalue")).toBe(true);
    expect(looksLikeSecret("token: ghp_" + "a".repeat(36))).toBe(true);
    expect(looksLikeSecret("key " + "AKIA" + "ABCDEFGHIJKLMNOP")).toBe(true);
    expect(looksLikeSecret("Authorization: Bearer " + "x".repeat(40))).toBe(true);
    expect(looksLikeSecret("postgres://admin:pa55w0rd@db.local/x")).toBe(true);
  });
  it("is quiet about ordinary text and placeholders", () => {
    expect(looksLikeSecret("remember to change the password tomorrow")).toBe(false);
    expect(looksLikeSecret("password=$DB_PASSWORD")).toBe(false);
    expect(looksLikeSecret("password=<your password>")).toBe(false);
    expect(looksLikeSecret("docker compose up -d")).toBe(false);
    expect(looksLikeSecret("")).toBe(false);
  });
});

describe("labels and counts", () => {
  it("names a tab by title, else first line, else Empty pad", () => {
    expect(padLabel("Deploy", "x")).toBe("Deploy");
    expect(padLabel("", "\n\n  first line here\nsecond")).toBe("first line here");
    expect(padLabel("", "   \n")).toBe("Empty pad");
    expect(padLabel("", "a".repeat(40))).toBe("a".repeat(27) + "…");
  });
  it("counts lines and characters (an emoji is one)", () => {
    expect(countText("")).toEqual({ lines: 0, chars: 0 });
    expect(countText("a\nb\n")).toEqual({ lines: 3, chars: 4 });
    expect(countText("😀")).toEqual({ lines: 1, chars: 1 });
  });
});

describe("line tools keep the final line break and work on whole lines", () => {
  it("extendToLines widens a selection to whole lines, including the last line break", () => {
    const t = "one\ntwo\nthree\nfour\n";
    expect(extendToLines(t, 5, 10)).toEqual({ start: 4, end: 14 }); // "wo\nthre" -> "two\nthree\n"
    expect(extendToLines(t, 4, 8)).toEqual({ start: 4, end: 8 }); // already whole lines with their break
    expect(extendToLines("a\nb", 0, 3)).toEqual({ start: 0, end: 3 }); // last line without a break
  });
  it("sort, join and blank-line removal keep the trailing break", () => {
    expect(sortLines("b\na\n")).toBe("a\nb\n");
    expect(joinLines("a\n\n b \n")).toBe("a b\n");
    expect(joinLines("a\nb")).toBe("a b");
    expect(removeBlankLines("a\n\n\nb\n")).toBe("a\nb\n");
  });
});

describe("strip prompts is careful", () => {
  it("never turns a comment into a command", () => {
    expect(stripPrompts("# install the thing\nsudo apt install x")).toBe("# install the thing\nsudo apt install x");
    expect(stripPrompts("# ls -la")).toBe("# ls -la"); // no clear root prompt in this text
  });
  it("strips # only when the same text has a clear root prompt", () => {
    expect(stripPrompts("[root@box etc]# ls\n# systemctl restart x")).toBe("ls\nsystemctl restart x");
    expect(stripPrompts("root@box:/etc# ls\n# cd /tmp")).toBe("ls\ncd /tmp");
  });
  it("leaves ordinary text with @, $ and # alone", () => {
    for (const t of ["anna@example.com owes me $50", "git@github.com:org/repo.git #main", "PS use the menu File > Save as"]) {
      expect(stripPrompts(t)).toBe(t);
    }
  });
  it("user@host needs a path and $ or #; PowerShell needs a drive or a slash path", () => {
    expect(stripPrompts("me@box:~$ ls -l")).toBe("ls -l");
    expect(stripPrompts("me@box:/var/log$ tail x")).toBe("tail x");
    expect(stripPrompts("[me@box dir]$ ls")).toBe("ls");
    expect(stripPrompts("PS C:\\Users\\me> Get-Date")).toBe("Get-Date");
    expect(stripPrompts("PS /home/me> pwsh")).toBe("pwsh");
    expect(stripPrompts("me@box $ nothing")).toBe("me@box $ nothing");
  });
});

describe("join shell lines only after an odd number of backslashes", () => {
  it("joins one backslash, leaves an escaped backslash", () => {
    expect(joinShellLines("a \\\n  b")).toBe("a b");
    expect(joinShellLines("a \\\\\nb")).toBe("a \\\\\nb");
    expect(joinShellLines("a \\\\\\\nb")).toBe("a \\\\ b");
  });
});

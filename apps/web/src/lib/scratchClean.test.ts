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
    expect(joinShellLines("path C:\\dir\\\nrest")).toBe("path C:\\dirrest"); // no space around the break: none is added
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
    expect(removeDuplicateLines("x\n\n\ny\nx")).toBe("x\n\n\ny"); // blank lines stay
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
    expect(stripPrompts("$ ls -la\n  $ cd /tmp &&\n> echo hi\nplain")).toBe("ls -la\n  cd /tmp &&\necho hi\nplain");
  });
  it("never touches a line that starts with #", () => {
    for (const l of ["# systemctl restart nginx", "# rm -rf /tmp/x", "# ./deploy.sh", "# make sure you back up", "#!/bin/bash", "## Title", "#hashtag"]) {
      expect(stripPrompt(l)).toBe(l);
    }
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
  it("strips a root prompt on its own line and leaves # comments next to it", () => {
    expect(stripPrompts("[root@box etc]# ls\n# systemctl restart x")).toBe("ls\n# systemctl restart x");
    expect(stripPrompts("root@box:/etc# ls\n# cd /tmp")).toBe("ls\n# cd /tmp");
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

describe("strip prompts needs a space after the sign and a path at ~ or /", () => {
  it("leaves addresses that only look like a prompt", () => {
    for (const t of ["git@github.com:org/repo.git#v1.2.0", "deploy@web1:$HOME/backup/", "user@host:/srv/$APP/data", "bob@example.com:#12 is done", "me@box:~$ls", "$ 100", "$ 100 for lunch"]) {
      expect(stripPrompts(t)).toBe(t);
    }
  });
  it("accepts a (name) before user@host and strips > only under a stripped $ or user@host line", () => {
    expect(stripPrompts("(venv) me@box:~/app$ pip list")).toBe("pip list");
    expect(stripPrompts("$ docker run \\\n> -p 80:80 \\\n> nginx")).toBe("docker run \\\n-p 80:80 \\\nnginx");
    expect(stripPrompts("> quoted mail line\n> another")).toBe("> quoted mail line\n> another");
    expect(stripPrompts("PS C:\\x> dir\n> quoted")).toBe("dir\n> quoted");
  });
});

describe("join shell lines is careful", () => {
  it("adds a space only where there was one, and never joins a comment line", () => {
    expect(joinShellLines("abc\\\ndef")).toBe("abcdef");
    expect(joinShellLines("a \\\nb")).toBe("a b");
    expect(joinShellLines("a\\\n  b")).toBe("a b");
    expect(joinShellLines("# a comment \\\necho hi")).toBe("# a comment \\\necho hi");
    expect(joinShellLines("last \\\n")).toBe("last \\\n"); // nothing follows: left as it is
    expect(joinShellLines("a \\\r\n  b\r\nc")).toBe("a b\r\nc");
  });
});

// Ordinary texts: a tool must leave what it does not recognise exactly as it was. Every tool is run on every text;
// a tool not listed for a text must return it unchanged (the two JSON tools must refuse it).
describe("no tool changes what it does not recognise", () => {
  const same = <T>(x: T) => x;
  const texts: { name: string; text: string; changes: Record<string, string> }[] = [
    {
      name: "a mail",
      text: "Hi Bob,\n> did you pay the $ 100?\nYes, # 4 is done.\n\nbob@example.com:#12 is done",
      changes: {
        join: "Hi Bob, > did you pay the $ 100? Yes, # 4 is done. bob@example.com:#12 is done",
        blank: "Hi Bob,\n> did you pay the $ 100?\nYes, # 4 is done.\nbob@example.com:#12 is done",
        sort: "\n> did you pay the $ 100?\nbob@example.com:#12 is done\nHi Bob,\nYes, # 4 is done.",
      },
    },
    {
      name: "Markdown",
      text: "# Notes\n\n> a quote\n- item\n- item\n",
      changes: {
        join: "# Notes > a quote - item - item\n",
        blank: "# Notes\n> a quote\n- item\n- item\n",
        sort: "\n- item\n- item\n# Notes\n> a quote\n",
        dedupe: "# Notes\n\n> a quote\n- item\n",
      },
    },
    {
      name: "YAML",
      text: "services:\n  web:\n    image: nginx # latest\n",
      changes: {
        join: "services: web: image: nginx # latest\n",
        sort: "    image: nginx # latest\n  web:\nservices:\n",
      },
    },
    {
      name: "a Makefile",
      text: "all:\n\t# build it\n\t$(CC) -o app main.c\n",
      changes: {
        join: "all: # build it $(CC) -o app main.c\n",
        sort: "\t# build it\n\t$(CC) -o app main.c\nall:\n",
      },
    },
    {
      name: "Python",
      text: "def f(x):\n    # keep \\\n    return x > 1\n>>> f(2)\n",
      changes: {
        join: "def f(x): # keep \\ return x > 1 >>> f(2)\n",
        sort: "    # keep \\\n    return x > 1\n>>> f(2)\ndef f(x):\n",
      },
    },
    {
      name: "a shell script",
      text: "#!/bin/sh\n# restart the service\nsystemctl restart app\necho \"$HOME\" > out.log\n",
      changes: {
        join: "#!/bin/sh # restart the service systemctl restart app echo \"$HOME\" > out.log\n",
        sort: "# restart the service\n#!/bin/sh\necho \"$HOME\" > out.log\nsystemctl restart app\n",
      },
    },
    {
      name: "a German letter",
      text: "Sehr geehrte Frau Müller,\n\nviele Grüße – „Hallo“\n",
      changes: {
        join: "Sehr geehrte Frau Müller, viele Grüße – „Hallo“\n",
        blank: "Sehr geehrte Frau Müller,\nviele Grüße – „Hallo“\n",
        sort: "\nSehr geehrte Frau Müller,\nviele Grüße – „Hallo“\n",
        straight: "Sehr geehrte Frau Müller,\n\nviele Grüße - \"Hallo\"\n",
      },
    },
  ];
  for (const t of texts) {
    it(t.name, () => {
      for (const tool of CLEAN_TOOLS) {
        const r = tool.run(t.text);
        if (tool.id === "json" || tool.id === "json-min") expect(r.ok, tool.id).toBe(false);
        else {
          const want = tool.id === "upper" ? t.text.toUpperCase() : tool.id === "lower" ? t.text.toLowerCase() : same(t.changes[tool.id] ?? t.text);
          expect(r, tool.id).toEqual({ ok: true, text: want });
        }
      }
    });
  }
});

describe("a quote below a command is not its continuation", () => {
  it("strips > only where the line above goes on", () => {
    expect(stripPrompts("$ make\n> quoted answer")).toBe("make\n> quoted answer");
    expect(stripPrompts("$ ls |\n> grep a &&\n> echo\n> not this")).toBe("ls |\ngrep a &&\necho\n> not this");
    expect(stripPrompts("$ cat <<EOF\n> hello\n> EOF\n> later")).toBe("cat <<EOF\nhello\nEOF\n> later");
  });
});

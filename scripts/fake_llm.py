#!/usr/bin/env python3
"""Deterministic stand-in for a local Ollama server (tests and demos only).

Implements Ollama's /api/tags and /api/chat, and the OpenAI-compatible
/v1/models and /v1/chat/completions (llama.cpp server, vLLM, LM Studio).
The "improved" prompt restructures the original into Goal / Context / Ask so
the UI flow can be exercised without a real model. Binds to 127.0.0.1 only.
"""

from __future__ import annotations

import json
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def improve(user_message: str) -> str:
    m = re.search(r"<<<\n(.*)\n>>>", user_message, re.DOTALL)
    original = (m.group(1) if m else user_message).strip()
    first = original.split("\n")[0].rstrip(".")
    return (
        f"Goal: {first[:1].upper() + first[1:]}.\n"
        "Context: [language/framework], [relevant files or functions].\n"
        "Constraints: keep behaviour unchanged; small, reviewable steps.\n"
        "Output: the changed code plus a short explanation of each step."
    )


def read_image(data: bytes) -> str:
    """Pretend OCR: proves the image arrived intact (PNG size or JPEG marker)."""
    import struct

    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        w, h = struct.unpack(">II", data[16:24])
        kind = f"PNG {w}x{h}"
    elif data.startswith(b"\xff\xd8"):
        kind = "JPEG"
    else:
        return "[illegible]"
    return (
        f"```\nQUARTERLY REVIEW ({kind})\nImproved recall by eleven percent.\n"
        "Delegate more to junior engineers.\n```"
    )


def explain_changes(user_message: str) -> str:
    """Two grounded notes and one that quotes words from neither text (must be dropped)."""
    return (
        "Here is what changed:\n"
        "- Split the request into Goal, Context, Constraints and Output sections.\n"
        '- Added "Context:" placeholders so you can name the files instead of the model guessing.\n'
        '- Promised "a 300 percent speed-up" for the code.\n'
        "- Asked for a short explanation of each step."
    )


def extract_facts(user_message: str) -> str:
    """Return one grounded fact (first sentence, verbatim) and one ungrounded one."""
    m = re.search(r"<<<\n(.*)\n>>>", user_message, re.DOTALL)
    passage = (m.group(1) if m else "").strip()
    sentences = [s for s in re.split(r"(?<=[.!?])\s+", " ".join(passage.split())) if len(s) > 12]
    if not sentences:
        return "[]"
    first = sentences[0]
    kind = "development_area" if re.search(r"delegate|improve|grow", first, re.I) else "achievement"
    if (
        re.search(r"\bleads?\b|owns?|sets technical direction", first, re.I)
        and "level" in user_message.lower()
    ):
        kind = "level_expectation"
    return json.dumps(
        [
            {"kind": kind, "statement": first[:120], "quote": first, "confidence": 0.82},
            # deliberately ungrounded — the app must drop it
            {
                "kind": "achievement",
                "statement": "Won a company award",
                "quote": "won the 2026 company award",
                "confidence": 0.9,
            },
        ]
    )


SYNONYMS = {"coach": "mentor", "coached": "mentor", "coaching": "mentor", "mentored": "mentor",
            "mentoring": "mentor", "mentors": "mentor", "retrieval": "search",
            "searching": "search"}  # fmt: skip
STOPWORDS = {"the", "and", "her", "his", "their", "other", "through", "two", "for", "with",
             "was", "that", "this", "first", "our"}  # fmt: skip


def embed(text: str, dim: int = 512) -> list[float]:
    """Deterministic bag-of-words vector; a few synonyms share a bucket so 'meaning' works."""
    import hashlib

    vec = [0.0] * dim
    for word in re.findall(r"[a-z]{3,}", text.lower()):
        if word in STOPWORDS:
            continue
        word = SYNONYMS.get(word, word)
        vec[int(hashlib.sha256(word.encode()).hexdigest(), 16) % dim] += 1.0
    return vec


def ask_answer(user_message: str) -> str:
    """Answer with the first source's first sentence and cite it; also cite a missing source."""
    m = re.search(r"^\[1\] \(\w+\) (.+)\n(.+)$", user_message, re.MULTILINE)
    if not m:
        return "I couldn't find that in your records."
    first = re.split(r"(?<=[.!?])\s", m.group(2))[0][:200]
    return f"From your records: {first} [1]"


def capture_line(user_message: str) -> str:
    """Very small rule-based stand-in for the model."""
    m = re.search(r"<<<\n(.*)\n>>>", user_message, re.DOTALL)
    text = (m.group(1) if m else "").strip()
    tokens = []
    rules = (
        (r"\btomorrow\b", "@tomorrow"),
        (r"\bhalf an hour\b|\b30 minutes\b", "~30m"),
        (r"\ban hour\b", "~1h"),
        (r"\burgent\b|\basap\b", "!1"),
    )
    for pattern, token in rules:
        if re.search(pattern, text, re.IGNORECASE):
            tokens.append(token)
            text = re.sub(pattern, "", text, flags=re.IGNORECASE)
    text = re.sub(
        r"^(please\s+)?(remind me to|i need to|i have to|don't forget to)\s+",
        "",
        text,
        flags=re.IGNORECASE,
    )
    text = re.sub(r"\b(it )?takes\b|,", " ", text, flags=re.IGNORECASE)
    title = " ".join(text.split()).rstrip(".")
    return " ".join([title[:1].upper() + title[1:], *tokens])


def rewrite_note(user_message: str) -> str:
    """Drop filler words and capitalise lines — deterministic, adds nothing."""
    m = re.search(r"<<<\n(.*)\n>>>", user_message, re.DOTALL)
    text = m.group(1) if m else ""
    text = re.sub(r"\b(really|basically|just|very)\s+", "", text, flags=re.IGNORECASE)
    return "\n".join(line[:1].upper() + line[1:] for line in text.splitlines())


def minutes_summary(user_message: str) -> str:
    """The first decision or line in its own words, and one invented sentence (must be dropped)."""
    first = re.search(r"^\[1\] (?:decision: |open: )?(.+)$", user_message, re.MULTILINE)
    return f"- {first.group(1) if first else 'Nothing'}. [1]\n- Bob will pay 900. [1]"


def plan_answer(user_message: str) -> str:
    """Pick the first two task ids offered, plus one invented id (must be dropped)."""
    ids = re.findall(r"^([0-9a-f]{32}) \|", user_message, re.MULTILINE)
    top = [{"id": i, "why": "due soon and high priority"} for i in ids[:2]]
    top.append({"id": "not-a-real-task", "why": "invented"})
    return json.dumps({"top": top, "note": "Front-load the deep work before meetings."})


def _stickies(user_message: str) -> list[tuple[int, str]]:
    return [(int(n), t) for n, t in re.findall(r"^\[(\d+)\] (.+)$", user_message, re.MULTILINE)]


def board_themes(user_message: str) -> str:
    """Stickies with the same first word are a theme, plus a number that does not exist."""
    by_word: dict[str, list[int]] = {}
    for n, text in _stickies(user_message):
        by_word.setdefault(text.split()[0].strip(".,:").capitalize(), []).append(n)
    themes = [{"name": w, "notes": ns} for w, ns in by_word.items() if len(ns) > 1]
    themes.append({"name": "Invented", "notes": [999]})
    return f"```json\n{json.dumps({'themes': themes})}\n```"


def board_ideas(user_message: str) -> str:
    """One idea per sticky, plus a repeat of the first sticky (must be left out)."""
    notes = _stickies(user_message)
    ideas = [{"text": f"Try the opposite of: {t}", "from": [n]} for n, t in notes[:3]]
    return json.dumps({"ideas": [{"text": notes[0][1], "from": []}, *ideas]})


def board_summary(user_message: str) -> str:
    """Two points taken from the stickies, one with an invented number (kept, but flagged), and two
    without a real sticky behind them (must be left out)."""
    notes = _stickies(user_message)
    points = [{"text": t, "from": [n]} for n, t in notes[:2]]
    points.append({"text": "It costs 98765 euros", "from": [notes[0][0]]})
    points.append({"text": "Everybody agrees", "from": []})
    points.append({"text": "The mayor will come", "from": [999]})
    return json.dumps({"points": points})


def _block(user_message: str, head: str) -> str:
    m = re.search(rf"^{head}:\n<<<\n(.*?)\n?>>>$", user_message, re.DOTALL | re.MULTILINE)
    return m.group(1).strip("\n") if m else ""


def draw(user_message: str) -> str:
    """A diagram for a wish. Words in the wish steer the tests: "stumble" (unreadable until asked
    again), "nonsense" (never readable), "slowly" (answers late), "add X before Y"."""
    wish, current = _block(user_message, "Wish"), _block(user_message, "Present diagram")
    again = "Your last answer could not be read" in user_message
    if "nonsense" in wish or ("stumble" in wish and not again):
        return "I am sorry, I would rather talk about the weather."
    if "slowly" in wish:
        time.sleep(3)
    add = re.search(r"add (.+?) before (.+)", wish, re.IGNORECASE)
    if add and current:
        new, old = add.group(1).strip(), add.group(2).strip().rstrip(".")
        lines = [re.sub(rf"-> {re.escape(old)}\b", f"-> {new}", x) for x in current.splitlines()]
        return "\n".join([*lines, f"{new} -> {old}"])
    return f"```\nStart -> Check?\nCheck? -> {wish[:40]}: yes\nCheck? -> Stop: no\n```"


def draw_suggest(user_message: str) -> str:
    """Four proposals (one more than allowed); the second cannot be read."""
    current = _block(user_message, "Diagram")
    return (
        f"=== Add a review step\n{current}\nDone -> Review\n"
        "=== Broken\n-> ->\n"
        f"=== Run it to the right\nLR\n{current}\n"
        f"=== One too many\n{current}\nDone -> Party\n"
    )


def review_draft(user_message: str) -> str:
    """Cite the first items verbatim, plus one bullet that invents a number (kept, but flagged) and
    one that cites nothing (must be left out)."""
    items = re.findall(r"^\[([A-Z]\d+)\] (.+)$", user_message, re.MULTILINE)
    by_prefix: dict[str, list[tuple[str, str]]] = {}
    for item_id, text in items:
        by_prefix.setdefault(item_id[0], []).append((item_id, text))

    def bullet(prefix: str) -> list[str]:
        out = []
        for item_id, text in by_prefix.get(prefix, [])[:2]:
            # a stats line is summarised, not echoed, so the UI's "(from: ...)" basis is exercised
            done = re.match(r"(\d+) tasks? completed", text)
            out.append(
                f"Completed {done.group(1)} tasks [{item_id}]" if done else f"{text} [{item_id}]"
            )
        return out

    return json.dumps(
        {
            "highlights": bullet("S")
            + bullet("G")
            + ["Was promoted to principal engineer with 4800 percent impact [S1]"]
            + ["Became the most trusted engineer on the team"],
            "challenges": bullet("M")[:1] + bullet("B"),
            "learnings": bullet("L") or ["No new learnings recorded"],
            "next_focus": bullet("G")[:1],
        }
    )


def agent(user_message: str) -> str:
    """Ask and prepare: one lookup (open tasks, else a search), then an answer from its first line.
    "slowly" answers late."""
    question = re.search(r"^Question: (.*)$", user_message, re.MULTILINE)
    found = user_message.split("Found so far.", 1)[1]
    if question and "slowly" in question[1]:
        time.sleep(3)
    if "nothing yet" in found:
        asked = question[1] if question else "open"
        return "LOOK tasks open" if "open" in asked else f"LOOK search {asked}"
    first = re.search(r"^\[1\] \w+: (.+)$", found, re.MULTILINE)
    return f"ANSWER\n{first[1]} [1]" if first else "ANSWER\nNothing."


def agent_week(user_message: str) -> str:
    day = re.search(r"^\w{3} (\d{4}-\d\d-\d\d): ", user_message, re.MULTILINE)
    refs = re.findall(r"^(T\d+) ", user_message, re.MULTILINE)
    return "\n".join(f"DAY {r} {day[1]} | due soon" for r in refs[:3]) if day else ""


def agent_notes(user_message: str) -> str:
    refs = re.findall(r"^(P\d+) ", user_message, re.MULTILINE)
    return "\n".join([*(f"TASK {r}" for r in refs), "TASK Send the minutes | tomorrow | P2"])


def run_on_note(user_message: str) -> str:
    """A saved prompt on a note. Words in the instruction steer the tests: "long" (many lines),
    "hostile" (markup that must do nothing); "slowly" is streamed with pauses."""
    wish = re.search(r"^Instruction:\n<<<\n(.*?)\n>>>$", user_message, re.DOTALL | re.MULTILINE)
    text = _block(user_message, "Text")
    asked = wish[1].strip() if wish else ""
    lines = [x.strip("#-* ") for x in text.splitlines() if x.strip("#-* ")]
    if "hostile" in asked:
        return (
            'Done. <img src="http://tracker.example/a.png" onerror="window.hit=1">\n\n'
            "<script>window.hit=2</script>\n\n![p](http://tracker.example/b.png)\n\n"
            "[open](javascript:window.hit=3)\n\n- [ ] delete everything"
        )
    if "long" in asked:
        return "## Points\n\n" + "\n".join(f"- Point {n} of the long answer" for n in range(1, 41))
    first = lines[0] if lines else ""
    return f"## Summary\n\n- **First**: {first}\n- Asked: {asked.splitlines()[0] if asked else ''}"


def _numbered(user_message: str, head: str) -> list[tuple[int, str]]:
    block = re.search(rf"^{head}:\n<<<\n(.*?)\n>>>", user_message, re.DOTALL | re.MULTILINE)
    text = block[1] if block else ""
    return [(int(n), line) for n, line in re.findall(r"^\[(\d+)\] (.*)$", text, re.MULTILINE)]


def prepare_sheet(user_message: str) -> str:
    """Questions about the first lines, one of them with a figure that is not there; the lines
    marked untouched are "forgotten"."""
    lines = _numbered(user_message, "Lines")
    words = [(n, line.split(") ", 1)[-1]) for n, line in lines]
    asked = [{"text": f"How far is “{w}”?", "from": [n]} for n, w in words[:3]]
    if words:
        asked.append({"text": f"Is “{words[0][1]}” due in 40 days?", "from": [words[0][0]]})
    old = [n for n, line in lines if "untouched since" in line]
    forgotten = [{"text": f"Still open: {dict(words)[n]}", "from": [n]} for n in old[:2]]
    return json.dumps({"questions": asked, "forgotten": forgotten})


def prepare_shorter(user_message: str) -> str:
    out = []
    for n, line in _numbered(user_message, "Texts"):
        out.append({"text": " ".join(line.split()[:4]), "from": [n]})
    return json.dumps({"shorter": out})


def prepare_changed(user_message: str) -> str:
    asked = ["Who noticed it first?", "What can be done now that could not before?"]
    return json.dumps({"questions": [{"text": t} for t in asked]})


def prepare_missing(user_message: str) -> str:
    return json.dumps({"covered": []})


class Handler(BaseHTTPRequestHandler):
    def _embeddings(self, payload: dict[str, object]) -> None:
        inputs = payload.get("input") or []
        texts = [inputs] if isinstance(inputs, str) else list(inputs)  # type: ignore[arg-type]
        data = [
            {"object": "embedding", "index": i, "embedding": embed(str(t))}
            for i, t in enumerate(texts)
        ]
        self._json({"object": "list", "model": payload.get("model", "fake-embed"), "data": data})

    def do_GET(self) -> None:
        if self.path.rstrip("/").endswith("/v1/models"):
            self._json({"object": "list", "data": [{"id": "fake-llm", "object": "model"}]})
        else:
            self._json({"models": [{"name": "fake-llm"}]})

    def do_POST(self) -> None:
        payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))) or b"{}")
        if self.path.rstrip("/").endswith("/embeddings"):
            return self._embeddings(payload)
        msg = next((m for m in payload.get("messages", []) if m.get("role") == "user"), {})
        user = msg.get("content", "")
        if isinstance(user, list) or msg.get("images"):  # a vision request
            import base64

            if msg.get("images"):
                blobs = [base64.b64decode(i) for i in msg["images"]]
            else:
                urls = [p["image_url"]["url"] for p in user if p.get("type") == "image_url"]
                blobs = [base64.b64decode(u.split(",", 1)[1]) for u in urls]
            user = "\n".join(read_image(b) for b in blobs)
            answer = user
        elif user.startswith("Sum up this meeting:"):
            answer = minutes_summary(user)
        elif "Reply with exactly: OK" in user:
            answer = "OK"
        elif "review for" in user and "Each line is one item with its ID" in user:
            answer = review_draft(user)
        elif user.startswith("Today is ") and "Sources:" in user:
            answer = ask_answer(user)
        elif "You can look things up" in user:
            answer = agent(user)
        elif user.startswith("Plan my week."):
            answer = agent_week(user)
        elif user.startswith("Make tasks from these notes."):
            answer = agent_notes(user)
        elif user.startswith("Prepare my meeting."):
            answer = "NOTE Preparation\n- what is open\nTASK Collect the numbers | -"
        elif user.startswith("Convert my note into ONE capture line"):
            answer = capture_line(user)
        elif user.startswith("Explain the changes between"):
            answer = explain_changes(user)
        elif user.startswith("Carry out the instruction on my note."):
            answer = run_on_note(user)
        elif user.startswith("Rewrite my note text"):
            answer = rewrite_note(user)
        elif user.startswith("Sort these sticky notes into themes"):
            answer = board_themes(user)
        elif re.match(r"Suggest \d+ more ideas for this brainstorm", user):
            answer = board_ideas(user)
        elif user.startswith("Summarise these sticky notes"):
            answer = board_summary(user)
        elif user.startswith("Write a diagram in the text form"):
            answer = draw(user)
        elif user.startswith("Suggest up to three better versions"):
            answer = draw_suggest(user)
        elif user.startswith("Help me get ready for a conversation"):
            answer = prepare_sheet(user)
        elif user.startswith("Say each of these texts"):
            answer = prepare_shorter(user)
        elif user.startswith("I want to say what the following line"):
            answer = prepare_changed(user)
        elif user.startswith("Below are the lines I will bring"):
            answer = prepare_missing(user)
        elif user.startswith("Plan my day"):
            answer = plan_answer(user)
        elif 'Allowed "kind" values' in user:
            answer = extract_facts(user)
        else:
            answer = improve(user)
        prepare = user.startswith(("Help me get ready", "Say each of these", "I want to say what"))
        if prepare and "take your time" in user:
            time.sleep(4)
        model = payload.get("model") or "fake-llm"
        message = {"role": "assistant", "content": answer}
        if payload.get("stream") and self.path.rstrip("/").endswith("/chat/completions"):
            slow = user.startswith("Carry out") and "slowly" in user.split("Text:")[0]
            return self._stream(answer, str(model), 0.6 if slow else 0)
        if self.path.rstrip("/").endswith("/chat/completions"):
            self._json(
                {
                    "object": "chat.completion",
                    "model": model,
                    "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
                }
            )
        else:
            self._json({"model": model, "message": message})

    def _stream(self, answer: str, model: str, pause: float = 0) -> None:
        """Server-sent events in small word chunks, like llama.cpp / vLLM."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        pieces = re.findall(r"\S+\s*|\s+", answer)
        first = {"choices": [{"index": 0, "delta": {"role": "assistant"}}], "model": model}
        self.wfile.write(f"data: {json.dumps(first)}\n\n".encode())
        for piece in pieces:
            time.sleep(pause)
            event = {"choices": [{"index": 0, "delta": {"content": piece}}], "model": model}
            self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
            self.wfile.flush()
        self.wfile.write(b"data: [DONE]\n\n")
        self.close_connection = True

    def _json(self, data: dict[str, object]) -> None:
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 11999
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()

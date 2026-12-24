"""Stand-ins for the speech engine: a worker that speaks the frames and does as it is told, and a
``sherpa_onnx`` that lets the real worker run without a model."""

from __future__ import annotations

import os
import sys
from pathlib import Path

from ppos.infrastructure.speech import parakeet

STAND_IN = r"""
import json, os, struct, subprocess, sys, time

mode = open(sys.argv[1]).read()


def send(answer):
    body = json.dumps(answer).encode()
    sys.stdout.buffer.write(struct.pack(">I", len(body)) + body)
    sys.stdout.buffer.flush()


with open(sys.argv[1] + ".pids", "a") as out:
    out.write(f"{os.getpid()}\n")
if mode == "load-hang":
    time.sleep(120)
send({"ready": True})
while head := sys.stdin.buffer.read(4):
    words = json.loads(sys.stdin.buffer.read(struct.unpack(">I", head)[0]))["words"]
    size = struct.unpack(">I", sys.stdin.buffer.read(4))[0]
    sys.stdin.buffer.read(size)
    with open(sys.argv[1] + ".words", "a") as out:
        out.write(json.dumps([words, sys.argv[2:]]) + "\n")
    mode = open(sys.argv[1]).read()
    if mode == "die":
        os._exit(3)
    elif mode == "hang":
        child = subprocess.Popen(["sleep", "120"])
        with open(sys.argv[1] + ".pids", "a") as out:
            out.write(f"{child.pid}\n")
        time.sleep(120)
    elif mode == "rubbish":
        print("I am not a frame", flush=True)
    elif mode == "not-json":
        sys.stdout.buffer.write(struct.pack(">I", 3) + b"{{{")
        sys.stdout.buffer.flush()
    elif mode == "missed":
        send({"part": "Hallo"})
        send({"part": "", "missed": True})
        send({"done": True})
    elif mode == "flood":
        while True:
            send({"part": "words " * 1000})
    elif mode == "error":
        send({"error": "it could not turn the recording into words"})
    elif mode.startswith("half"):
        send({"part": "Hallo"})
        os._exit(3) if mode == "half-die" else time.sleep(120)
    else:
        send({"part": "Hallo (music)"})
        time.sleep(0.05)
        send({"part": "[BLANK_AUDIO]"})
        send({"part": f"{size} bytes."})
        send({"done": True})
"""

SHERPA = r"""
import os, time
from types import SimpleNamespace

SLOW = float(os.environ.get("HOME", "").partition("slow=")[2] or 0)


class OfflineRecognizer:
    @classmethod
    def from_transducer(cls, **given):
        print("a library that prints")
        os.write(1, b"and one that writes to the handle\n")
        return cls()

    def create_stream(self, hotwords=""):
        self.hotwords = hotwords
        stream = SimpleNamespace(result=SimpleNamespace(text=""))
        stream.accept_waveform = lambda rate, samples: setattr(stream, "n", len(samples))
        return stream

    def decode_stream(self, stream):
        time.sleep(SLOW)
        words = f" piece of {stream.n}" + " la" * (3 * stream.n // 16000)
        if self.hotwords:
            words += " preferring " + self.hotwords.replace(" ", "_")
        stream.result.text = "" if "mute=" in os.environ.get("HOME", "") else words


class VadModelConfig:
    def __init__(self):
        self.silero_vad = SimpleNamespace()


class VoiceActivityDetector:
    # speaks from second 0 to 15, then from 17 to 30
    def __init__(self, config, buffer_size_in_seconds):
        self.fed, self.found = 0, []
        self.speech = [(0, 15 * 16000), (17 * 16000, 30 * 16000)]

    def accept_waveform(self, samples):
        self.fed += len(samples)
        while self.speech and self.fed >= self.speech[0][1]:
            first, last = self.speech.pop(0)
            self.found.append(SimpleNamespace(start=first, samples=[0.0] * (last - first)))

    def flush(self):
        pass

    def empty(self):
        return not self.found

    @property
    def front(self):
        return self.found[0]

    def pop(self):
        self.found.pop(0)
"""


def model_files(home: Path) -> Path:
    """Empty files where the model of this home would be."""
    folder = home / ".local" / "share" / "ppos-speech" / parakeet.MODEL_NAME
    folder.mkdir(parents=True)
    for name in (*parakeet.MODEL_FILES, parakeet.VAD_FILE):
        (folder / name).write_bytes(b"stand-in")
    (folder / "tokens.txt").write_text("\u2581Li 0\ndarPunktwolke 1\n<unk> 2\n", encoding="utf-8")
    return folder


def stand_in(tmp_path: Path) -> list[str]:
    """The command of a worker that does what the file ``mode`` says."""
    (tmp_path / "stand_in.py").write_text(STAND_IN)
    (tmp_path / "mode").write_text("")
    return [sys.executable, str(tmp_path / "stand_in.py"), str(tmp_path / "mode")]


def real_worker(tmp_path: Path, folder: Path) -> list[str]:
    """The real ``worker.py`` with a ``sherpa_onnx`` that needs no model."""
    fake = tmp_path / "fake"
    fake.mkdir()
    (fake / "sherpa_onnx.py").write_text(SHERPA)
    code = (
        f"import sys; sys.path.insert(0, {str(fake)!r}); "
        "from ppos.infrastructure.speech.worker import main; sys.exit(main(sys.argv[1:]))"
    )
    return [sys.executable, "-c", code, str(folder), "1"]


def alive(pid: int) -> bool:
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except FileNotFoundError:
        if Path("/proc").exists():
            return False
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True
    return state != "Z"

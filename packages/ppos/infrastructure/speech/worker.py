"""The child process that holds the speech model: ``python -m ppos.infrastructure.speech.worker
<model folder> <threads>``.

A recording (WAV) comes in on standard input, the words go out on standard output, both as frames
of four bytes of length and that many bytes. It opens no connection and writes no file. It ends when
its input ends, so also when the app is killed. sherpa-onnx is imported only here.
"""

from __future__ import annotations

import array
import io
import json
import os
import queue
import struct
import sys
import threading
import wave
from collections.abc import Callable, Iterable, Iterator
from pathlib import Path
from typing import Any

from ppos.infrastructure.process_guard import protect_memory

RATE = 16_000
# A recording is cut at its pauses: the model hears one language at a time and drops what was said
# in another one (tried: a German and an English sentence in one piece). Words also show sooner.
PIECE = 20 * RATE  # at most
LEAST = 2 * RATE  # shorter ones give it too little to go by
_WINDOW = 512  # samples the pause finder takes at a time
# Lost words are worse than slow ones. A piece with fewer words than its speech suggests is heard
# again in small overlapping cuts; when almost nothing comes of that either, it is said.
AGAIN_BELOW = 2.0  # words for each second somebody speaks (usual speech: 2 to 3.5)
MISSED_BELOW = 0.5
SMALL = 5 * RATE
OVERLAP = RATE // 5


def thin(words: int, seconds: float, below: float) -> bool:
    """Fewer words than this much clear speech would give?"""
    if not words:
        return seconds >= 0.6
    return seconds >= 2 and words < below * seconds


def small_cuts(
    spoken: list[tuple[int, int]], first: int, last: int, quietest: Callable[[int, int], int]
) -> list[tuple[int, int]]:
    """Each stretch of speech within ``first``..``last`` by itself, with a little around it, long
    ones parted at their quietest places (where a sentence is likely to end), overlapping a bit."""
    out = []
    for start, end in spoken:
        start, end = max(first, start - RATE // 5), min(last, end + RATE // 5)
        while end - start > SMALL:
            cut = quietest(start + SMALL * 2 // 5, start + SMALL)
            out.append((start, cut + OVERLAP // 2))
            start = cut - OVERLAP // 2
        out.append((start, end))
    return out


def hotwords(words: Iterable[str], letters: set[str]) -> str:
    """ "My words" as sherpa-onnx takes them. The model hears a capital letter as another letter, so
    each is also given with one. A word with a letter the model does not know would silently switch
    all of them off: it is left out."""
    out: dict[str, None] = {}
    for word in words:
        word = " ".join(word.replace("/", " ").split())
        for form in (word, word[:1].upper() + word[1:]):
            if form and set(form) <= letters:
                out[form] = None
    return "/".join(out)


def letters_of(folder: Path) -> set[str]:
    with (folder / "tokens.txt").open(encoding="utf-8") as lines:
        tokens = (line.rsplit(" ", 1)[0] for line in lines)
        return {c for token in tokens if not token.startswith("<") for c in token} | {" "}


def joined(texts: Iterable[str]) -> str:
    """The texts of overlapping windows, without the words two of them both heard."""
    words: list[str] = []

    def bare(word: str) -> str:
        return word.strip(".,;:!?").lower()

    for text in texts:
        new = text.split()
        for n in range(min(6, len(words), len(new)), 0, -1):
            if [bare(w) for w in words[-n:]] == [bare(w) for w in new[:n]]:
                new = new[n:]
                break
        words += new
    return " ".join(words)


def cuts(
    total: int,
    speech: Iterable[tuple[int, int]],
    quietest: Callable[[int, int], int],
    piece: int = PIECE,
    least: int = LEAST,
) -> Iterator[tuple[int, int]]:
    """Cut ``total`` samples into pieces without leaving anything out: in the middle of each pause
    once a piece is ``least`` long (``speech``: where somebody speaks, in order), and never longer
    than ``piece``: without a pause, at the quietest place near the end. A piece is given as soon
    as it is known."""
    start = 0
    pause: int | None = None  # one that came too soon to be cut at
    spoken_to: int | None = None
    for first, last in speech:
        if spoken_to is not None:
            middle = (spoken_to + first) // 2
            if least <= middle - start <= piece:
                yield start, middle
                start, pause = middle, None
            elif middle > start:
                pause = middle
        spoken_to = last
        while last - start > piece:
            cut = pause if pause and start < pause <= start + piece else None
            cut = cut or quietest(start + piece * 3 // 4, start + piece)
            yield start, cut
            start, pause = cut, None
    while total - start > piece:
        cut = pause if pause and start < pause <= start + piece else None
        cut = cut or quietest(start + piece * 3 // 4, start + piece)
        yield start, cut
        start, pause = cut, None
    yield start, total


def _floats(samples: array.array[int]) -> array.array[float]:
    return array.array("f", (x / 32768 for x in samples))


def _quietest(samples: array.array[int], lo: int, hi: int) -> int:
    span, step = RATE // 5, RATE // 20
    best = min(range(lo, hi - span, step), key=lambda i: sum(map(abs, samples[i : i + span])))
    return best + span // 2


class Recogniser:
    def __init__(self, folder: Path, threads: int, with_words: bool = False) -> None:
        """``with_words``: a slower search that can prefer "My words"."""
        import sherpa_onnx

        self._sherpa = sherpa_onnx
        self.least = LEAST
        self._vad = str(folder / "silero_vad.onnx")
        preferring: dict[str, Any] = {}
        self._letters: set[str] = set()
        self.words = ""
        if with_words:
            self._letters = letters_of(folder)
            preferring = {
                "decoding_method": "modified_beam_search",
                "hotwords_score": 3.0,
                "modeling_unit": "bpe",
                "bpe_vocab": str(folder / "bpe.vocab"),
            }
        self._model = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(folder / "encoder.int8.onnx"),
            decoder=str(folder / "decoder.int8.onnx"),
            joiner=str(folder / "joiner.int8.onnx"),
            tokens=str(folder / "tokens.txt"),
            num_threads=threads,
            model_type="nemo_transducer",
            **preferring,
        )

    def prefer(self, words: Iterable[str]) -> None:
        self.words = hotwords(words, self._letters) if self._letters else ""

    def _speech(self, samples: array.array[int]) -> Iterator[tuple[int, int]]:
        config = self._sherpa.VadModelConfig()
        config.silero_vad.model = self._vad
        config.silero_vad.min_silence_duration = 0.2  # also the short one between sentences
        config.silero_vad.max_speech_duration = 18
        config.sample_rate = RATE
        vad = self._sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=60)

        def found() -> Iterator[tuple[int, int]]:
            while not vad.empty():
                first = vad.front.start
                last = first + len(vad.front.samples)
                vad.pop()
                yield first, last

        for i in range(0, len(samples), _WINDOW):
            vad.accept_waveform(_floats(samples[i : i + _WINDOW]))
            yield from found()
        vad.flush()
        yield from found()

    def _decode(self, samples: array.array[int]) -> str:
        stream = (
            self._model.create_stream(hotwords=self.words)
            if self.words
            else self._model.create_stream()
        )
        stream.accept_waveform(RATE, _floats(samples))
        self._model.decode_stream(stream)
        return str(stream.result.text).strip()

    def _piece(
        self, samples: array.array[int], first: int, last: int, spoken: list[tuple[int, int]]
    ) -> tuple[str, bool]:
        """(the words, whether something said was not understood)."""
        inside = [(max(a, first), min(b, last)) for a, b in spoken if b > first and a < last]
        seconds = sum(b - a for a, b in inside) / RATE
        text = self._decode(samples[first:last])
        if thin(len(text.split()), seconds, AGAIN_BELOW):
            small = small_cuts(inside, first, last, lambda lo, hi: _quietest(samples, lo, hi))
            if small != [(first, last)]:
                again = joined(self._decode(samples[a:b]) for a, b in small)
                if len(again.split()) > 1.2 * len(text.split()):
                    text = again
        return text, thin(len(text.split()), seconds, MISSED_BELOW)

    def pieces(self, wav: bytes) -> Iterator[tuple[str, bool]]:
        with wave.open(io.BytesIO(wav)) as w:
            samples = array.array("h", w.readframes(w.getnframes()))
        if sys.byteorder == "big":
            samples.byteswap()
        spoken: list[tuple[int, int]] = []  # filled as the pause finder goes along

        def speech() -> Iterator[tuple[int, int]]:
            for found in self._speech(samples):
                spoken.append(found)
                yield found

        for first, last in cuts(
            len(samples),
            speech(),
            lambda lo, hi: _quietest(samples, lo, hi),
            least=self.least,
        ):
            yield self._piece(samples, first, last, spoken)


def main(argv: list[str]) -> int:
    protect_memory()  # what was said is in here: a crash writes no core dump
    out = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)  # whatever a library prints must not get between the frames
    jobs: queue.Queue[bytes] = queue.Queue()  # a recording: its words (JSON), then its sound

    def send(answer: dict[str, Any]) -> None:
        body = json.dumps(answer).encode()
        try:
            out.write(struct.pack(">I", len(body)) + body)
            out.flush()
        except OSError:
            os._exit(0)

    def listen() -> None:
        """Also while it works: the end of the input ends the process at once."""
        source = sys.stdin.buffer
        while len(head := source.read(4)) == 4:
            size = struct.unpack(">I", head)[0]
            wav = source.read(size)
            if len(wav) < size:
                break
            jobs.put(wav)
        os._exit(0)

    threading.Thread(target=listen, daemon=True).start()
    try:
        recogniser = Recogniser(Path(argv[0]), int(argv[1]), "words" in argv[2:])
    except Exception:
        send({"error": "the model could not be loaded"})
        return 1
    send({"ready": True})
    while True:
        header, wav = jobs.get(), jobs.get()
        try:
            recogniser.prefer(json.loads(header)["words"])
            for text, missed in recogniser.pieces(wav):
                send({"part": text, "missed": missed})
            send({"done": True})
        except Exception:
            send({"error": "it could not turn the recording into words"})


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

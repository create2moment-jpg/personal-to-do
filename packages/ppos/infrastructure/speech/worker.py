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

RATE = 16_000
# A recording is cut at its pauses: the model hears one language at a time and drops what was said
# in another one (tried: a German and an English sentence in one piece). Words also show sooner.
PIECE = 20 * RATE  # at most
LEAST = 2 * RATE  # shorter ones give it too little to go by
_WINDOW = 512  # samples the pause finder takes at a time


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
    def __init__(self, folder: Path, threads: int) -> None:
        import sherpa_onnx

        self._sherpa = sherpa_onnx
        self._vad = str(folder / "silero_vad.onnx")
        self._model = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(folder / "encoder.int8.onnx"),
            decoder=str(folder / "decoder.int8.onnx"),
            joiner=str(folder / "joiner.int8.onnx"),
            tokens=str(folder / "tokens.txt"),
            num_threads=threads,
            model_type="nemo_transducer",
        )

    def _speech(self, samples: array.array[int]) -> Iterator[tuple[int, int]]:
        config = self._sherpa.VadModelConfig()
        config.silero_vad.model = self._vad
        config.silero_vad.min_silence_duration = 0.4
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

    def pieces(self, wav: bytes) -> Iterator[str]:
        with wave.open(io.BytesIO(wav)) as w:
            samples = array.array("h", w.readframes(w.getnframes()))
        if sys.byteorder == "big":
            samples.byteswap()
        parts = cuts(len(samples), self._speech(samples), lambda lo, hi: _quietest(samples, lo, hi))
        for first, last in parts:
            stream = self._model.create_stream()
            stream.accept_waveform(RATE, _floats(samples[first:last]))
            self._model.decode_stream(stream)
            yield stream.result.text.strip()


def main(argv: list[str]) -> int:
    out = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)  # whatever a library prints must not get between the frames
    jobs: queue.Queue[bytes] = queue.Queue()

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
        recogniser = Recogniser(Path(argv[0]), int(argv[1]))
    except Exception:
        send({"error": "the model could not be loaded"})
        return 1
    send({"ready": True})
    while True:
        wav = jobs.get()
        try:
            for text in recogniser.pieces(wav):
                send({"part": text})
            send({"done": True})
        except Exception:
            send({"error": "it could not turn the recording into words"})


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

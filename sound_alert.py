from __future__ import annotations

import math
import struct
import wave
from pathlib import Path
from typing import Sequence, Tuple

try:
    import winsound
except ImportError:  # pragma: no cover
    winsound = None

from storage import DATA_DIR


ALARM_WAV = DATA_DIR / "alarm_chime.wav"
DONE_WAV = DATA_DIR / "done_chime.wav"
PING_WAV = DATA_DIR / "soft_ping.wav"


def _synthesize_chime(
    path: Path,
    notes: Sequence[Tuple[float, float, float]],
    sample_rate: int = 44100,
    volume: float = 0.32,
) -> None:
    """
    notes: sequence of (start_sec, duration_sec, freq_hz)
    Generates a clean, warm bell-like sine+harmonic wav file.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    total_sec = max((s + d for s, d, _ in notes), default=1.0) + 0.15
    total_samples = int(total_sec * sample_rate)
    buffer = [0.0] * total_samples

    for start_sec, dur_sec, freq in notes:
        start_i = int(start_sec * sample_rate)
        count = int(dur_sec * sample_rate)
        attack = max(1, int(0.012 * sample_rate))
        for i in range(count):
            idx = start_i + i
            if idx >= total_samples:
                break
            t = i / sample_rate
            env = (i / attack) if i < attack else math.exp(-4.2 * (t / dur_sec))
            sample = (
                0.72 * math.sin(2.0 * math.pi * freq * t)
                + 0.20 * math.sin(2.0 * math.pi * freq * 2.0 * t)
                + 0.08 * math.sin(2.0 * math.pi * freq * 3.0 * t)
            )
            buffer[idx] += sample * env * volume

    peak = max((abs(v) for v in buffer), default=1.0)
    scale = min(1.0, 0.92 / peak) if peak > 0 else 1.0

    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for v in buffer:
            val = int(max(-1.0, min(1.0, v * scale)) * 32767)
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))


def ensure_sound_files() -> None:
    if not ALARM_WAV.exists():
        # Crisp, noticeable modern double chime (E5-G#5-B5 pulse, repeated softly)
        _synthesize_chime(
            ALARM_WAV,
            [
                (0.00, 0.45, 659.25),   # E5
                (0.12, 0.50, 830.61),   # G#5
                (0.24, 0.65, 987.77),   # B5
                (0.70, 0.45, 659.25),   # E5
                (0.82, 0.50, 830.61),   # G#5
                (0.94, 0.85, 1318.51),  # E6
            ],
            volume=0.36,
        )
    if not DONE_WAV.exists():
        # Warm completion triad (C5-E5-G5-C6)
        _synthesize_chime(
            DONE_WAV,
            [
                (0.00, 0.35, 523.25),   # C5
                (0.11, 0.40, 659.25),   # E5
                (0.22, 0.45, 783.99),   # G5
                (0.34, 0.85, 1046.50),  # C6
            ],
            volume=0.34,
        )
    if not PING_WAV.exists():
        # Gentle two-note mid-focus awareness ping (A5-E6)
        _synthesize_chime(
            PING_WAV,
            [
                (0.00, 0.32, 880.00),   # A5
                (0.14, 0.55, 1174.66),  # D6
            ],
            volume=0.28,
        )


class SoundPlayer:
    def __init__(self) -> None:
        ensure_sound_files()

    def play_alarm(self) -> None:
        if winsound is None:
            return
        try:
            winsound.PlaySound(
                str(ALARM_WAV),
                winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT,
            )
        except RuntimeError:
            pass

    def play_done(self) -> None:
        if winsound is None:
            return
        try:
            winsound.PlaySound(
                str(DONE_WAV),
                winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT,
            )
        except RuntimeError:
            pass

    def play_ping(self) -> None:
        if winsound is None:
            return
        try:
            winsound.PlaySound(
                str(PING_WAV),
                winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT,
            )
        except RuntimeError:
            pass

    def stop(self) -> None:
        if winsound is None:
            return
        try:
            winsound.PlaySound(None, winsound.SND_PURGE)
        except RuntimeError:
            pass

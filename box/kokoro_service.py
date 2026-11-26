"""Kokoro-82M (ONNX, CPU) speech service for manim-voiceover.

manim-voiceover ships no Kokoro service, so this adapts kokoro-onnx to the
SpeechService interface. No Whisper: sync animations with tracker.duration.

    self.set_speech_service(KokoroService())
    with self.voiceover(text="...") as tracker:
        self.play(Create(obj), run_time=tracker.duration)
"""
import os
from pathlib import Path

import soundfile as sf
from manim_voiceover.helper import remove_bookmarks, wav2mp3
from manim_voiceover.services.base import SpeechService, initialize_speech_service

MODEL_DIR = Path(os.environ.get("KOKORO_MODEL_DIR", "/workspace/home/models"))
_kokoro = None


def cpu_limit() -> int:
    """CPUs this container may use. os.cpu_count() reports the host's cores (64),
    and letting onnxruntime spawn that many threads makes synthesis ~6x slower."""
    try:
        quota, period = Path("/sys/fs/cgroup/cpu.max").read_text().split()
        if quota != "max":
            return max(1, int(quota) // int(period))
    except (OSError, ValueError):
        pass
    return min(8, os.cpu_count() or 1)


def get_kokoro():
    """Load the model once per process (about 1s); reused across voiceovers."""
    global _kokoro
    if _kokoro is None:
        import onnxruntime as rt
        from kokoro_onnx import Kokoro

        opts = rt.SessionOptions()
        opts.intra_op_num_threads = cpu_limit()
        opts.inter_op_num_threads = 1
        session = rt.InferenceSession(str(MODEL_DIR / "kokoro-v1.0.onnx"), opts, providers=["CPUExecutionProvider"])
        _kokoro = Kokoro.from_session(session, str(MODEL_DIR / "voices-v1.0.bin"))
    return _kokoro


class KokoroService(SpeechService):
    def __init__(self, voice: str = "af_heart", speed: float = 1.0, lang: str = "en-us", **kwargs):
        initialize_speech_service(self, kwargs)
        self.voice, self.speed, self.lang = voice, speed, lang

    def generate_from_text(self, text, cache_dir=None, path=None, **kwargs):
        cache_dir = cache_dir or self.cache_dir
        input_text = remove_bookmarks(text)
        input_data = {
            "input_text": input_text,
            "service": "kokoro-onnx",
            "voice": self.voice,
            "speed": self.speed,
            "lang": self.lang,
        }
        cached = self.get_cached_result(input_data, cache_dir)
        if cached is not None:
            return cached

        audio_path = str(path) if path else self.get_audio_basename(input_data) + ".mp3"
        mp3 = Path(cache_dir) / audio_path
        samples, sample_rate = get_kokoro().create(input_text, voice=self.voice, speed=self.speed, lang=self.lang)
        wav = mp3.with_suffix(".wav")
        sf.write(wav, samples, sample_rate)
        wav2mp3(wav, mp3)  # removes the wav

        return {"input_text": text, "input_data": input_data, "original_audio": audio_path}

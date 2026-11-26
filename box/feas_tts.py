import json
import time

import soundfile as sf

from kokoro_service import get_kokoro

TEXT = (
    "Attention lets every word in a sentence look at every other word at once. "
    "Instead of reading left to right, the model weighs which words matter most for each position, "
    "and blends them into a new representation. That single idea replaced recurrence, "
    "and it is the reason modern language models train so fast."
)
t0 = time.time()
k = get_kokoro()
load = time.time() - t0
t1 = time.time()
samples, sr = k.create(TEXT, voice="af_heart", speed=1.0, lang="en-us")
synth = time.time() - t1
sf.write("kokoro_15s.wav", samples, sr)
audio = len(samples) / sr
print(json.dumps({"modelLoadSeconds": round(load, 2), "synthSeconds": round(synth, 2), "audioSeconds": round(audio, 2), "realtimeFactor": round(synth / audio, 3), "sampleRate": sr, "words": len(TEXT.split())}))

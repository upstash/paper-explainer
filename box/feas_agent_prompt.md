# Task: one narrated Manim scene

Work in /workspace/home/feas/agent (create it). Everything you need is installed; there is no need to pip/apt install anything.

Write `scene.py` containing `class Scene1(VoiceoverScene)` (manim Community v0.22, Cairo renderer, `from manim_voiceover import VoiceoverScene`).

- Speech: `from kokoro_service import KokoroService` then `self.set_speech_service(KokoroService())`. The module is in /workspace/home/lib, so run manim with `PYTHONPATH=/workspace/home/lib`.
- Sync every animation block to its narration: `with self.voiceover(text="...") as tracker: self.play(..., run_time=tracker.duration)`. No bookmarks.
- Scene content (about 15 seconds, 3 voiceover blocks, ~40 words total): explain scaled dot-product attention to a smart non-specialist. Show four word tokens, arrows from one word to the others with different weights, then the formula `\mathrm{softmax}(QK^\top/\sqrt{d_k})\,V` via MathTex.
- Dark background, nothing overlapping, nothing outside the frame, text readable.

Steps:
1. Write scene.py.
2. Draft render: `PYTHONPATH=/workspace/home/lib manim -ql --disable_caching -o draft scene.py Scene1`. Fix errors and retry (max 3 fix loops).
3. Extract 4 evenly spaced frames from the draft into `frames/f1.png`..`f4.png` with ffmpeg, and LOOK at each one (read the image files). If you see overlap, clipping, or empty frames, fix and re-render once.
4. Final render: same command with `-qh --fps 30 -o final`, then copy the resulting mp4 to `/workspace/home/feas/agent/final.mp4`.
5. Reply with one line: DONE and the number of fix loops used.

# Manim guide for explainer scenes

Pinned: **Manim Community v0.22.1** (Cairo renderer, CPU), manim-voiceover 0.4.0, Python 3.13.
Do not use ManimGL, `manimlib`, `--renderer opengl`, 3D scenes, `ThreeDScene`, images, SVG files, or the network.
Everything is installed. Never run pip or apt.

## Contract

- Write `/workspace/home/job/scene.py` with exactly one scene class: `class SceneMain(ExplainerScene)`.
- Start the file with `from style import *` (this re-exports all of `manim` plus the house style).
- Render and check with the `pe` tool only (never call `manim` yourself):
  - `pe draft` renders a fast 480p draft and prints errors plus layout warnings.
  - `pe frames` writes 4 evenly spaced frames to `/workspace/home/job/frames/f1.jpg … f4.jpg`. Read them.
  - `pe final` renders 1080p30 into `/workspace/home/job/out/`. Run it once, last.

## Skeleton

```python
from style import *


class SceneMain(ExplainerScene):
    def construct(self):
        heading = Heading("Words look at each other")
        tokens = VGroup(*[Chip(w, color=BLUE) for w in ["the", "cat", "sat"]]).arrange(RIGHT, buff=0.6).move_to(CENTER)

        with self.voiceover(text="First sentence of the narration.") as tracker:
            self.play(FadeIn(heading), LaggedStart(*[FadeIn(t, shift=UP * 0.3) for t in tokens], lag_ratio=0.3),
                      run_time=tracker.duration)

        eq = M(r"\mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V").next_to(tokens, DOWN, buff=0.8)
        with self.voiceover(text="Second sentence of the narration.") as tracker:
            self.play(Write(eq), run_time=tracker.duration)

        self.wait(0.3)
```

## Narration rules

- Speak the scene's `narration` text **verbatim**, split into 2–4 `self.voiceover(text=...)` blocks at sentence boundaries. Captions are generated from these strings.
- Every block animates something for its whole length: `run_time=tracker.duration`. If a block has two `play` calls, split it: `d = tracker.duration; self.play(..., run_time=d * 0.4); self.play(..., run_time=d * 0.6)`.
- No bookmarks (`<bookmark .../>`), no `wait_until_bookmark`. There is no Whisper.
- Spell things the way they should be spoken: "d sub k", "one over root n", not LaTeX or symbols.
- The speech service is already set by `ExplainerScene`. Do not call `set_speech_service`.

## House style (from `style.py`)

| Thing | Use |
|---|---|
| Colours | `BG, FG, MUTED, BLUE, TEAL, GREEN, YELLOW, ORANGE, RED, PURPLE`, list `PALETTE` |
| Text | `T("text", size=32, color=FG)` (Inter, auto-shrinks to the safe width) |
| Heading | `Heading("text")` already positioned at the top; one per scene at most |
| Maths | `M(r"\frac{a}{b}", size=48)` (MathTex, auto-shrinks) |
| Label box | `Chip("text", color=BLUE)` returns `VGroup(box, label)` |
| Fit | `fit(mobj, max_w, max_h)` scales down to fit |
| Clamp | `in_safe(mobj)` shifts into the safe area |
| Safe area | x from `SAFE_LEFT=-6.5` to `SAFE_RIGHT=6.5`, y from `SAFE_BOTTOM=-2.7` to `SAFE_TOP=3.6` |
| Centre | `CENTER` is the middle of the safe area (slightly above ORIGIN). Use it instead of `ORIGIN`. |

Captions are burned into the strip below `y = -2.7` afterwards. **Nothing of yours may go below `SAFE_BOTTOM`.**

Look: dark background, thin strokes (`stroke_width=3–4`), 2–3 accent colours per scene, generous spacing. Motion carries the explanation: build things up, transform one thing into the next, highlight what the narrator is talking about. Avoid slides of static text; at most one short heading and a few labels.

## API cheatsheet (v0.22.1)

- Mobjects: `Circle, Square, Rectangle, RoundedRectangle, Dot, Line, DashedLine, Arrow, DoubleArrow, CurvedArrow, Arc, Polygon, Brace, SurroundingRectangle, NumberLine, Axes, BarChart, Matrix, Table, VGroup`.
- Animations: `Create, Uncreate, Write, FadeIn, FadeOut, GrowArrow, GrowFromCenter, Transform, ReplacementTransform, TransformMatchingTex, Indicate, Circumscribe, Flash, Wiggle, MoveAlongPath, LaggedStart, AnimationGroup, Succession`, and `mobj.animate.shift(...)/scale(...)/set_color(...)/move_to(...)`.
- Layout: `.next_to(other, DOWN, buff=0.4)`, `.to_edge(LEFT, buff=0.8)`, `.move_to(point)`, `.shift(UP)`, `.align_to(other, LEFT)`, `VGroup(...).arrange(RIGHT, buff=0.5)`, `.arrange_in_grid(rows, cols, buff=0.3)`.
- Axes: `ax = Axes(x_range=[0, 5, 1], y_range=[0, 3, 1], x_length=7, y_length=4, axis_config={"color": MUTED})`, `ax.plot(lambda x: ..., color=BLUE)`, `ax.c2p(x, y)`, `ax.get_axis_labels(M("x", 32), M("y", 32))`.
- Value-driven motion: `t = ValueTracker(0)`, `always_redraw(lambda: Dot(ax.c2p(t.get_value(), f(t.get_value()))))`, `self.play(t.animate.set_value(3))`.
- Braces: `Brace(mobj, DOWN)`, label with `T("...").next_to(brace, DOWN)`.
- Colouring part of an equation: `MathTex(r"a", r"+", r"b")` then `eq[0].set_color(BLUE)`; or `eq.set_color_by_tex("a", BLUE)`.

## Common mistakes (each of these has broken a render before)

1. **Overlapping text.** A new label lands on an old one. Before adding, `FadeOut` or move what is there. Position relative to other objects (`next_to`) instead of absolute coordinates. `pe draft` reports `OVERLAP`.
2. **Off-frame objects.** Long `Text`, wide equations and `arrange(RIGHT)` rows overflow. Wrap with `fit(...)` or use `T`/`M`. `pe draft` reports `OFF-FRAME` and `CAPTION ZONE`.
3. **`Transform` leaves the source in the scene.** After `Transform(a, b)` keep using `a`. Prefer `ReplacementTransform(a, b)` and then use `b`.
4. **LaTeX escaping.** Always raw strings: `r"\frac{1}{2}"`. In `MathTex` do not write `$`. Plain words inside maths: `\text{loss}`. Percent, ampersand, underscore, hash in `Tex`/`MathTex` need a backslash. `Text` is not LaTeX: no backslashes there.
5. **LaTeX packages.** Only `amsmath`, `amssymb` are loaded. No `\mathbbm`, `\bm` (use `\mathbf`), `\boldsymbol` is fine, no `\DeclareMathOperator` (use `\operatorname{...}`), no custom macros from the paper: expand them by hand.
6. **`run_time` must be positive.** `tracker.duration * 0` or a zero-length `wait` raises. An empty `self.play()` raises.
7. **Animating an object that is not in the scene** with `.animate` or `FadeOut` gives warnings or nothing. Add or create it first.
8. **`Text` font sizes.** Below 22 is unreadable at 480p drafts and on phones. Body 28–36, heading 44, small labels 24.
9. **Deprecated or removed calls**: `ShowCreation` (use `Create`), `ShowPassingFlash` kwargs, `TextMobject`/`TexMobject` (use `Text`/`MathTex`), `get_graph` (use `ax.plot`), `ApplyMethod` (use `.animate`), `FadeInFrom`/`FadeOutAndShift` (use `FadeIn(m, shift=UP)`), `CONFIG` dicts.
10. **Colours.** Use the house constants or hex strings. `ManimColor` names like `BLUE_C` exist but clash with the palette.
11. **`VGroup` only takes VMobjects.** Use `Group` for mixed content.
12. **Arrows between objects**: `Arrow(a.get_right(), b.get_left(), buff=0.1, stroke_width=4, color=MUTED)`. Tiny arrows get giant tips: set `max_tip_length_to_length_ratio=0.15`.
13. **Do not leave the last frame empty.** End on the scene's key picture and `self.wait(0.3)`.
14. **Scene length.** Narration sets the length. Do not add long waits.

## Checking frames

After `pe frames`, read all four images and look for: overlapping or clipped text, anything touching the frame edge or sitting in the bottom caption strip, empty or near-empty frames, unreadably small labels, leftovers from an earlier step. Fix, `pe draft` again, re-check. At most 3 fix loops, then run `pe final` with the best version you have.

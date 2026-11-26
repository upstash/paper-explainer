"""House style for explainer scenes. Import everything: `from style import *`.

Gives you colours, fonts, safe margins, text helpers and `ExplainerScene`,
a VoiceoverScene that already has the background, the Kokoro voice and a
layout linter (off-frame and overlapping text are reported by `pe draft`).
"""
import json
import os

from manim import *
from manim_voiceover import VoiceoverScene

from kokoro_service import KokoroService

# ---- colours -------------------------------------------------------------
BG = "#0d1117"
FG = "#e6edf3"
MUTED = "#8b949e"
BLUE = "#58c4dd"
TEAL = "#5cd0b3"
GREEN = "#83c167"
YELLOW = "#ffd866"
ORANGE = "#ff9f5a"
RED = "#fc6255"
PURPLE = "#b189f5"
PALETTE = [BLUE, YELLOW, GREEN, PURPLE, ORANGE, TEAL, RED]

# ---- fonts ---------------------------------------------------------------
FONT = "Inter"
MONO = "JetBrains Mono"

# ---- safe area -----------------------------------------------------------
# The frame is 14.22 x 8 units. Captions are burned into the bottom strip
# later, so nothing may sit below SAFE_BOTTOM.
SAFE_LEFT, SAFE_RIGHT = -6.5, 6.5
SAFE_TOP, SAFE_BOTTOM = 3.6, -2.7
SAFE_W = SAFE_RIGHT - SAFE_LEFT
SAFE_H = SAFE_TOP - SAFE_BOTTOM
CENTER = np.array([0, (SAFE_TOP + SAFE_BOTTOM) / 2, 0])  # visual centre of the safe area

config.background_color = BG
Text.set_default(font=FONT, color=FG)
MathTex.set_default(color=FG)
Tex.set_default(color=FG)


# ---- helpers -------------------------------------------------------------
def fit(mobj, max_w=SAFE_W, max_h=SAFE_H):
    """Scale `mobj` down (never up) so it fits in max_w x max_h. Returns mobj."""
    if mobj.width > max_w:
        mobj.scale(max_w / mobj.width)
    if mobj.height > max_h:
        mobj.scale(max_h / mobj.height)
    return mobj


def T(text, size=32, color=FG, weight=NORMAL, max_w=SAFE_W, **kw):
    """Body text in the house font, auto-shrunk to max_w."""
    return fit(Text(text, font_size=size, color=color, weight=weight, **kw), max_w=max_w)


def Heading(text, color=FG, size=44):
    """Scene heading, placed at the top of the safe area."""
    m = T(text, size=size, color=color, weight=BOLD, max_w=SAFE_W - 1)
    return m.move_to([0, SAFE_TOP - m.height / 2 - 0.15, 0])


def M(tex, size=48, color=FG, max_w=SAFE_W - 1):
    """MathTex, auto-shrunk to max_w. Use raw strings: M(r"\\frac{a}{b}")."""
    return fit(MathTex(tex, font_size=size, color=color), max_w=max_w)


def Chip(text, color=BLUE, size=28, pad=0.25):
    """Rounded label box with text inside. Returns VGroup(box, label)."""
    label = Text(text, font_size=size, color=FG)
    box = RoundedRectangle(
        corner_radius=0.15, width=label.width + 2 * pad, height=label.height + 2 * pad,
        stroke_color=color, stroke_width=3, fill_color=color, fill_opacity=0.15,
    )
    return VGroup(box, label)


def in_safe(mobj, buff=0.0):
    """Shift `mobj` the minimum distance needed to sit inside the safe area."""
    dx = max(SAFE_LEFT + buff - mobj.get_left()[0], 0) + min(SAFE_RIGHT - buff - mobj.get_right()[0], 0)
    dy = max(SAFE_BOTTOM + buff - mobj.get_bottom()[1], 0) + min(SAFE_TOP - buff - mobj.get_top()[1], 0)
    return mobj.shift([dx, dy, 0])


def _label_of(m):
    for attr in ("text", "tex_string"):
        v = getattr(m, attr, None)
        if isinstance(v, str) and v:
            return v[:40]
    return type(m).__name__


def _text_leaves(mobjects):
    out = []
    for m in mobjects:
        if isinstance(m, (Text, MathTex, Tex)):
            out.append(m)
        else:
            out.extend(_text_leaves(m.submobjects))
    return out


class ExplainerScene(VoiceoverScene):
    """Base class for every scene.

        class SceneMain(ExplainerScene):
            def construct(self):
                with self.voiceover(text="...") as tracker:
                    self.play(Write(obj), run_time=tracker.duration)
    """

    def setup(self):
        super().setup()
        self.camera.background_color = BG
        self.set_speech_service(KokoroService())
        self._lint = {}

    # -- layout linter: runs after every play/wait, results read by `pe draft`
    def _lint_now(self):
        t = round(float(self.renderer.time), 1)
        visible = [m for m in self.mobjects if m.width > 0 or m.height > 0]
        for m in visible:
            fam = [x for x in m.get_family() if hasattr(x, "get_fill_opacity")]
            if fam and all(x.get_fill_opacity() == 0 and x.get_stroke_opacity() == 0 for x in fam):
                continue
            l, r, b, top = m.get_left()[0], m.get_right()[0], m.get_bottom()[1], m.get_top()[1]
            tol = 0.05
            if l < -7.11 - tol or r > 7.11 + tol or top > 4 + tol or b < -4 - tol:
                self._lint.setdefault(f"OFF-FRAME: '{_label_of(m)}' is partly outside the frame", t)
            elif b < SAFE_BOTTOM - 0.15 and isinstance(m, (Text, MathTex, Tex, VGroup)):
                self._lint.setdefault(f"CAPTION ZONE: '{_label_of(m)}' goes below y={SAFE_BOTTOM} where captions are burned in", t)
        texts = [m for m in _text_leaves(visible) if m.get_fill_opacity() > 0.05 or m.get_stroke_opacity() > 0.05]
        for i, a in enumerate(texts):
            for b_ in texts[i + 1:]:
                ox = min(a.get_right()[0], b_.get_right()[0]) - max(a.get_left()[0], b_.get_left()[0])
                oy = min(a.get_top()[1], b_.get_top()[1]) - max(a.get_bottom()[1], b_.get_bottom()[1])
                if ox > 0.08 and oy > 0.08 and ox * oy > 0.25 * min(a.width * a.height, b_.width * b_.height):
                    self._lint.setdefault(f"OVERLAP: text '{_label_of(a)}' overlaps text '{_label_of(b_)}'", t)

    def play(self, *args, **kwargs):
        super().play(*args, **kwargs)
        try:
            self._lint_now()
        except Exception:
            pass

    def tear_down(self):
        super().tear_down()
        path = os.environ.get("PE_LINT_FILE")
        if path:
            with open(path, "w") as f:
                json.dump([f"{msg} (first seen at t={t}s)" for msg, t in self._lint.items()], f)

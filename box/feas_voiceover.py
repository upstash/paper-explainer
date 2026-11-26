from manim import *
from manim_voiceover import VoiceoverScene

from kokoro_service import KokoroService


class VoiceScene(VoiceoverScene):
    def construct(self):
        self.set_speech_service(KokoroService())
        title = Text("Attention", font_size=56).to_edge(UP)
        eq = MathTex(r"\mathrm{Attention}(Q,K,V)=\mathrm{softmax}\!\left(\frac{QK^{\top}}{\sqrt{d_k}}\right)V")
        words = VGroup(*[Text(w, font_size=32) for w in ["the", "cat", "sat", "down"]]).arrange(RIGHT, buff=0.8).shift(DOWN * 2)
        arrows = VGroup(*[CurvedArrow(words[1].get_top(), w.get_top(), angle=-TAU / 5, color=YELLOW) for w in (words[0], words[2], words[3])])

        with self.voiceover(text="Attention lets every word in a sentence look at every other word at once.") as tracker:
            self.play(Write(title), LaggedStart(*[FadeIn(w, shift=UP) for w in words], lag_ratio=0.3), run_time=tracker.duration)
        with self.voiceover(text="Each word asks a question, and the others answer with how relevant they are.") as tracker:
            self.play(LaggedStart(*[Create(a) for a in arrows], lag_ratio=0.4), run_time=tracker.duration)
        with self.voiceover(text="Mathematically, that is a softmax over query and key similarities, applied to the values.") as tracker:
            self.play(Write(eq), run_time=tracker.duration)
        self.wait(0.5)

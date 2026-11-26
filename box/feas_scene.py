from manim import *


class StockScene(Scene):
    """Manim's stock square-to-circle example plus one MathTex."""

    def construct(self):
        circle = Circle().set_fill(PINK, opacity=0.5)
        square = Square().rotate(PI / 4)
        eq = MathTex(r"e^{i\pi} + 1 = 0").scale(1.5).to_edge(UP)
        self.play(Create(square))
        self.play(Transform(square, circle))
        self.play(Write(eq))
        self.play(FadeOut(square), eq.animate.move_to(ORIGIN))
        self.wait(1)

import { z } from "zod";
import type { SceneSpec, Storyboard } from "./types";

export const JOB_DIR = "/workspace/home/job";

export const storyboardSchema = z.object({
  core_idea: z.string().describe("The single core idea of the paper in one plain sentence."),
  hook: z.string().describe("Spoken over the title card. One sentence, at most 18 words, that makes a curious person want to watch."),
  scenes: z
    .array(
      z.object({
        id: z.number().int().describe("1-based position"),
        title: z.string().describe("On-screen heading, at most 5 words"),
        narration: z.string().describe("Exactly what the narrator says. 25 to 38 words. Plain spoken English, no symbols or LaTeX."),
        visual_plan: z.string().describe("What is drawn and how it moves, step by step, in 2 to 4 sentences. Original visuals only."),
        key_latex: z.array(z.string()).describe("0 to 2 LaTeX formulas (no $ signs, amsmath only) that appear on screen. Empty if none."),
        duration_hint: z.number().describe("Seconds, 10 to 18"),
      }),
    )
    .min(4)
    .max(6),
  takeaway: z.string().describe("Spoken over the outro card. One sentence, at most 22 words: why this matters."),
  takeaway_card: z.string().describe("The takeaway as an on-screen line of at most 8 words."),
});

export function storyboardPrompt() {
  return `You are the director of a 60 to 90 second narrated explainer animation in the style of 3Blue1Brown, about one research paper.

Read ${JOB_DIR}/paper.md (title, authors, abstract, then the body as LaTeX source or extracted text). A long paper does not fit in one read: read it in parts until you reach the end. Read enough of the body to really understand the method; do not stop at the abstract.

Then plan the video:
- Find the single core idea. Not a summary of every section: the one insight a viewer should walk away with.
- Explain it to a smart non-specialist (a curious engineer who has never read this field). Build intuition first, then show at most one or two formulas.
- 4 to 6 scenes that form one continuous argument: the problem, the key idea, how it works, why it works or what it achieved. Each scene has one visual idea.
- The finished video must be 60 to 90 seconds. Total narration across all scenes: 140 to 170 words (about 2.5 words per second, and the hook and takeaway add 12 seconds). Each scene 25 to 38 words. Prefer 5 scenes; use 6 only with shorter narration per scene. Write for the ear: short sentences, no symbols, say "d sub k" not "d_k", no citations, no "in this paper".
- Visuals are original geometric animations made with Manim: shapes, arrows, graphs, grids, number lines, small diagrams, equations. Do not reproduce or describe the paper's own figures, and do not plan photos, logos or screenshots. Make each visual_plan concrete enough that an animator who has not read the paper can build it, and keep it achievable: a handful of objects, 2D only.
- Scenes are animated by separate animators in parallel who see only the storyboard, so each scene must stand alone visually (no "continue from the previous scene"). Use consistent names and colours for recurring concepts and say them in the visual_plan.
- Be accurate. Do not invent numbers or claims that are not in the paper.

Return only the structured result.`;
}

export function scenePrompt(scene: SceneSpec, storyboard: Storyboard, paperTitle: string) {
  return `You are one of several animators working in parallel on a narrated explainer video about the paper "${paperTitle}". You animate scene ${scene.id} of ${storyboard.scenes.length}.

First read these two files (in parallel): /workspace/home/MANIM_GUIDE.md and /workspace/home/lib/style.py. The guide is the contract: file location, the \`pe\` tool, house style, and the mistakes to avoid.

The whole video, for context (core idea: ${storyboard.core_idea}):
${storyboard.scenes.map((s) => `${s.id}. ${s.title}: ${s.narration}`).join("\n")}

Your scene (also in ${JOB_DIR}/scene.json):
- Title: ${scene.title}
- Narration (speak it verbatim, split into 2 to 4 voiceover blocks): ${scene.narration}
- Visual plan: ${scene.visual_plan}
- Formulas to show: ${scene.key_latex.length ? scene.key_latex.map((l) => `\`${l}\``).join("  and  ") : "none"}

Do this:
1. Write ${JOB_DIR}/scene.py (class SceneMain(ExplainerScene)). The picture should carry the explanation: animate what the narrator is saying while it is being said.
2. Run \`pe draft\`. Fix any error or layout warning and run it again.
3. Run \`pe frames\` and look at all four frames. If text overlaps, anything is clipped, off-frame, in the caption strip, unreadable, or a frame is nearly empty, fix it and go back to step 2.
4. At most 3 fix loops in total. Then run \`pe final\` once.
5. Reply with one line: DONE, and how many fix loops you used.

Be quick: you have about three minutes. Do not explore the filesystem, do not install anything, do not render with manim directly.`;
}

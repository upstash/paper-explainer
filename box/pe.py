#!/usr/bin/env python3
"""pe: the paper-explainer toolbox that lives inside the base snapshot.

    pe ingest <arxiv-id>   download source (or PDF) and write job/paper.md + job/meta.json
    pe draft               480p15 draft render of job/scene.py, prints errors and layout warnings
    pe frames              4 evenly spaced frames of the last render -> job/frames/f1..f4.jpg
    pe final               1080p30 render -> job/out/scene.mp4 + scene.srt
    pe fallback            simple title-plus-equation scene from job/scene.json, rendered final
    pe cards               title and outro cards from job/meta.json + job/storyboard.json
    pe stitch              concat title + scenes + outro, normalise loudness, burn captions

All paths are under /workspace/home/job. Everything runs offline except `ingest`.
"""
import gzip
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import textwrap
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

HOME = Path("/workspace/home")
JOB = Path(os.environ.get("PE_JOB_DIR", HOME / "job"))
LIB = HOME / "lib"
OUT = JOB / "out"
UA = "paper-explainer/0.1 (arXiv explainer video demo)"
FINAL_RES = os.environ.get("PE_FINAL_RES", "1920,1080")
FINAL_FPS = os.environ.get("PE_FINAL_FPS", "30")
# What the storyboard agent is given to read. Most papers fit whole once references, appendix and
# figures are gone; a longer one keeps its start and its end and loses the middle.
MAX_BODY_CHARS = 200_000
TAIL_CHARS = 50_000
MAX_LINE_CHARS = 1000  # the agent's file reader clips very long lines


def run(cmd, **kw):
    return subprocess.run(cmd, text=True, capture_output=True, **kw)


def probe_duration(path):
    r = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)])
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def has_audio(path):
    r = run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(path)])
    return bool(r.stdout.strip())


# ------------------------------------------------------------------ ingest
def fetch(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def arxiv_meta(arxiv_id):
    xml = fetch(f"https://export.arxiv.org/api/query?id_list={arxiv_id}")
    ns = {"a": "http://www.w3.org/2005/Atom"}
    entry = ET.fromstring(xml).find("a:entry", ns)
    if entry is None or entry.find("a:title", ns) is None or entry.find("a:id", ns) is None:
        raise SystemExit(f"arXiv has no paper {arxiv_id}")
    clean = lambda s: " ".join((s or "").split())
    full_id = entry.find("a:id", ns).text.rsplit("/abs/", 1)[-1]  # e.g. 1706.03762v7
    m = re.match(r"(.+?)v(\d+)$", full_id)
    return {
        "id": m.group(1) if m else full_id,
        "version": int(m.group(2)) if m else 1,
        "title": clean(entry.find("a:title", ns).text),
        "authors": [clean(a.find("a:name", ns).text) for a in entry.findall("a:author", ns)],
        "abstract": clean(entry.find("a:summary", ns).text),
        "url": f"https://arxiv.org/abs/{full_id}",
    }


def strip_comments(tex):
    return re.sub(r"(?<!\\)%.*", "", tex)


def read_tex(path):
    return path.read_bytes().decode("utf-8", errors="replace")


def flatten(tex, base, depth=0):
    """Inline \\input{} / \\include{} / \\subfile{} recursively."""
    if depth > 8:
        return tex

    def sub(m):
        name = m.group(2).strip()
        for cand in (base / name, base / (name + ".tex")):
            if cand.is_file() and base.resolve() in cand.resolve().parents:
                return flatten(strip_comments(read_tex(cand)), base, depth + 1)
        return ""

    return re.sub(r"\\(input|include|subfile)\s*\{([^}]+)\}", sub, tex)


def tex_body(src_dir):
    texs = [p for p in src_dir.rglob("*.tex") if p.is_file()]
    mains = [p for p in texs if "\\documentclass" in read_tex(p)]
    with_doc = [p for p in mains if "\\begin{document}" in read_tex(p)]
    cands = with_doc or mains or texs
    if not cands:
        return None
    main = max(cands, key=lambda p: p.stat().st_size + (10**7 if p.name in ("main.tex", "ms.tex", "paper.tex") else 0))
    tex = flatten(strip_comments(read_tex(main)), main.parent)
    pre, _, body = tex.partition("\\begin{document}")
    if not body:
        pre, body = "", tex
    body = body.split("\\end{document}")[0]
    # cut references and (usually huge) appendices
    for marker in ("\\bibliography{", "\\begin{thebibliography}", "\\printbibliography", "\\appendix"):
        i = body.find(marker)
        if i > 2000:
            body = body[:i]
    # appendices that are plain sections rather than \appendix
    m = re.search(r"\\section\*?\{\s*(Appendix|Appendices|Supplementary|Supplemental)\b", body, flags=re.I)
    if m and m.start() > len(body) * 0.3:
        body = body[: m.start()]
    # figures and tables: keep only the captions
    def keep_caption(m):
        caps = re.findall(r"\\caption\{((?:[^{}]|\{[^{}]*\})*)\}", m.group(0))
        return "\n".join(f"[{m.group(1)} caption: {c}]" for c in caps)

    body = re.sub(r"\\begin\{(figure|table)\*?\}.*?\\end\{\1\*?\}", keep_caption, body, flags=re.S)
    body = re.sub(r"\n{3,}", "\n\n", body).strip()
    macros = "\n".join(re.findall(r"^\s*\\(?:newcommand|renewcommand|def|DeclareMathOperator)\b.*$", pre, flags=re.M))[:6000]
    return body, macros, main.name


def pdf_to_markdown(pdf_bytes):
    pdf = JOB / "paper.pdf"
    pdf.write_bytes(pdf_bytes)
    try:  # Docling when the snapshot has it
        from docling.document_converter import DocumentConverter

        return DocumentConverter().convert(str(pdf)).document.export_to_markdown(), "docling"
    except Exception as e:  # noqa: BLE001 - any failure falls back to plain text
        print(f"docling unavailable or failed ({type(e).__name__}: {e}); using pdftotext")
    r = run(["pdftotext", str(pdf), "-"])
    if r.returncode != 0 or not r.stdout.strip():
        raise SystemExit("could not extract text from the PDF")
    return cut_pdf_references(r.stdout), "pdftotext"


def cut_pdf_references(text):
    """Extracted PDF text has no markup: drop everything from the last 'References' heading on."""
    heads = [m.start() for m in re.finditer(r"^\s*(References|Bibliography|REFERENCES)\s*$", text, flags=re.M)]
    return text[: heads[-1]] if heads and heads[-1] > len(text) * 0.4 else text


def fit(body):
    """Cap the body, keeping the start and the end, and wrap lines the agent's reader would clip."""
    truncated = len(body) > MAX_BODY_CHARS
    if truncated:
        head, tail = body[: MAX_BODY_CHARS - TAIL_CHARS], body[-TAIL_CHARS:]
        cut = len(body) - MAX_BODY_CHARS
        body = f"{head}\n\n[... {cut} characters from the middle of the paper were left out ...]\n\n{tail}"
    lines = []
    for line in body.split("\n"):
        if len(line) > MAX_LINE_CHARS:
            lines += textwrap.wrap(line, MAX_LINE_CHARS, break_long_words=False, break_on_hyphens=False) or [line]
        else:
            lines.append(line)
    return "\n".join(lines), truncated


def cmd_ingest(arxiv_id):
    t0 = time.time()
    JOB.mkdir(parents=True, exist_ok=True)
    meta = arxiv_meta(arxiv_id)
    raw = fetch(f"https://arxiv.org/e-print/{meta['id']}v{meta['version']}")
    body = macros = None
    source = "latex"
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    if os.environ.get("PE_FORCE_PDF"):  # test hook for the no-source path
        raw = fetch(f"https://arxiv.org/pdf/{meta['id']}v{meta['version']}")
    if raw[:4] == b"%PDF":
        body, source = pdf_to_markdown(raw)
    else:
        src = JOB / "src"
        shutil.rmtree(src, ignore_errors=True)
        src.mkdir()
        try:
            with tarfile.open(fileobj=io.BytesIO(raw)) as tar:
                tar.extractall(src, filter="data")
        except tarfile.ReadError:
            (src / "main.tex").write_bytes(raw)  # single-file submission
        got = tex_body(src)
        if got:
            body, macros, main_name = got
            source = f"latex ({main_name})"
        else:
            body, source = pdf_to_markdown(fetch(f"https://arxiv.org/pdf/{meta['id']}v{meta['version']}"))
    full_chars = len(body)
    body, truncated = fit(body)
    meta.update(source=source, fullChars=full_chars, bodyChars=len(body), truncated=truncated, ingestSeconds=round(time.time() - t0, 1))
    md = [f"# {meta['title']}", "", f"Authors: {', '.join(meta['authors'])}", f"arXiv: {meta['id']}v{meta['version']}", "", "## Abstract", "", meta["abstract"], ""]
    if macros:
        md += ["## Macros defined by the authors", "", "```latex", macros, "```", ""]
    md += ["## Body" + (" (LaTeX source)" if source.startswith("latex") else ""), "", body, ""]
    (JOB / "paper.md").write_text("\n".join(md))
    (JOB / "meta.json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta))


# ------------------------------------------------------------------ render
def manim(scene_file, cls, quality_args, media, lint_file=None):
    env = dict(os.environ, PYTHONPATH=f"{LIB}:{os.environ.get('PYTHONPATH', '')}", NO_COLOR="1", TERM="dumb", COLUMNS="160")
    if lint_file:
        env["PE_LINT_FILE"] = str(lint_file)
        Path(lint_file).unlink(missing_ok=True)
    cmd = ["manim", "render", *quality_args, "--media_dir", str(media), "--progress_bar", "none", "-v", "WARNING", "-o", "render", str(scene_file), cls]
    t0 = time.time()
    r = run(cmd, cwd=JOB, env=env)
    return r, round(time.time() - t0, 1)


def find_render(media):
    hits = sorted(Path(media).rglob("render.mp4"), key=lambda p: p.stat().st_mtime)
    return hits[-1] if hits else None


def report_failure(r):
    text = (r.stdout + "\n" + r.stderr).strip()
    lines = [l.rstrip() for l in text.splitlines() if l.strip()]
    # LaTeX errors: surface the offending source
    print("RENDER FAILED\n" + "\n".join(lines[-45:]))


def narration_check():
    spec = JOB / "scene.json"
    srt = OUT / "scene.srt" if (OUT / "scene.srt").exists() else None
    if not spec.exists():
        return
    want = json.loads(spec.read_text()).get("narration", "")
    src = (JOB / "scene.py").read_text() if (JOB / "scene.py").exists() else ""
    norm = lambda s: re.sub(r"[^a-z0-9]+", " ", s.lower()).split()
    spoken = " ".join(re.findall(r"voiceover\(\s*text\s*=\s*(?:\"\"\"|\"|')(.+?)(?:\"\"\"|\"|')\s*[,)]", src, flags=re.S))
    w, s = norm(want), norm(spoken)
    if spoken and w and (abs(len(w) - len(s)) > max(3, 0.15 * len(w)) or len(set(w) - set(s)) > max(3, 0.2 * len(set(w)))):
        print(f"WARNING: voiceover text differs from the scene narration ({len(s)} words spoken vs {len(w)} in the spec). Speak the narration verbatim.")


def cmd_draft():
    lint = JOB / "lint.json"
    r, secs = manim(JOB / "scene.py", "SceneMain", ["-ql"], JOB / "media_draft", lint)
    out = find_render(JOB / "media_draft")
    if r.returncode != 0 or not out:
        report_failure(r)
        sys.exit(1)
    shutil.copy(out, JOB / "draft.mp4")
    dur = probe_duration(out)
    print(f"DRAFT OK: {dur:.1f}s of video rendered in {secs}s -> {JOB / 'draft.mp4'}")
    warnings = json.loads(lint.read_text()) if lint.exists() else []
    if dur > 26:
        warnings.append(f"TOO LONG: scene is {dur:.0f}s; keep to the narration, remove extra waits")
    if not has_audio(out):
        warnings.append("NO AUDIO: no voiceover blocks were rendered")
    if warnings:
        print("LAYOUT WARNINGS (fix these):\n- " + "\n- ".join(warnings))
    else:
        print("No layout warnings from the linter. Still run `pe frames` and look.")
    narration_check()


def cmd_frames(src=None):
    src = Path(src) if src else JOB / "draft.mp4"
    if not src.exists():
        sys.exit("no draft yet: run `pe draft` first")
    frames = JOB / "frames"
    frames.mkdir(exist_ok=True)
    dur = probe_duration(src)
    for i, frac in enumerate((0.2, 0.45, 0.7, 0.97), start=1):
        t = max(0.0, min(dur - 0.08, dur * frac))
        run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(src), "-frames:v", "1", "-vf", "scale=854:-2", "-q:v", "4", str(frames / f"f{i}.jpg")])
    print("Frames at 20%, 45%, 70%, 97%: " + " ".join(str(frames / f"f{i}.jpg") for i in range(1, 5)))


def final_args():
    return ["-r", FINAL_RES, "--fps", FINAL_FPS]


def publish(render, name):
    OUT.mkdir(parents=True, exist_ok=True)
    shutil.copy(render, OUT / f"{name}.mp4")
    srt = render.with_suffix(".srt")
    if srt.exists():
        shutil.copy(srt, OUT / f"{name}.srt")
    return probe_duration(OUT / f"{name}.mp4")


def cmd_final():
    r, secs = manim(JOB / "scene.py", "SceneMain", final_args(), JOB / "media_draft")  # shares the voiceover cache
    out = find_render(JOB / "media_draft")
    if r.returncode != 0 or not out:
        report_failure(r)
        sys.exit(1)
    dur = publish(out, "scene")
    cmd_frames(OUT / "scene.mp4")
    print(f"FINAL OK: {dur:.1f}s at {FINAL_RES}@{FINAL_FPS} in {secs}s -> {OUT / 'scene.mp4'}")


FALLBACK_SCENE = r'''
import json
from style import *

SPEC = json.load(open("__SPEC__"))


class SceneMain(ExplainerScene):
    def construct(self):
        heading = Heading(SPEC.get("title", ""))
        eq = None
        for tex in SPEC.get("key_latex") or []:
            try:
                eq = M(tex, size=56)
                break
            except Exception:
                continue
        if eq is None:
            eq = T(SPEC.get("title", ""), size=40, color=BLUE, max_w=SAFE_W - 2)
        eq.move_to(CENTER)
        box = SurroundingRectangle(eq, color=BLUE, buff=0.4, corner_radius=0.15, stroke_width=3)
        with self.voiceover(text=SPEC["narration"]) as tracker:
            d = tracker.duration
            self.play(FadeIn(heading, shift=DOWN * 0.2), run_time=d * 0.2)
            self.play(Write(eq), run_time=d * 0.4)
            self.play(Create(box), run_time=d * 0.4)
        self.wait(0.3)
'''


def cmd_fallback():
    path = JOB / "fallback_scene.py"
    path.write_text(FALLBACK_SCENE.replace("__SPEC__", str(JOB / "scene.json")))
    r, secs = manim(path, "SceneMain", final_args(), JOB / "media_fallback")
    out = find_render(JOB / "media_fallback")
    if r.returncode != 0 or not out:
        report_failure(r)
        sys.exit(1)
    dur = publish(out, "scene")
    cmd_frames(OUT / "scene.mp4")
    print(f"FALLBACK OK: {dur:.1f}s in {secs}s")


CARDS_SCENE = r'''
import json
from style import *

META = json.load(open("__JOB__/meta.json"))
SB = json.load(open("__JOB__/storyboard.json"))


def authors_line(names):
    if len(names) > 4:
        return ", ".join(names[:3]) + f" and {len(names) - 3} others"
    return ", ".join(names)


class TitleCard(ExplainerScene):
    def construct(self):
        title = T(META["title"], size=52, weight=BOLD, max_w=SAFE_W - 1.5)
        if title.width > SAFE_W - 2 and len(META["title"]) > 38:
            words = META["title"].split()
            half = len(words) // 2
            title = fit(Paragraph(" ".join(words[:half]), " ".join(words[half:]), font=FONT, font_size=52, weight=BOLD, alignment="center", color=FG, line_spacing=0.8), max_w=SAFE_W - 1.5)
        authors = T(authors_line(META["authors"]), size=28, color=MUTED, max_w=SAFE_W - 2)
        tag = T(f"arXiv:{META['id']}v{META['version']}", size=24, color=BLUE, font=MONO)
        group = VGroup(title, authors, tag).arrange(DOWN, buff=0.45).move_to(CENTER)
        bar = Line(LEFT, RIGHT, color=BLUE, stroke_width=4).set_width(2.2).next_to(title, UP, buff=0.5)
        with self.voiceover(text=SB["hook"]) as tracker:
            d = max(tracker.duration, 2.0)
            self.play(GrowFromCenter(bar), Write(title), run_time=min(1.6, d * 0.5))
            self.play(FadeIn(authors, shift=UP * 0.2), FadeIn(tag, shift=UP * 0.2), run_time=0.8)
            self.wait(max(d - min(1.6, d * 0.5) - 0.8, 0.1))
        self.play(FadeOut(group), FadeOut(bar), run_time=0.4)


class OutroCard(ExplainerScene):
    def construct(self):
        take = T(SB["takeaway_card"] if SB.get("takeaway_card") else META["title"], size=40, weight=BOLD, max_w=SAFE_W - 2)
        link = T(META["url"].replace("https://", ""), size=26, color=MUTED, font=MONO)
        group = VGroup(take, link).arrange(DOWN, buff=0.5).move_to(CENTER)
        with self.voiceover(text=SB["takeaway"]) as tracker:
            d = max(tracker.duration, 2.0)
            self.play(FadeIn(take, shift=UP * 0.2), run_time=min(1.0, d * 0.4))
            self.play(FadeIn(link), run_time=0.8)
            self.wait(max(d - min(1.0, d * 0.4) - 0.8, 0.1))
        self.wait(1.2)
'''


def cmd_cards():
    path = JOB / "cards_scene.py"
    path.write_text(CARDS_SCENE.replace("__JOB__", str(JOB)))
    for cls, name in (("TitleCard", "title"), ("OutroCard", "outro")):
        r, secs = manim(path, cls, final_args(), JOB / f"media_{name}")
        out = find_render(JOB / f"media_{name}")
        if r.returncode != 0 or not out:
            report_failure(r)
            sys.exit(1)
        print(f"{name} card: {publish(out, name):.1f}s rendered in {secs}s")


# ------------------------------------------------------------------ stitch
def srt_time(t):
    ms = int(round(t * 1000))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def parse_srt(path):
    cues = []
    for block in re.split(r"\n\s*\n", path.read_text().strip()):
        lines = block.strip().splitlines()
        if len(lines) < 3 or "-->" not in lines[1]:
            continue
        a, b = [x.strip() for x in lines[1].split("-->")]
        sec = lambda s: int(s[0:2]) * 3600 + int(s[3:5]) * 60 + int(s[6:8]) + int(s[9:12]) / 1000
        cues.append((sec(a), sec(b), " ".join(lines[2:])))
    return cues


def cmd_stitch():
    t0 = time.time()
    scenes = sorted((p for p in OUT.glob("s*.mp4") if re.fullmatch(r"s\d+", p.stem)), key=lambda p: int(p.stem[1:]))
    parts = [p for p in [OUT / "title.mp4", *scenes, OUT / "outro.mp4"] if p.exists()]
    if not scenes:
        sys.exit("no scene videos in job/out (expected s1.mp4, s2.mp4, ...)")
    cues, offset, chapters = [], 0.0, []
    for p in parts:
        dur = probe_duration(p)
        srt = p.with_suffix(".srt")
        if srt.exists():
            cues += [(a + offset, min(b, dur) + offset, text) for a, b, text in parse_srt(srt)]
        chapters.append({"part": p.stem, "start": round(offset, 2), "duration": round(dur, 2)})
        offset += dur
    captions = OUT / "captions.srt"
    captions.write_text("\n".join(f"{i}\n{srt_time(a)} --> {srt_time(b)}\n{text}\n" for i, (a, b, text) in enumerate(cues, 1)))

    cmd = ["ffmpeg", "-v", "error", "-y"]
    filters = []
    n = 0
    for i, p in enumerate(parts):
        cmd += ["-i", str(p)]
    extra = len(parts)
    for i, p in enumerate(parts):
        filters.append(f"[{i}:v]fps={FINAL_FPS},scale={FINAL_RES.replace(',', ':')},setsar=1,format=yuv420p[v{i}]")
        if has_audio(p):
            filters.append(f"[{i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:{probe_duration(p):.3f}[a{i}]")
        else:
            cmd += ["-f", "lavfi", "-t", f"{probe_duration(p):.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
            filters.append(f"[{extra}:a]aformat=sample_fmts=fltp:channel_layouts=stereo[a{i}]")
            extra += 1
        n += 1
    style = "FontName=Inter,FontSize=17,PrimaryColour=&H00F3EDE6,OutlineColour=&H00170D11,BackColour=&H00000000,BorderStyle=1,Outline=1.2,Shadow=0,MarginV=12,Alignment=2"
    filters.append("".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[vc][ac]")
    filters.append(f"[vc]subtitles={captions}:force_style='{style}'[vout]")
    filters.append("[ac]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]")
    final = OUT / "final.mp4"
    cmd += ["-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(final)]
    r = run(cmd)
    if r.returncode != 0 or not final.exists():
        print("STITCH FAILED\n" + r.stderr[-3000:])
        sys.exit(1)
    dur = probe_duration(final)
    poster_t = chapters[1]["start"] + chapters[1]["duration"] * 0.9 if len(chapters) > 1 else dur / 2
    run(["ffmpeg", "-v", "error", "-y", "-ss", f"{poster_t:.2f}", "-i", str(final), "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "3", str(OUT / "poster.jpg")])
    print(json.dumps({"durationSeconds": round(dur, 2), "bytes": final.stat().st_size, "parts": chapters, "captions": len(cues), "stitchSeconds": round(time.time() - t0, 1)}))


def main():
    cmds = {"draft": cmd_draft, "frames": cmd_frames, "final": cmd_final, "fallback": cmd_fallback, "cards": cmd_cards, "stitch": cmd_stitch}
    args = sys.argv[1:]
    if args and args[0] == "ingest" and len(args) == 2:
        return cmd_ingest(args[1])
    if len(args) == 1 and args[0] in cmds:
        return cmds[args[0]]()
    sys.exit(__doc__)


if __name__ == "__main__":
    main()

/**
 * Phase 0 feasibility checks for the Paper -> Explainer Video demo.
 *
 * Usage: npx tsx scripts/feasibility.ts <step> [<step> ...]
 * Steps: create sys pip render tts voiceover snapshot fanout arxiv agent cleanup
 *
 * State (box id, snapshot id) lives in results/state.json so steps can be
 * re-run one at a time. Measurements are merged into results/feasibility.json.
 */
import { Agent, Box } from "@upstash/box";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const RESULTS = path.join(ROOT, "results");
const STATE = path.join(RESULTS, "state.json");
const REPORT = path.join(RESULTS, "feasibility.json");
const ASSETS = path.join(ROOT, "box");
const HOME = "/workspace/home";

fs.mkdirSync(RESULTS, { recursive: true });
const readJson = (p: string) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : {});
const state: { boxId?: string; snapshotId?: string } = readJson(STATE);
const saveState = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
function record(key: string, data: unknown) {
  const report = readJson(REPORT);
  report[key] = data;
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  console.log(`\n== ${key}`, JSON.stringify(data, null, 2));
}

const secs = (t0: number) => Math.round((Date.now() - t0) / 100) / 10;

/** Run a shell command with streamed output; returns exit code, output tail and seconds. */
async function sh(box: Box, command: string, opts: { quiet?: boolean } = {}) {
  const t0 = Date.now();
  const stream = await box.exec.stream(command);
  let out = "";
  let exitCode = -1;
  for await (const chunk of stream) {
    if (chunk.type === "output") {
      out += chunk.data;
      if (!opts.quiet) process.stdout.write(chunk.data);
    } else if (chunk.type === "exit") exitCode = chunk.exitCode;
  }
  return { exitCode, out, seconds: secs(t0) };
}

async function getBox() {
  if (!state.boxId) throw new Error("no box yet: run the create step");
  return Box.get(state.boxId);
}

/** Pull one file out of a box (files.read base64; files.download only does whole folders). */
async function pull(box: Box, remote: string, local: string) {
  const b64 = await box.files.read(remote, { encoding: "base64" });
  fs.writeFileSync(local, Buffer.from(b64, "base64"));
  return fs.statSync(local).size;
}

const steps: Record<string, () => Promise<void>> = {
  async create() {
    const t0 = Date.now();
    const box = await Box.create({ runtime: "python", size: "large", name: `paper-explainer-feas-${Date.now() % 100000}` });
    state.boxId = box.id;
    saveState();
    const info = await sh(box, "whoami; uname -m; . /etc/os-release; echo $PRETTY_NAME; python3 --version; cat /sys/fs/cgroup/cpu.max; cat /sys/fs/cgroup/memory.max", { quiet: true });
    record("create", { boxId: box.id, size: "large", seconds: secs(t0), info: info.out.trim().split("\n") });
  },

  async sys() {
    const box = await getBox();
    const pkgs = [
      "ffmpeg", "sox", "libsox-fmt-all", "build-essential", "pkg-config", "libcairo2-dev", "libpango1.0-dev",
      "texlive-latex-base", "texlive-latex-extra", "texlive-fonts-recommended", "texlive-science", "dvisvgm", "dvipng", "cm-super",
      "fonts-inter", "fonts-jetbrains-mono",
    ];
    const upd = await sh(box, "sudo -n apt-get update 2>&1 | tail -3");
    const inst = await sh(box, `sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${pkgs.join(" ")} 2>&1 | tail -15`);
    const check = await sh(box, "ffmpeg -version | head -1; latex --version | head -1; dvisvgm --version; pkg-config --modversion cairo pangocairo; df -h / | tail -1", { quiet: true });
    record("sys", {
      method: "sudo apt-get (passwordless sudo as boxuser)",
      ok: inst.exitCode === 0,
      updateSeconds: upd.seconds,
      installSeconds: inst.seconds,
      versions: check.out.trim().split("\n"),
    });
  },

  async pip() {
    const box = await getBox();
    const pip = await sh(box, "pip install manim manim-voiceover kokoro-onnx soundfile 2>&1 | tail -25");
    const models = await sh(
      box,
      `mkdir -p ${HOME}/models && cd ${HOME}/models && for f in kokoro-v1.0.onnx voices-v1.0.bin; do [ -f $f ] || curl -sSL -o $f https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f; done; ls -la`,
    );
    const vers = await sh(box, "pip list 2>/dev/null | grep -i -E '^(manim|manim-voiceover|kokoro-onnx|onnxruntime|numpy|torch) '; manim --version", { quiet: true });
    record("pip", { ok: pip.exitCode === 0, pipSeconds: pip.seconds, modelDownloadSeconds: models.seconds, versions: vers.out.trim().split("\n"), pipTail: pip.out.trim().split("\n").slice(-6) });
  },

  async render() {
    const box = await getBox();
    await box.files.upload([{ path: path.join(ASSETS, "feas_scene.py"), destination: `${HOME}/feas/feas_scene.py` }]);
    const runs: Record<string, unknown> = {};
    const variants: [string, string][] = [
      ["480p15 (-ql)", "-ql"],
      ["1080p60 (-qh)", "-qh"],
      ["1080p30", "-qh --fps 30"],
      ["720p30 (-qm)", "-qm"],
    ];
    for (const [label, flags] of variants) {
      // --disable_caching so every variant pays the full cost, including LaTeX on the first.
      const r = await sh(box, `cd ${HOME}/feas && manim ${flags} --disable_caching -o stock_${label.split(" ")[0]} feas_scene.py StockScene 2>&1 | tail -4`);
      runs[label] = { ok: r.exitCode === 0, seconds: r.seconds };
    }
    const find = await sh(box, `cd ${HOME}/feas && find media -name 'stock_*.mp4' -exec ls -la {} \\;`, { quiet: true });
    const dur = await sh(box, `cd ${HOME}/feas && ffprobe -v error -show_entries format=duration -of csv=p=0 $(find media -name 'stock_480p15.mp4')`, { quiet: true });
    for (const name of ["stock_480p15", "stock_1080p60"]) {
      const p = (await sh(box, `cd ${HOME}/feas && find $PWD/media -name '${name}.mp4'`, { quiet: true })).out.trim();
      await pull(box, p, path.join(RESULTS, `${name}.mp4`));
    }
    record("render", { sceneSeconds: Number(dur.out.trim()), runs, files: find.out.trim().split("\n") });
  },

  async tts() {
    const box = await getBox();
    await box.files.upload([
      { path: path.join(ASSETS, "kokoro_service.py"), destination: `${HOME}/lib/kokoro_service.py` },
      { path: path.join(ASSETS, "feas_tts.py"), destination: `${HOME}/feas/feas_tts.py` },
    ]);
    const r = await sh(box, `cd ${HOME}/feas && PYTHONPATH=${HOME}/lib python3 feas_tts.py`);
    await pull(box, `${HOME}/feas/kokoro_15s.wav`, path.join(RESULTS, "kokoro_15s.wav"));
    const line = r.out.trim().split("\n").filter((l) => l.startsWith("{")).pop();
    record("tts", { ok: r.exitCode === 0, wallSeconds: r.seconds, ...(line ? JSON.parse(line) : {}) });
  },

  async voiceover() {
    const box = await getBox();
    await box.files.upload([
      { path: path.join(ASSETS, "kokoro_service.py"), destination: `${HOME}/lib/kokoro_service.py` },
      { path: path.join(ASSETS, "feas_voiceover.py"), destination: `${HOME}/feas/feas_voiceover.py` },
    ]);
    const runs: Record<string, unknown> = {};
    for (const [label, flags] of [["480p15", "-ql"], ["1080p30", "-qh --fps 30"]]) {
      const r = await sh(box, `cd ${HOME}/feas && rm -rf media/voiceovers && PYTHONPATH=${HOME}/lib manim ${flags} --disable_caching -o vo_${label} feas_voiceover.py VoiceScene 2>&1 | tail -6`);
      runs[label] = { ok: r.exitCode === 0, seconds: r.seconds };
    }
    const p = (await sh(box, `cd ${HOME}/feas && find $PWD/media -name 'vo_1080p30.mp4'`, { quiet: true })).out.trim();
    const dur = await sh(box, `ffprobe -v error -show_entries format=duration -of csv=p=0 ${p}; ffprobe -v error -select_streams a -show_entries stream=codec_name -of csv=p=0 ${p}`, { quiet: true });
    await pull(box, p, path.join(RESULTS, "voiceover_1080p30.mp4"));
    record("voiceover", { runs, durationAndAudioCodec: dur.out.trim().split("\n") });
  },

  async snapshot() {
    const box = await getBox();
    const du = await sh(box, "sudo du -sh --exclude=/proc --exclude=/sys --exclude=/dev --exclude=/workspace / 2>/dev/null | tail -1; du -sh /workspace | tail -1", { quiet: true });
    const t0 = Date.now();
    const snap = await box.snapshot({ name: `paper-explainer-feas-${Date.now() % 100000}` });
    state.snapshotId = snap.id;
    saveState();
    record("snapshot", { id: snap.id, seconds: secs(t0), size_bytes: snap.size_bytes, sizeGB: +(snap.size_bytes / 1e9).toFixed(2), status: snap.status, diskUsage: du.out.trim().split("\n") });
  },

  async fanout() {
    if (!state.snapshotId) throw new Error("no snapshot yet");
    const N = 6;
    const t0 = Date.now();
    const results = await Promise.all(
      Array.from({ length: N }, async (_, i) => {
        try {
          const box = await Box.fromSnapshot(state.snapshotId!, { size: "large", name: `paper-explainer-fan-${Date.now() % 100000}-${i}` });
          const createSeconds = secs(t0);
          const r = await box.exec.command(`manim --version && ffmpeg -version | head -1 && latex --version | head -1 && ls ${HOME}/models`);
          const firstExecSeconds = secs(t0);
          // Prove the restored toolchain renders, not just that binaries exist.
          const render = i === 0 ? await sh(box, `cd ${HOME}/feas && manim -ql --disable_caching feas_scene.py StockScene 2>&1 | tail -2`, { quiet: true }) : null;
          await box.delete();
          return { i, ok: r.exitCode === 0, createSeconds, firstExecSeconds, renderOk: render ? render.exitCode === 0 : undefined, renderSeconds: render?.seconds, out: r.result.trim().split("\n")[0] };
        } catch (e) {
          return { i, ok: false, error: String(e), seconds: secs(t0) };
        }
      }),
    );
    const firsts = results.map((r) => ("firstExecSeconds" in r ? r.firstExecSeconds! : NaN)).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b);
    record("fanout", { n: N, okCount: results.filter((r) => r.ok).length, firstExecMin: firsts[0], firstExecMax: firsts.at(-1), results });
  },

  async arxiv() {
    const box = await getBox();
    const id = "1706.03762";
    const r = await sh(
      box,
      `cd /tmp && rm -rf eprint && mkdir eprint && cd eprint && curl -sSL -A 'paper-explainer-feasibility/0.1' -w '%{http_code} %{content_type} %{size_download}\\n' -o src https://arxiv.org/e-print/${id} && file src && tar -xzf src && ls | head -20 && grep -l documentclass *.tex`,
    );
    record("arxiv", { id, ok: r.exitCode === 0, seconds: r.seconds, out: r.out.trim().split("\n") });
  },

  /** Per-scene loop for the decision rule: agent writes a scene, draft render, frame check, final render. */
  async agent() {
    if (!state.snapshotId) throw new Error("no snapshot yet");
    const t0 = Date.now();
    const box = await Box.fromSnapshot<Agent.ClaudeCode>(state.snapshotId, {
      size: "large",
      name: `paper-explainer-agent-${Date.now() % 100000}`,
      // Claude Code harness, model served through Vercel AI Gateway (key from .env).
      agent: { harness: Agent.ClaudeCode, model: process.env.FEAS_MODEL ?? "vercel/anthropic/claude-sonnet-5.5", apiKey: process.env.AI_GATEWAY_API_KEY! } as never,
    });
    const bootSeconds = secs(t0);
    try {
      await box.files.upload([{ path: path.join(ASSETS, "feas_agent_prompt.md"), destination: `${HOME}/feas/TASK.md` }]);
      const tools: string[] = [];
      const tAgent = Date.now();
      const stream = await box.agent.stream({
        prompt: `Read ${HOME}/feas/TASK.md and do exactly what it says.`,
        timeout: 15 * 60_000,
        onToolUse: (t) => {
          tools.push(`${secs(tAgent)}s ${t.name} ${JSON.stringify(t.input).slice(0, 110)}`);
          console.log(tools.at(-1));
        },
      });
      let usage: unknown;
      for await (const c of stream) if (c.type === "finish") usage = c.usage;
      const agentSeconds = secs(tAgent);
      const ls = await sh(box, `cd ${HOME}/feas/agent && ls -la . frames 2>&1; ffprobe -v error -show_entries format=duration -of csv=p=0 final.mp4`, { quiet: true });
      let pulled = 0;
      try {
        pulled = await pull(box, `${HOME}/feas/agent/final.mp4`, path.join(RESULTS, "agent_scene.mp4"));
        await pull(box, `${HOME}/feas/agent/scene.py`, path.join(RESULTS, "agent_scene.py"));
      } catch (e) {
        console.log("pull failed", e);
      }
      record("agent", { model: box.modelConfig.model, bootSeconds, agentSeconds, toolCalls: tools.length, usage, cost: stream.cost, finalBytes: pulled, files: ls.out.trim().split("\n"), tools });
    } finally {
      await box.delete();
    }
  },

  async cleanup() {
    if (state.boxId) await (await getBox()).delete();
    record("cleanup", { deletedBox: state.boxId, keptSnapshot: state.snapshotId });
    delete state.boxId;
    saveState();
  },
};

for (const name of process.argv.slice(2)) {
  if (!steps[name]) throw new Error(`unknown step ${name}; steps: ${Object.keys(steps).join(" ")}`);
  console.log(`\n######## ${name}`);
  await steps[name]();
}

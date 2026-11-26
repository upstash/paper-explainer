/**
 * Phase 1: build the base snapshot every job starts from.
 *
 *   npx tsx --env-file=.env scripts/build-base.ts            # full build
 *   WITH_DOCLING=0 npx tsx --env-file=.env scripts/build-base.ts
 *   BASE_BOX_ID=<id> npx tsx ... scripts/build-base.ts       # reuse a provisioned box: re-upload files, re-snapshot
 *
 * Writes BASE_SNAPSHOT_ID to .env and a build report to results/base-build.json.
 */
import { Box } from "@upstash/box";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const ASSETS = path.join(ROOT, "box");
const HOME = "/workspace/home";
const WITH_DOCLING = process.env.WITH_DOCLING !== "0";

// Pinned: the scene guide (box/MANIM_GUIDE.md) documents exactly these versions.
const PIP = ["manim==0.22.1", "manim-voiceover==0.4.0", "kokoro-onnx==0.6.1", "soundfile==0.14.0", "onnxruntime==1.32.0"];
const APT = [
  "ffmpeg", "sox", "libsox-fmt-all", "build-essential", "pkg-config", "libcairo2-dev", "libpango1.0-dev",
  "texlive-latex-base", "texlive-latex-extra", "texlive-fonts-recommended", "texlive-science", "dvisvgm", "dvipng", "cm-super",
  "fonts-inter", "fonts-jetbrains-mono", "poppler-utils",
];
const MODEL_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0";

const report: Record<string, unknown> = { startedAt: new Date().toISOString(), pip: PIP, withDocling: WITH_DOCLING };
const secs = (t0: number) => Math.round((Date.now() - t0) / 100) / 10;

async function sh(box: Box, label: string, command: string, { allowFail = false } = {}) {
  const t0 = Date.now();
  process.stdout.write(`\n-- ${label}\n`);
  const stream = await box.exec.stream(command);
  let out = "";
  let exitCode = -1;
  for await (const c of stream) {
    if (c.type === "output") {
      out += c.data;
      process.stdout.write(c.data);
    } else if (c.type === "exit") exitCode = c.exitCode;
  }
  report[label] = { seconds: secs(t0), exitCode };
  if (exitCode !== 0 && !allowFail) throw new Error(`${label} failed (exit ${exitCode})`);
  return { out, exitCode };
}

const t0 = Date.now();
const reuse = process.env.BASE_BOX_ID;
const box = reuse ? await Box.get(reuse) : await Box.create({ runtime: "python", size: "large", name: `paper-explainer-base-${Date.now() % 100000}` });
console.log("box", box.id);

if (!reuse) {
  await sh(box, "apt", `sudo -n apt-get update -q 2>&1 | tail -1 && sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends ${APT.join(" ")} 2>&1 | tail -3`);
  await sh(box, "pip", `pip install -q ${PIP.join(" ")} 2>&1 | tail -5`);
  if (WITH_DOCLING) {
    // PDF fallback only. Allowed to fail: pe.py falls back to pdftotext.
    const r = await sh(box, "docling", "pip install -q docling 2>&1 | tail -5 && docling-tools models download 2>&1 | tail -3", { allowFail: true });
    report.doclingInstalled = r.exitCode === 0;
  }
  await sh(box, "models", `mkdir -p ${HOME}/models && cd ${HOME}/models && for f in kokoro-v1.0.onnx voices-v1.0.bin; do curl -sSfL -o $f ${MODEL_URL}/$f; done && ls -la`);
}

// House files. Re-uploaded on every run so a BASE_BOX_ID rebuild picks up edits.
await sh(box, "dirs", `mkdir -p ${HOME}/lib ${HOME}/bin ${HOME}/job ~/.local/bin`);
await box.files.upload([
  { path: path.join(ASSETS, "kokoro_service.py"), destination: `${HOME}/lib/kokoro_service.py` },
  { path: path.join(ASSETS, "style.py"), destination: `${HOME}/lib/style.py` },
  { path: path.join(ASSETS, "pe.py"), destination: `${HOME}/bin/pe.py` },
  { path: path.join(ASSETS, "MANIM_GUIDE.md"), destination: `${HOME}/MANIM_GUIDE.md` },
]);
await sh(box, "link", `chmod +x ${HOME}/bin/pe.py && ln -sf ${HOME}/bin/pe.py ~/.local/bin/pe && which pe && fc-list | grep -c -i inter`);

// Smoke test: the guide's skeleton scene through draft -> frames -> final. Also warms font and TeX caches.
const skeleton = fs.readFileSync(path.join(ASSETS, "MANIM_GUIDE.md"), "utf8").match(/## Skeleton\n\n```python\n([\s\S]*?)```/)![1];
await box.files.write({ path: `${HOME}/job/scene.py`, content: skeleton });
await sh(box, "smoke", `cd ${HOME}/job && pe draft && pe frames && pe final && ls -la out`);
const frame = await box.files.read(`${HOME}/job/frames/f3.jpg`, { encoding: "base64" });
fs.mkdirSync(path.join(ROOT, "results"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "results", "base-smoke-frame.jpg"), Buffer.from(frame, "base64"));

await sh(box, "clean", `rm -rf ${HOME}/job && mkdir -p ${HOME}/job ${HOME}/feas; rm -rf ~/.cache/pip; sudo -n apt-get clean; sudo -n rm -rf /var/lib/apt/lists/* /usr/share/doc/* ; sudo du -sh --exclude=/proc --exclude=/sys --exclude=/dev / 2>/dev/null | tail -1`);

const tSnap = Date.now();
const snap = await box.snapshot({ name: `paper-explainer-base-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}` });
report.snapshot = { id: snap.id, seconds: secs(tSnap), sizeGB: +(snap.size_bytes / 1e9).toFixed(2) };
report.totalSeconds = secs(t0);
if (!process.env.KEEP_BOX) await box.delete();

const envPath = path.join(ROOT, ".env");
const env = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8").split("\n").filter((l) => l && !l.startsWith("BASE_SNAPSHOT_ID=")) : [];
fs.writeFileSync(envPath, [...env, `BASE_SNAPSHOT_ID=${snap.id}`].join("\n") + "\n");
fs.writeFileSync(path.join(ROOT, "results", "base-build.json"), JSON.stringify(report, null, 2));
console.log("\n", JSON.stringify(report, null, 2), `\nBASE_SNAPSHOT_ID=${snap.id} written to .env`);

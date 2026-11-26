/**
 * Deploy the web app to a keep-alive box and print its public URL.
 *   npx tsx --env-file=.env scripts/deploy.ts            # first deploy (creates the box)
 *   WEB_BOX_ID=<id> npx tsx --env-file=.env scripts/deploy.ts   # redeploy to the same box (same URL)
 */
import { Box } from "@upstash/box";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const APP = "/workspace/home/app";
const PORT = 3000;
// Each deploy is built in its own release folder and switched in with a symlink, so the running
// server never reads a half-written build. The log is appended to, so errors survive a redeploy.
const RELEASE = `${APP}/releases/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
const START = `cd ${APP}/current && (pkill -f '^next-server' || true) && sleep 1 && setsid nohup npx next start -p ${PORT} >> ${APP}/server.log 2>&1 < /dev/null &`;

const tar = path.join(os.tmpdir(), `paper-explainer-${Date.now()}.tgz`);
execFileSync("tar", ["-czf", tar, "--exclude=node_modules", "--exclude=.next", "--exclude=results", "--exclude=.env", "--exclude=.git", "--exclude=tsconfig.tsbuildinfo", "-C", ROOT, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });

const reuse = process.env.WEB_BOX_ID;
const box = reuse
  ? await Box.get(reuse)
  : await Box.create({ runtime: "node", size: "medium", keepAlive: true, name: "paper-explainer-web", labels: ["pe-web"], initCommand: START });
console.log("box", box.id);

// The app in the box needs the same secrets as local dev, the Box API key when it comes from the
// shell rather than .env, and its own public URL so QStash can deliver render requests to it.
const publicUrl = (await box.getPublicURL(PORT)).url;
const localEnv = fs.readFileSync(path.join(ROOT, ".env"), "utf8").trimEnd();
const extra = [
  /^UPSTASH_BOX_API_KEY=/m.test(localEnv) ? "" : `UPSTASH_BOX_API_KEY=${process.env.UPSTASH_BOX_API_KEY}`,
  /^APP_URL=/m.test(localEnv) ? "" : `APP_URL=${publicUrl}`,
].filter(Boolean);
const envFile = path.join(os.tmpdir(), `paper-explainer-${Date.now()}.env`);
fs.writeFileSync(envFile, [localEnv, ...extra].join("\n") + "\n", { mode: 0o600 });

const sh = async (label: string, cmd: string) => {
  const t0 = Date.now();
  const s = await box.exec.stream(cmd);
  let code = -1, out = "";
  for await (const c of s) if (c.type === "output") out += c.data; else if (c.type === "exit") code = c.exitCode;
  console.log(`-- ${label} (${((Date.now() - t0) / 1000).toFixed(0)}s, exit ${code})\n${out.trim().split("\n").slice(-8).join("\n")}`);
  if (code !== 0) throw new Error(`${label} failed`);
};

try {
  await sh("prepare", `mkdir -p ${RELEASE} && node --version`);
  await box.files.upload([{ path: tar, destination: `${APP}/app.tgz` }, { path: envFile, destination: `${RELEASE}/.env` }]);
  await sh("unpack", `cd ${RELEASE} && tar -xzf ${APP}/app.tgz && rm ${APP}/app.tgz && chmod 600 .env && ls`);
  await sh("install", `bash -o pipefail -c 'cd ${RELEASE} && npm ci --no-audit --no-fund 2>&1 | tail -3'`);
  await sh("build", `bash -o pipefail -c 'cd ${RELEASE} && npx next build 2>&1 | tail -14'`);
  // Switch over, then drop everything but the new release (including the pre-release layout).
  await sh("switch", `cd ${APP} && ln -sfn ${RELEASE} current && find . -mindepth 1 -maxdepth 1 ! -name releases ! -name current ! -name server.log -exec rm -rf {} + && find releases -mindepth 1 -maxdepth 1 ! -path releases/${RELEASE.split("/").pop()} -exec rm -rf {} + && ls`);
  await box.setInitCommand(START);
  await sh("start", `${START} sleep 6; curl -s -o /dev/null -w 'local http %{http_code}\\n' localhost:${PORT}/; tail -3 ${APP}/server.log`);
  console.log("\nPUBLIC_URL", publicUrl, "\nWEB_BOX_ID", box.id);
} finally {
  fs.rmSync(tar, { force: true });
  fs.rmSync(envFile, { force: true });
}

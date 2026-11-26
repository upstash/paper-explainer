/**
 * Run the whole pipeline for one paper from the terminal (no web server needed).
 *   npx tsx --env-file=.env scripts/run-job.ts 1706.03762 [--force]
 */
import { parseArxivInput, resolvePaper } from "../lib/arxiv";
import { createJob, run } from "../lib/jobs";
import { getJob } from "../lib/store";
import { boxesRunning, computeSeconds } from "../lib/types";

const args = process.argv.slice(2);
const parsed = parseArxivInput(args.find((a) => !a.startsWith("--")) ?? "");
if (!parsed) throw new Error("usage: run-job.ts <arxiv id or url> [--force]");
const paper = await resolvePaper(parsed.id, parsed.version);
if (!paper) throw new Error("paper not found on arXiv");
console.log(`${paper.title} (arXiv:${paper.id}v${paper.version})`);

const created = await createJob(paper, { force: args.includes("--force"), inProcess: true });
if (created.kind === "busy") throw new Error("all job slots are in use");
const res = { jobId: created.kind === "created" ? created.job.id : created.jobId };
console.log(created.kind, res.jobId);
const running = created.kind === "created" ? run(created.job) : Promise.resolve();

const seen = new Map<string, number>();
let lastLine = "";
for (;;) {
  const job = await getJob(res.jobId);
  if (!job) throw new Error("job disappeared");
  const print = (who: string, feed: { t: number; text: string }[]) => {
    for (const item of feed.slice(seen.get(who) ?? 0)) console.log(`${(item.t / 1000).toFixed(0).padStart(4)}s  ${who.padEnd(9)} ${item.text}`);
    seen.set(who, feed.length);
  };
  print("director", job.directorFeed);
  for (const s of job.scenes) print(`scene ${s.id}`, s.feed);
  const line = `[${job.status}] boxes ${boxesRunning(job)} | compute ${computeSeconds(job)}s | $${job.costUsd.toFixed(2)} | ${job.scenes.map((s) => `${s.id}:${s.status}`).join(" ")}`;
  if (line !== lastLine) console.log(line), (lastLine = line);
  if (job.status === "done" || job.status === "failed") {
    console.log(JSON.stringify({ status: job.status, error: job.error, videoUrl: job.videoUrl, posterUrl: job.posterUrl, durationSeconds: job.durationSeconds, elapsedSeconds: job.endedAt && job.startedAt ? (job.endedAt - job.startedAt) / 1000 : null, computeSeconds: computeSeconds(job), costUsd: job.costUsd, tokens: job.tokens, scenes: job.scenes.map((s) => ({ id: s.id, status: s.status, drafts: s.drafts, seconds: s.endedAt && s.startedAt ? (s.endedAt - s.startedAt) / 1000 : null, dur: s.durationSeconds, cost: s.costUsd, note: s.note, video: s.videoUrl })) }, null, 2));
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}
await running; // let cleanup finish
process.exit(0);

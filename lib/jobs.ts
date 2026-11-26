import "./server-only-guard";
import { Client } from "@upstash/qstash";
import { randomBytes } from "node:crypto";
import { assertConfigured, config } from "./config";
import { runJob } from "./pipeline";
import { claim, getJob, keys, paperKey, redis, reserve, saveJob, unclaim } from "./store";
import type { Job, PaperMeta } from "./types";

/**
 * Starting and limiting jobs. Two modes:
 *
 * - With QStash (`QSTASH_TOKEN` and a public `APP_URL`): a new job is published to `/api/jobs/run`
 *   under a flow-control key, so QStash is the queue and enforces `maxConcurrentJobs`. The render
 *   runs in its own invocation, independent of the visitor's request. This is the mode for Vercel.
 * - Without it (local dev, a single long-lived server): the caller runs the job in-process, and
 *   the concurrency cap is a set of slots in Redis. There is no queue; at capacity the answer is "busy".
 */
export const usesQStash = () => !!process.env.QSTASH_TOKEN && !!config.appUrl;

const QUEUED_TTL_MS = 30 * 60_000;
export const BUSY_MESSAGE = "There is too much demand right now. Please try again in a few minutes.";
const newId = () => randomBytes(8).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").padEnd(10, "0").slice(0, 10);

export type Existing = { kind: "cached" | "inflight"; jobId: string };
export type Created = Existing | { kind: "created"; job: Job } | { kind: "busy" };

/** A job whose runner died (deploy, crash, function timeout) stops heartbeating; a queued one can only get too old. */
export const isStale = (job: Job) => {
  if (job.status === "done" || job.status === "failed") return false;
  return Date.now() - job.heartbeatAt > (job.status === "queued" ? QUEUED_TTL_MS : 45_000);
};

const isLive = (job: Job | null): job is Job => !!job && job.status !== "done" && job.status !== "failed" && !isStale(job);

/** A finished video or a running job for this exact paper version, if there is one. Costs nothing to return. */
export async function findExisting(paper: PaperMeta, opts: { force?: boolean } = {}): Promise<Existing | null> {
  const key = paperKey(paper);
  if (!opts.force) {
    const done = await redis.get<string>(keys.video(key));
    const job = done ? await getJob(done) : null;
    if (job?.status === "done" && job.videoUrl) return { kind: "cached", jobId: job.id };
  }
  const running = await redis.get<string>(keys.inflight(key));
  if (running && isLive(await getJob(running))) return { kind: "inflight", jobId: running };
  return null;
}

/** Give back a job's place in the queue and its concurrency slot. */
export const release = (jobId: string) => Promise.all([redis.zrem(keys.waiting, jobId), redis.zrem(keys.running, jobId)]);

/** Reuse the video or running job for a paper, or create a new job. The caller starts it with `dispatch` or `run`. */
export async function createJob(paper: PaperMeta, opts: { force?: boolean; inProcess?: boolean } = {}): Promise<Created> {
  assertConfigured();
  const existing = await findExisting(paper, opts);
  if (existing) return existing;
  const claimKey = keys.inflight(paperKey(paper));
  const id = newId();

  const now = Date.now();
  const job: Job = {
    id, rev: 0, status: "queued", paper, createdAt: now, heartbeatAt: now,
    step: "Waiting to start", scenes: [], boxes: [], directorFeed: [], costUsd: 0, tokens: 0,
  };
  // Once this job holds the claim, another visitor may already have been pointed at it, so a job
  // that is then refused for lack of capacity is closed as failed, never deleted: its page keeps working.
  const refuse = async () => {
    await abandon(job, BUSY_MESSAGE);
    return { kind: "busy" } as const;
  };

  // One job per paper version. The job record is written first and the claim is atomic, so two
  // visitors submitting the same new paper at the same moment end up on the same job: the loser
  // finds the winner's record behind the claim. A claim left by a dead job is taken over.
  await saveJob(job);
  for (let attempt = 0; !(await claim(claimKey, id, 3600)); attempt++) {
    if (attempt >= 3) {
      await redis.del(keys.job(id)); // never claimed, so nobody else has seen this id
      return { kind: "busy" };
    }
    const holder = await redis.get<string>(claimKey);
    if (!holder) continue; // released in between: try again
    const held = await getJob(holder);
    const finished = !opts.force && held?.status === "done" && !!held.videoUrl; // it finished while we were asking
    if (finished || isLive(held)) {
      await redis.del(keys.job(id));
      return { kind: finished ? "cached" : "inflight", jobId: holder };
    }
    // This exact holder is dead (failed, stale or gone). Remove its claim and nobody else's: if a
    // new job has taken the claim meanwhile, the compare-and-delete does nothing and we meet it next round.
    await unclaim(claimKey, holder);
  }

  // The claim is held from here on, so every way out that does not start the job must close it,
  // including Redis failing mid-reservation: otherwise the next visitor would be attached to a job
  // that nobody is going to run.
  let reserved: boolean;
  try {
    reserved = usesQStash() && !opts.inProcess
      ? await reserve(keys.waiting, id, config.maxQueue, QUEUED_TTL_MS)
      : await reserve(keys.running, id, config.maxConcurrentJobs, config.jobTimeoutMs + 60_000);
  } catch (error) {
    await abandon(job, "The render could not be started.");
    throw error;
  }
  if (!reserved) return refuse();
  return { kind: "created", job };
}

/** Close out a job that could not be started, so the paper can be submitted again right away. */
export async function abandon(job: Job, reason: string) {
  job.status = "failed";
  job.error = job.step = reason;
  job.endedAt = Date.now();
  await Promise.allSettled([saveJob(job), release(job.id), unclaim(keys.inflight(paperKey(job.paper)), job.id)]);
}

/**
 * Hand a new job to QStash. Returns false when QStash is not configured, in which case the caller
 * runs the job itself (`run`).
 */
export async function dispatch(job: Job): Promise<boolean> {
  if (!usesQStash()) return false;
  await new Client({ token: process.env.QSTASH_TOKEN!, baseUrl: process.env.QSTASH_URL }).publishJSON({
    url: `${config.appUrl}/api/jobs/run`,
    body: { jobId: job.id },
    retries: 0, // a failed render is reported to the visitor, who can retry; never render twice
    timeout: Math.ceil(config.jobTimeoutMs / 1000) + 120,
    flowControl: { key: "paper-explainer-render", parallelism: config.maxConcurrentJobs },
  });
  return true;
}

/** Run a job to the end. Never throws: failures are recorded on the job. */
export async function run(job: Job): Promise<void> {
  // One runner per job, decided atomically: a repeated or overlapping delivery of the same job stops here.
  if (!(await claim(keys.runner(job.id), "1", Math.ceil(config.jobTimeoutMs / 1000) + 300))) return;
  try {
    await redis.zrem(keys.waiting, job.id);
    await runJob(job);
  } catch (error) {
    console.error("runJob crashed", job.id, error);
  } finally {
    await release(job.id).catch(() => {});
  }
}

import { Ratelimit } from "@upstash/ratelimit";
import { after, NextResponse } from "next/server";
import { parseArxivInput, resolvePaper } from "@/lib/arxiv";
import { config } from "@/lib/config";
import { abandon, BUSY_MESSAGE, createJob, dispatch, findExisting, run } from "@/lib/jobs";
import { getJob, redis } from "@/lib/store";
import { identify } from "@/lib/visitor";

export const dynamic = "force-dynamic";
// Without QStash a new job renders after the response is sent, inside this same invocation (about
// three minutes, eight at most). 800s is the Vercel Pro limit; a long-lived Node server ignores it.
export const maxDuration = 800;

// Lookups (cached videos, arXiv metadata) are cheap but not free. New renders cost about $1 each:
// every visitor gets a daily allowance, and a global hourly cap bounds the spend whatever happens.
const lookupLimit = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, "1 m"), prefix: "pe:rl:lookup" });
const globalLimit = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(config.videosPerHour, "1 h"), prefix: "pe:rl:global" });

/** Jobs this visitor has started today that did not fail. A failed render does not use up the allowance. */
async function used(usedKey: string) {
  const ids = await redis.smembers(usedKey);
  const jobs = await Promise.all(ids.map((id) => getJob(id)));
  const failed = ids.filter((_, i) => !jobs[i] || jobs[i]!.status === "failed");
  if (failed.length) await redis.srem(usedKey, ...failed);
  return ids.length - failed.length;
}

export async function POST(req: Request) {
  const visitor = identify(req);
  const send = (body: object, status = 200) => {
    const res = NextResponse.json(body, { status });
    if (visitor.setCookie) res.headers.set("Set-Cookie", visitor.setCookie);
    return res;
  };
  const fail = (status: number, error: string, extra: object = {}) => send({ error, ...extra }, status);

  if (!(await lookupLimit.limit(visitor.key)).success) return fail(429, "Too many requests. Give it a minute.");

  const body = (await req.json().catch(() => null)) as { url?: unknown } | null;
  const parsed = typeof body?.url === "string" ? parseArxivInput(body.url) : null;
  if (!parsed) return fail(400, "Paste an arXiv link or id, for example arxiv.org/abs/1706.03762.");

  let paper;
  try {
    paper = await resolvePaper(parsed.id, parsed.version);
  } catch {
    return fail(502, "arXiv did not answer. Try again in a moment.");
  }
  if (!paper) return fail(404, "arXiv has no paper with that id.");

  // Existing videos and running jobs are returned to everyone, even with the kill switch on.
  const existing = await findExisting(paper);
  if (existing) return send({ jobId: existing.jobId, cached: existing.kind === "cached" });

  if (config.killSwitch()) return fail(503, "New videos are paused right now. The examples still work.");

  const usedKey = `pe:used:${visitor.key}:${new Date().toISOString().slice(0, 10)}`; // resets at midnight UTC
  const lockKey = `pe:usedlock:${visitor.key}`;
  // One submission at a time per visitor, so two fast clicks cannot both pass the allowance check.
  if (!(await redis.set(lockKey, 1, { nx: true, ex: 20 }))) return fail(429, "Your video is already being set up.");
  try {
    const perDay = config.videosPerVisitorPerDay;
    if ((await used(usedKey)) >= perDay) {
      return fail(429, `This is a demo, so each visitor can create ${perDay === 1 ? "one video" : `${perDay} videos`} a day.`, { code: "limit" });
    }
    if (!(await globalLimit.limit("all")).success) {
      return fail(429, BUSY_MESSAGE);
    }
    const created = await createJob(paper);
    if (created.kind === "busy") return fail(503, BUSY_MESSAGE);
    if (created.kind !== "created") return send({ jobId: created.jobId, cached: created.kind === "cached" });
    const { job } = created;
    try {
      if (!(await dispatch(job))) after(() => run(job));
    } catch (error) {
      console.error("dispatch failed", job.id, error);
      await abandon(job, "The render could not be started.");
      return fail(503, "We could not start your video. Please try again.");
    }
    await redis.sadd(usedKey, job.id);
    await redis.expire(usedKey, 2 * 86400);
    return send({ jobId: job.id, cached: false });
  } finally {
    await redis.del(lockKey);
  }
}

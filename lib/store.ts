import "./server-only-guard";
import { Redis } from "@upstash/redis";
import type { GalleryItem, Job } from "./types";

export const redis = Redis.fromEnv();

const DAY = 86400;
export const keys = {
  job: (id: string) => `pe:job:${id}`,
  video: (paper: string) => `pe:video:${paper}`, // paper = "<id>v<version>" -> jobId of the finished video
  inflight: (paper: string) => `pe:inflight:${paper}`,
  running: "pe:running", // zset jobId by start time: the concurrency slots in use
  runner: (jobId: string) => `pe:runner:${jobId}`, // set once by whichever invocation runs the job
  waiting: "pe:waiting", // zset jobId by creation time: jobs queued in QStash
  gallery: "pe:gallery", // zset jobId by finishedAt
  galleryItem: (jobId: string) => `pe:gallery:${jobId}`,
  searchDoc: (jobId: string) => `pe:search:${jobId}`, // what Redis Search indexes for the catalog
};
export const paperKey = (p: { id: string; version: number }) => `${p.id}v${p.version}`;

/** Take `key` for `owner` unless someone holds it. Atomic. */
export const claim = async (key: string, owner: string, ttlSeconds: number) => (await redis.set(key, owner, { nx: true, ex: ttlSeconds })) === "OK";

/** Give `key` back, but only if `owner` still holds it (a later job may have taken it over). Atomic. */
export const unclaim = (key: string, owner: string) =>
  redis.eval(`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0`, [key], [owner]);

/**
 * Reserve one of `limit` places in a sorted set scored by time. Places older than `ttlMs` belong
 * to runners that died and are dropped first. Check and insert happen in one script, so the limit holds
 * under concurrent callers.
 */
export async function reserve(key: string, member: string, limit: number, ttlMs: number): Promise<boolean> {
  const now = Date.now();
  const taken = await redis.eval(
    `redis.call("zremrangebyscore", KEYS[1], 0, ARGV[1])
     if redis.call("zcard", KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
     redis.call("zadd", KEYS[1], ARGV[3], ARGV[4])
     return 1`,
    [key],
    [String(now - ttlMs), String(limit), String(now), member],
  );
  return taken === 1;
}

export async function getJob(id: string): Promise<Job | null> {
  if (!/^[a-z0-9]{6,24}$/.test(id)) return null;
  return (await redis.get<Job>(keys.job(id))) ?? null;
}

export async function saveJob(job: Job) {
  job.rev += 1;
  job.heartbeatAt = Date.now();
  // Finished jobs back the gallery, so they are kept; failed and running ones expire.
  await redis.set(keys.job(job.id), job, job.status === "done" ? {} : { ex: 7 * DAY });
}

export async function addToGallery(item: GalleryItem) {
  await redis.set(keys.galleryItem(item.jobId), item);
  await redis.zadd(keys.gallery, { score: item.finishedAt, member: item.jobId });
}

export async function getGalleryItems(jobIds: string[]): Promise<GalleryItem[]> {
  if (!jobIds.length) return [];
  const items = await redis.mget<(GalleryItem | null)[]>(...jobIds.map(keys.galleryItem));
  return items.filter((x): x is GalleryItem => !!x);
}

/** Finished videos, newest first. */
export async function listGallery(limit = 24): Promise<GalleryItem[]> {
  return getGalleryItems(await redis.zrange<string[]>(keys.gallery, 0, limit - 1, { rev: true }));
}

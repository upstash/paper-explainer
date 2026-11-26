import "./server-only-guard";

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const config = {
  baseSnapshotId: process.env.BASE_SNAPSHOT_ID ?? "",
  /** Vercel AI Gateway key. The in-box agent (Claude Code harness) calls its model through the gateway. */
  aiGatewayKey: process.env.AI_GATEWAY_API_KEY ?? "",
  storyboardModel: process.env.STORYBOARD_MODEL ?? "vercel/anthropic/claude-sonnet-5.5",
  sceneModel: process.env.SCENE_MODEL ?? "vercel/anthropic/claude-sonnet-5.5",
  boxSize: (process.env.BOX_SIZE ?? "large") as "small" | "medium" | "large",

  /** Scene boxes started while the paper is still being read; spares are deleted. */
  prewarmBoxes: num("PREWARM_BOXES", 6),
  maxScenes: 6,
  minScenes: 4,

  // Guardrails
  killSwitch: () => process.env.DISABLE_NEW_JOBS === "1",
  maxConcurrentJobs: num("MAX_CONCURRENT_JOBS", 10),
  /** Jobs that may wait for a slot (QStash mode only). */
  maxQueue: num("MAX_QUEUE", 20),
  /** New videos one visitor (public IP) may create per day (UTC). Failed renders do not count. */
  videosPerVisitorPerDay: num("VIDEOS_PER_VISITOR_PER_DAY", 1),
  /** New videos per hour across all visitors: a spend ceiling (about $0.90 each), set above what the slots can render. */
  videosPerHour: num("VIDEOS_PER_HOUR", 250),
  /** Shown in the limit message so visitors can run their own copy. */
  repoUrl: process.env.REPO_URL ?? "",
  sceneTimeoutMs: num("SCENE_TIMEOUT_SECONDS", 240) * 1000,
  sceneMaxTurns: num("SCENE_MAX_TURNS", 40),
  sceneMaxUsd: num("SCENE_MAX_USD", 0.6),
  storyboardTimeoutMs: num("STORYBOARD_TIMEOUT_SECONDS", 240) * 1000,
  jobTimeoutMs: num("JOB_TIMEOUT_SECONDS", 480) * 1000,
  jobMaxTokens: num("JOB_MAX_TOKENS", 4_000_000),

  /** Public origin of this app, where QStash delivers render requests. On Vercel it defaults to the production domain. */
  appUrl: (process.env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "")).replace(/\/$/, ""),

  blobHost: process.env.BLOB_PUBLIC_HOST ?? "",
};

export function assertConfigured() {
  const missing = [
    ["BASE_SNAPSHOT_ID", config.baseSnapshotId],
    ["AI_GATEWAY_API_KEY", config.aiGatewayKey],
    ["UPSTASH_BOX_API_KEY", process.env.UPSTASH_BOX_API_KEY],
    ["UPSTASH_REDIS_REST_URL", process.env.UPSTASH_REDIS_REST_URL],
    ["UPSTASH_BLOB_TOKEN", process.env.UPSTASH_BLOB_TOKEN],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`Missing env vars: ${missing.join(", ")}`);
}

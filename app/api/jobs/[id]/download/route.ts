import { Bucket } from "@upstash/blob";
import { Ratelimit } from "@upstash/ratelimit";
import { getJob, redis } from "@/lib/store";
import type { Job } from "@/lib/types";
import { identify } from "@/lib/visitor";

export const dynamic = "force-dynamic";

const limit = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(20, "1 m"), prefix: "pe:rl:download" });

/** "Attention Is All You Need (arXiv 1706.03762).mp4": readable, and safe on every file system. */
function fileName(job: Job) {
  const title = job.paper.title.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return `${title || "Paper explainer"} (arXiv ${job.paper.id.replace("/", "-")}).mp4`;
}

/**
 * Save the video as a file. A plain link to the video would open it in a tab (browsers ignore
 * `download` on cross-origin links), so this redirects to a short-lived signed Blob URL that carries
 * an attachment header: the bytes go from storage straight to the browser, not through this server.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await limit.limit(identify(req).key)).success) {
    return new Response("Too many downloads. Give it a minute.", { status: 429, headers: { "Retry-After": "60" } });
  }
  const job = await getJob((await params).id);
  if (!job?.videoUrl) return new Response("Not found", { status: 404 });
  const name = fileName(job);

  try {
    const path = decodeURIComponent(new URL(job.videoUrl).pathname.slice(1));
    const signed = await Bucket.fromEnv().signedReadUrl(path, { expiresIn: "5m", downloadAs: name });
    return new Response(null, { status: 302, headers: { Location: signed.url, "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("signed download failed, streaming instead", job.id, error);
  }

  // Fallback: stream the file through this server.
  const upstream = await fetch(job.videoUrl).catch(() => null);
  if (!upstream?.ok || !upstream.body) return new Response("The video is unavailable right now. Please try again.", { status: 502 });
  const length = upstream.headers.get("content-length");
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
      ...(length ? { "Content-Length": length } : {}),
    },
  });
}

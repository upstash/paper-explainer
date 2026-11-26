import { Ratelimit } from "@upstash/ratelimit";
import { NextResponse } from "next/server";
import { searchVideos } from "@/lib/search";
import { listGallery, redis } from "@/lib/store";
import { identify } from "@/lib/visitor";

export const dynamic = "force-dynamic";

// Search-as-you-type sends a request per pause in typing; this is generous for a person and tight for a script.
const limit = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(120, "1 m"), prefix: "pe:rl:search" });

/** Finished videos, newest first; `?q=` searches them instead (Upstash Redis Search). */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const query = params.get("q")?.trim().slice(0, 200);
  const max = Math.min(Math.max(Number(params.get("limit")) || 24, 1), 200);
  if (query && !(await limit.limit(identify(req).key)).success) {
    return NextResponse.json({ error: "Too many searches. Give it a minute." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  return NextResponse.json({ items: query ? await searchVideos(query, max) : await listGallery(max) });
}

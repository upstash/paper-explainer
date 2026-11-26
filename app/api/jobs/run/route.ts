import { Receiver } from "@upstash/qstash";
import { NextResponse } from "next/server";
import { run } from "@/lib/jobs";
import { getJob } from "@/lib/store";

export const dynamic = "force-dynamic";
// The render runs inside this invocation: about three minutes, eight at most. 800s is the Vercel Pro limit.
export const maxDuration = 800;

/**
 * Called by QStash to render one queued job. The response is only sent when the job has ended,
 * which is what lets QStash flow control cap the number of concurrent renders.
 */
export async function POST(req: Request) {
  const { QSTASH_CURRENT_SIGNING_KEY: currentSigningKey, QSTASH_NEXT_SIGNING_KEY: nextSigningKey } = process.env;
  if (!currentSigningKey || !nextSigningKey) return NextResponse.json({ error: "QStash is not configured" }, { status: 404 });

  const body = await req.text();
  const signature = req.headers.get("upstash-signature") ?? "";
  const valid = await new Receiver({ currentSigningKey, nextSigningKey }).verify({ signature, body }).catch(() => false);
  if (!valid) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  const { jobId } = JSON.parse(body) as { jobId?: string };
  const job = jobId ? await getJob(jobId) : null;
  // Only a job that has not started yet is run; `run` also takes an atomic per-job lock, so two
  // overlapping deliveries cannot both render it.
  if (!job || job.status !== "queued") return NextResponse.json({ skipped: true });
  await run(job);
  return NextResponse.json({ ok: true });
}

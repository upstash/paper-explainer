import "./server-only-guard";
import { isStale, release } from "./jobs";
import { getJob, saveJob } from "./store";
import type { Job } from "./types";

/** Job as the browser should see it: a run whose runner died is closed out as failed. */
export async function viewJob(id: string): Promise<Job | null> {
  const job = await getJob(id);
  if (!job) return null;
  if (isStale(job)) {
    job.status = "failed";
    job.error = job.step = "This run was interrupted. Please try again.";
    job.endedAt = job.heartbeatAt;
    for (const b of job.boxes) b.endedAt ??= job.heartbeatAt;
    for (const s of job.scenes) if (!["done", "fallback", "failed"].includes(s.status)) s.status = "failed";
    await saveJob(job);
    await release(job.id);
  }
  return job;
}

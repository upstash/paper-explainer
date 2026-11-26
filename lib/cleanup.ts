import "./server-only-guard";
import { Box } from "@upstash/box";
import { isStale } from "./jobs";
import { getJob } from "./store";

/**
 * Delete render boxes left behind by a run that died before it could clean up.
 * Boxes of a job that is still heartbeating are kept unless `force` is set.
 */
export async function cleanupBoxes({ force = false } = {}) {
  const boxes = await Box.list({ label: "paper-explainer" });
  const doomed: string[] = [];
  for (const box of boxes) {
    const jobId = box.name?.match(/^pe-([a-z0-9]+)-/)?.[1];
    const job = jobId ? await getJob(jobId) : null;
    const live = !!job && job.status !== "done" && job.status !== "failed" && !isStale(job);
    if (force || !live) doomed.push(box.id);
  }
  if (doomed.length) await Box.delete({ boxIds: doomed });
  return { deleted: doomed.length, kept: boxes.length - doomed.length };
}

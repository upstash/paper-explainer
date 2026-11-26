/**
 * Rewrite the Redis Search documents for the finished videos stored in Redis.
 *   npx tsx --env-file=.env scripts/reindex.ts
 */
import { indexVideo, searchVideos, waitForIndex } from "../lib/search";
import { getJob, listGallery } from "../lib/store";

const videos = await listGallery(1000);
for (const video of videos) {
  const job = await getJob(video.jobId);
  if (!job) continue;
  await indexVideo(job);
  console.log("indexed", job.id, job.paper.title);
}
await waitForIndex();
const query = process.argv[2];
if (query) console.log(`"${query}" ->`, (await searchVideos(query)).map((video) => video.title));

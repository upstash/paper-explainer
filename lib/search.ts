import "./server-only-guard";
import { s } from "@upstash/redis";
import { getGalleryItems, keys, redis } from "./store";
import type { GalleryItem, Job } from "./types";

/**
 * Catalog search on Upstash Redis Search. Each finished video gets a small search document under
 * `pe:search:<jobId>`; the index follows that prefix, so writing the document is all it takes.
 */
const schema = s.object({
  title: s.string(),
  // Unstemmed copy of the title: fuzzy matching compares whole words, not stems.
  titleWords: s.string().noStem().from("title"),
  authors: s.string().noStem(),
  summary: s.string(),
  abstract: s.string(),
});

const INDEX = "pe-videos";

let ready: Promise<unknown> | undefined;
/** Create the index on first use (a no-op when it already exists). */
function videoIndex() {
  ready ??= redis.search
    .createIndex({ name: INDEX, prefix: keys.searchDoc(""), dataType: "string", language: "english", existsOk: true, schema })
    .catch((error) => {
      ready = undefined;
      throw error;
    });
  return ready.then(() => redis.search.index({ name: INDEX, schema }));
}

/** Make a finished video searchable. */
export async function indexVideo(job: Pick<Job, "id" | "paper" | "storyboard">) {
  await videoIndex();
  await redis.set(keys.searchDoc(job.id), {
    title: job.paper.title,
    authors: job.paper.authors.slice(0, 12).join(", "),
    summary: job.storyboard?.core_idea ?? "",
    abstract: job.paper.abstract.slice(0, 2000),
  });
}

/** Block until pending writes are searchable. Only needed by scripts that query right after writing. */
export const waitForIndex = async () => (await videoIndex()).waitIndexing();

/**
 * Finished videos matching a query, best match first. Built for search-as-you-type:
 * every word must match somewhere ($smart also matches a word that is still being typed, by prefix),
 * a match in the title counts most, and longer words tolerate one typo.
 */
export async function searchVideos(query: string, limit = 24): Promise<GalleryItem[]> {
  const words = query.split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const index = await videoIndex();
  const hits = await index.query({
    filter: {
      $must: words.map((word) => ({
        $should: [
          { title: { $smart: word }, $boost: 5 },
          { authors: { $smart: word }, $boost: 3 },
          { summary: { $smart: word }, $boost: 2 },
          { abstract: { $smart: word } },
          ...(word.length >= 5 ? [{ titleWords: { $fuzzy: { value: word, distance: 1 } } }] : []),
        ],
      })),
      // The whole phrase in the title ranks above scattered word matches.
      $should: [{ title: { $smart: query }, $boost: 10 }],
    },
    select: {},
    limit,
  });
  return getGalleryItems(hits.map((hit) => hit.key.slice(keys.searchDoc("").length)));
}

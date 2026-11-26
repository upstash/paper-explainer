import "./server-only-guard";
import { Bucket } from "@upstash/blob";
import { Agent, Box, type NetworkPolicy, type StreamRun } from "@upstash/box";
import { config } from "./config";
import { JOB_DIR, scenePrompt, storyboardPrompt, storyboardSchema } from "./prompts";
import { indexVideo } from "./search";
import { addToGallery, keys, paperKey, redis, saveJob, unclaim } from "./store";
import { computeSeconds, type FeedItem, type Job, type SceneState, type Storyboard } from "./types";

type AgentBox = Box<Agent.ClaudeCode>;

const OUT = `${JOB_DIR}/out`;
const CHUNK = 4 * 1024 * 1024;
const FEED_MAX = 40;

let _bucket: Bucket | undefined;
const bucket = () => (_bucket ??= Bucket.fromEnv());

class JobAbort extends Error {}

/** Read a file out of a box in bounded chunks (files.read caps a ranged read at 8 MiB). */
async function pullFile(box: Box, path: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (let offset = 0; ; offset += CHUNK) {
    const part = Buffer.from(await box.files.read(path, { encoding: "base64", offset, length: CHUNK }), "base64");
    parts.push(part);
    if (part.length < CHUNK) break;
  }
  return Buffer.concat(parts);
}

async function sh(box: Box, command: string) {
  const run = await box.exec.command(command);
  return { ok: run.exitCode === 0, out: run.result ?? "" };
}

/**
 * Run a command and keep only the last `lines` lines of its output. Unlike `command | tail`, the
 * exit status is the command's own, so a failed step is seen as a failure.
 */
const shTail = (box: Box, command: string, lines: number) =>
  sh(box, `out=$( { ${command}; } 2>&1 ); code=$?; printf '%s\\n' "$out" | tail -${lines}; exit $code`);

/** Core-seconds of CPU a box has used since it started, read from its cgroup. Best effort: never delays a shutdown for long. */
async function cpuSeconds(box: Box): Promise<number | undefined> {
  const read = sh(box, "grep -m1 usage_usec /sys/fs/cgroup/cpu.stat").then((r) => {
    const usec = Number(r.out.trim().split(/\s+/)[1]);
    return r.ok && Number.isFinite(usec) ? Math.round(usec / 1e5) / 10 : undefined;
  });
  const giveUp = new Promise<undefined>((resolve) => setTimeout(resolve, 5000));
  return Promise.race([read, giveUp]).catch(() => undefined);
}

/** Wait for all of `work` to settle, but no longer than `ms`. */
const settled = (work: Promise<unknown>[], ms: number) =>
  Promise.race([Promise.allSettled(work), new Promise((resolve) => setTimeout(resolve, ms))]);

const oneLine = (s: string, max = 150) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};

function describeTool(name: string, input: Record<string, unknown>): string {
  const file = String(input.file_path ?? input.path ?? "").replace("/workspace/home/", "");
  if (name === "Bash") {
    const cmd = String(input.command ?? "");
    const heredoc = cmd.match(/cat\s*>+\s*(\S+)\s*<</);
    return heredoc ? `write ${heredoc[1].replace("/workspace/home/", "")}` : `$ ${oneLine(cmd)}`;
  }
  if (name === "Read") return `read ${file}`;
  if (name === "Write") return `write ${file}`;
  if (name === "Edit" || name === "MultiEdit") return `edit ${file}`;
  if (name === "StructuredOutput") return "return storyboard";
  return oneLine(`${name} ${JSON.stringify(input)}`);
}

export async function runJob(job: Job): Promise<void> {
  const t0 = Date.now();
  const deadline = t0 + config.jobTimeoutMs;
  const paper = paperKey(job.paper);
  const boxPromises: Promise<AgentBox | null>[] = [];
  const liveBoxes = new Map<string, AgentBox>();
  const activeRuns = new Set<StreamRun<string, unknown>>();
  const stopping = new Set<Promise<void>>(); // box shutdowns in flight; the job is not over until they settle
  let aborted: string | null = null;
  let ended = false; // set when cleanup starts: no more saves are scheduled, late boxes are deleted on arrival

  // Rejects when the job is aborted (deadline, budget). Every blocking step is raced against it, so a
  // step that hangs cannot hold the job past its deadline: the pipeline unwinds and cleanup deletes
  // the boxes, which also kills whatever was still running in them.
  let rejectAbort!: (reason: JobAbort) => void;
  const aborting = new Promise<never>((_, reject) => (rejectAbort = reject));
  aborting.catch(() => {});
  const guard = <T>(work: Promise<T>): Promise<T> => Promise.race([work, aborting]);

  // ---- state: this function is the only writer; saves are coalesced --------
  let dirty = false;
  let saving: Promise<void> = Promise.resolve();
  const flush = () => {
    if (!dirty) return saving;
    dirty = false;
    saving = saving.then(() => saveJob(job)).catch((e) => console.error("saveJob failed", e));
    return saving;
  };
  const ticker = setInterval(() => {
    dirty = true; // heartbeat, and keeps counters fresh for late joiners
    void flush();
    if (!aborted && Date.now() > deadline) abort(`Stopped: the job passed its ${Math.round(config.jobTimeoutMs / 1000)}s time limit.`);
  }, 1500);
  let pending: NodeJS.Timeout | null = null;
  const touch = () => {
    if (ended) return;
    dirty = true;
    pending ??= setTimeout(() => {
      pending = null;
      void flush();
    }, 250);
  };
  const feed = (list: FeedItem[], text: string) => {
    list.push({ t: Date.now() - t0, text });
    if (list.length > FEED_MAX) list.splice(0, list.length - FEED_MAX);
    touch();
  };
  const step = (status: Job["status"], text: string) => {
    job.status = status;
    job.step = text;
    feed(job.directorFeed, text);
  };
  const check = () => {
    if (aborted) throw new JobAbort(aborted);
  };
  function abort(reason: string) {
    if (aborted) return;
    aborted = reason;
    for (const run of activeRuns) run.cancel().catch(() => {});
    rejectAbort(new JobAbort(reason));
  }
  const spend = (cost: { inputTokens: number; outputTokens: number; totalUsd: number } | undefined) => {
    if (!cost) return 0;
    job.tokens += cost.inputTokens + cost.outputTokens;
    job.costUsd = +(job.costUsd + cost.totalUsd).toFixed(4);
    touch();
    if (job.tokens > config.jobMaxTokens) abort("Stopped: the job passed its token budget.");
    return cost.totalUsd;
  };

  // ---- boxes -------------------------------------------------------------
  // Scene boxes are fully offline: everything they need is in the snapshot. (The agent's model calls
  // are routed by the platform and are not subject to the box's network policy.)
  const scenePolicy: NetworkPolicy = { mode: "deny-all" };

  const startBox = (role: string, model: string, networkPolicy: NetworkPolicy) => {
    const startedAt = Date.now();
    const p = Box.fromSnapshot<Agent.ClaudeCode>(config.baseSnapshotId, {
      size: config.boxSize,
      name: `pe-${job.id}-${role.replace(/\s+/g, "")}`,
      labels: ["paper-explainer"],
      agent: { harness: Agent.ClaudeCode, model, apiKey: config.aiGatewayKey } as never,
      networkPolicy,
    }).then(
      (box) => {
        if (ended) {
          // The job is already cleaning up: this box never joins it and is deleted on arrival.
          stopping.add(box.delete().catch((e) => console.error("late box delete failed", box.id, e)));
          return null;
        }
        liveBoxes.set(box.id, box);
        job.boxes.push({ id: box.id, role, startedAt });
        touch();
        return box;
      },
      (e) => {
        console.error(`box for ${role} failed to start`, e);
        return null;
      },
    );
    boxPromises.push(p);
    return p;
  };
  /** Delete a box. Callers may fire and forget: the shutdown is tracked and awaited before the job returns. */
  const stopBox = (box: AgentBox | null): Promise<void> => {
    if (!box || !liveBoxes.delete(box.id)) return Promise.resolve();
    const shutdown = (async () => {
      const use = job.boxes.find((b) => b.id === box.id);
      if (use) {
        use.endedAt = Date.now();
        use.cpuSeconds = await cpuSeconds(box);
      }
      touch();
      await box.delete().catch((e) => console.error("box delete failed", box.id, e));
    })();
    stopping.add(shutdown);
    return shutdown;
  };
  const setRole = (box: AgentBox, role: string) => {
    const use = job.boxes.find((b) => b.id === box.id);
    if (use) use.role = role;
  };

  try {
    job.startedAt = t0;
    step("starting", `Starting ${1 + config.prewarmBoxes} machines from a prepared snapshot`);
    // The director fetches the paper from arXiv and the scene clips from Blob, and nothing else.
    const blobHost = config.blobHost || new URL((await guard(bucket().publicUrl("x"))) ?? "https://blob.upstash.io").host;
    const directorPolicy: NetworkPolicy = { mode: "custom", allowedDomains: ["arxiv.org", "export.arxiv.org", blobHost] };
    const directorP = startBox("director", config.storyboardModel, directorPolicy);
    // Scene boxes boot while the paper is being read, so animators start the moment the storyboard lands.
    const pool = Array.from({ length: config.prewarmBoxes }, (_, i) => startBox(`spare ${i + 1}`, config.sceneModel, scenePolicy));

    const director = await guard(directorP);
    if (!director) throw new Error("Could not start a machine for this job.");
    check();

    // ---- A: ingest -------------------------------------------------------
    step("reading", `Downloading the source of arXiv:${paper}`);
    const ingest = await guard(shTail(director, `pe ingest ${job.paper.id}v${job.paper.version}`, 4));
    if (!ingest.ok) throw new Error(`Could not read the paper: ${oneLine(ingest.out, 300)}`);
    const meta = JSON.parse(ingest.out.trim().split("\n").pop()!) as { source: string; bodyChars: number };
    feed(job.directorFeed, `paper.md ready: ${meta.bodyChars.toLocaleString()} chars from ${meta.source}`);
    check();

    // ---- B: storyboard ---------------------------------------------------
    step("storyboarding", "Reading the paper and writing the storyboard");
    const sbRun = await guard(
      director.agent.run({
        prompt: storyboardPrompt(),
        responseSchema: storyboardSchema,
        timeout: config.storyboardTimeoutMs,
        maxRetries: 1,
        onToolUse: (t) => feed(job.directorFeed, describeTool(t.name, t.input)),
      }),
    );
    spend(sbRun.cost);
    const storyboard = sbRun.result as Storyboard;
    storyboard.scenes = storyboard.scenes.slice(0, config.maxScenes).map((s, i) => ({ ...s, id: i + 1 }));
    job.storyboard = storyboard;
    job.scenes = storyboard.scenes.map((s) => ({ id: s.id, title: s.title, narration: s.narration, status: "booting", drafts: 0, feed: [] }));
    step("animating", `Storyboard ready: ${storyboard.scenes.length} scenes, animated in parallel`);
    await flush();
    check();

    // Spares go away as soon as we know how many scenes there are.
    for (const spare of pool.slice(storyboard.scenes.length)) void spare.then(stopBox);

    // Title and outro cards render on the director while the scenes are animated.
    const cardsP = (async () => {
      await director.files.write({ path: `${JOB_DIR}/storyboard.json`, content: JSON.stringify(storyboard) });
      const cards = await shTail(director, "pe cards", 15);
      feed(job.directorFeed, cards.ok ? "Title and outro cards rendered" : `Cards failed: ${oneLine(cards.out, 200)}`);
      return cards.ok;
    })().catch(() => false);

    // ---- C: scenes, one box each, in parallel ------------------------------
    const runScene = async (scene: SceneState, index: number) => {
      const spec = storyboard.scenes[index];
      const box = (await (pool[index] ?? startBox(`scene ${scene.id}`, config.sceneModel, scenePolicy))) ?? (await startBox(`scene ${scene.id}`, config.sceneModel, scenePolicy));
      if (!box) {
        scene.status = "failed";
        scene.note = "machine did not start";
        touch();
        return;
      }
      try {
        check();
        setRole(box, `scene ${scene.id}`);
        scene.boxId = box.id;
        scene.startedAt = Date.now();
        scene.status = "writing";
        touch();
        await box.files.write({ path: `${JOB_DIR}/scene.json`, content: JSON.stringify(spec) });
        await box.files.write({ path: `${JOB_DIR}/storyboard.json`, content: JSON.stringify(storyboard) });

        const uploadFrame = async (name: string) => {
          const jpg = await pullFile(box, `${JOB_DIR}/frames/${name}.jpg`);
          const blob = await bucket().put(`jobs/${job.id}/s${scene.id}-${Date.now() % 1e7}.jpg`, jpg, { contentType: "image/jpeg" });
          scene.frameUrl = blob.url;
          touch();
        };

        // The agent writes, drafts, inspects frames and renders. Tool calls drive the card status.
        const frameCalls = new Set<string>();
        let finished = false;
        try {
          const stream = await box.agent.stream({
            prompt: scenePrompt(spec, storyboard, job.paper.title),
            timeout: config.sceneTimeoutMs,
            options: { maxTurns: config.sceneMaxTurns, maxBudgetUsd: config.sceneMaxUsd },
          });
          activeRuns.add(stream as StreamRun<string, unknown>);
          try {
            for await (const chunk of stream) {
              if (chunk.type === "tool-call") {
                feed(scene.feed, describeTool(chunk.toolName, chunk.input));
                const cmd = chunk.toolName === "Bash" ? String(chunk.input.command ?? "") : "";
                if (/\bpe\s+final\b/.test(cmd)) scene.status = "finalizing";
                else if (/\bpe\s+draft\b/.test(cmd)) {
                  scene.status = "rendering";
                  scene.drafts += 1;
                } else if (scene.status !== "finalizing" && (chunk.toolName === "Write" || chunk.toolName === "Edit" || /scene\.py/.test(cmd))) scene.status = "writing";
                if (/\bpe\s+frames\b/.test(cmd)) {
                  scene.status = "reviewing";
                  if (chunk.toolCallId) frameCalls.add(chunk.toolCallId);
                }
                touch();
              } else if (chunk.type === "tool-result" && chunk.toolCallId && frameCalls.delete(chunk.toolCallId)) {
                void uploadFrame("f3").catch(() => {});
              } else if (chunk.type === "finish") {
                finished = true;
              }
            }
          } finally {
            activeRuns.delete(stream as StreamRun<string, unknown>);
            scene.costUsd = spend(stream.cost);
          }
        } catch (e) {
          feed(scene.feed, `agent stopped: ${oneLine(e instanceof Error ? e.message : String(e), 120)}`);
        }
        check();

        // Guarantee an output for this slot: agent's final > our final render of its last draft > fallback scene.
        let have = (await sh(box, `test -s ${OUT}/scene.mp4`)).ok;
        if (!have && scene.drafts > 0) {
          scene.status = "finalizing";
          feed(scene.feed, finished ? "no final render found, rendering the last draft" : "time limit reached, rendering the last draft");
          have = (await shTail(box, `pe final && test -s ${OUT}/scene.mp4`, 3)).ok;
        }
        if (!have) {
          scene.note = "fallback scene";
          feed(scene.feed, "falling back to a simple title-plus-equation scene");
          have = (await shTail(box, `pe fallback && test -s ${OUT}/scene.mp4`, 3)).ok;
          if (have) scene.status = "fallback";
        }
        if (!have) throw new Error("no video could be rendered for this scene");
        check();

        const [mp4, srt, dur] = await Promise.all([
          pullFile(box, `${OUT}/scene.mp4`),
          pullFile(box, `${OUT}/scene.srt`).catch(() => Buffer.from("")),
          sh(box, `ffprobe -v error -show_entries format=duration -of csv=p=0 ${OUT}/scene.mp4`),
        ]);
        await uploadFrame("f3").catch(() => {});
        const [video] = await Promise.all([
          bucket().put(`jobs/${job.id}/s${scene.id}.mp4`, mp4, { contentType: "video/mp4" }),
          bucket().put(`jobs/${job.id}/s${scene.id}.srt`, srt.length ? srt : " ", { contentType: "text/plain" }),
        ]);
        scene.videoUrl = video.url;
        scene.durationSeconds = Number(dur.out.trim()) || undefined;
        if (scene.status !== "fallback") scene.status = "done";
      } catch (e) {
        if (e instanceof JobAbort) throw e;
        scene.status = "failed";
        scene.note = oneLine(e instanceof Error ? e.message : String(e), 160);
      } finally {
        scene.endedAt = Date.now();
        touch();
        void stopBox(box); // paid only while it works
      }
    };

    const sceneResults = await guard(Promise.allSettled(job.scenes.map(runScene)));
    check();
    const abortedScene = sceneResults.find((r) => r.status === "rejected");
    if (abortedScene) throw (abortedScene as PromiseRejectedResult).reason;
    const ready = job.scenes.filter((s) => s.videoUrl);
    if (ready.length < Math.ceil(job.scenes.length / 2)) throw new Error(`Only ${ready.length} of ${job.scenes.length} scenes rendered.`);

    // ---- D: stitch -------------------------------------------------------
    step("stitching", `Stitching ${ready.length} scenes: concat, loudness, captions`);
    const cardsOk = await guard(cardsP);
    if (!cardsOk) feed(job.directorFeed, "continuing without title and outro cards");
    const fetches = ready
      .map((s) => `curl -sSf -o ${OUT}/s${s.id}.mp4 '${s.videoUrl}' && curl -sSf -o ${OUT}/s${s.id}.srt '${s.videoUrl!.replace(/\.mp4$/, ".srt")}'`)
      .join(" && ");
    const stitch = await guard(shTail(director, `mkdir -p ${OUT} && ${fetches} && pe stitch`, 12));
    if (!stitch.ok) throw new Error(`Stitching failed: ${oneLine(stitch.out, 300)}`);
    const info = JSON.parse(stitch.out.trim().split("\n").pop()!) as { durationSeconds: number; bytes: number };
    check();
    const [finalMp4, poster] = await guard(Promise.all([pullFile(director, `${OUT}/final.mp4`), pullFile(director, `${OUT}/poster.jpg`).catch(() => null)]));
    const stamp = `${paper.replace(/[^\w.]/g, "_")}-${job.id}`;
    const [videoBlob, posterBlob] = await guard(
      Promise.all([
        bucket().put(`videos/${stamp}.mp4`, finalMp4, { contentType: "video/mp4", cache: "immutable" }),
        poster ? bucket().put(`videos/${stamp}.jpg`, poster, { contentType: "image/jpeg", cache: "immutable" }) : null,
      ]),
    );
    void stopBox(director);

    job.videoUrl = videoBlob.url;
    job.posterUrl = posterBlob?.url;
    job.durationSeconds = info.durationSeconds;
    job.endedAt = Date.now();
    step("done", `Done in ${Math.round((job.endedAt - t0) / 1000)}s`);
    // The video exists from here on: record that first. The catalog entries below make it findable,
    // and a failure there must not turn a finished video into a failed job.
    await flush();
    try {
      await redis.set(keys.video(paper), job.id);
      await addToGallery({
        jobId: job.id,
        arxivId: job.paper.id,
        version: job.paper.version,
        title: job.paper.title,
        authors: job.paper.authors,
        videoUrl: job.videoUrl!,
        posterUrl: job.posterUrl,
        durationSeconds: job.durationSeconds,
        finishedAt: job.endedAt,
        elapsedSeconds: Math.round((job.endedAt - t0) / 1000),
        computeSeconds: computeSeconds(job, job.endedAt),
        costUsd: job.costUsd,
        boxes: job.boxes.length,
      });
      await indexVideo(job);
    } catch (e) {
      console.error(`job ${job.id}: catalog write failed; the video is still reachable by its link`, e);
    }
  } catch (e) {
    job.status = "failed";
    job.error = aborted ?? oneLine(e instanceof Error ? e.message : String(e), 300);
    job.step = job.error;
    job.endedAt = Date.now();
    for (const s of job.scenes) if (!["done", "fallback", "failed"].includes(s.status)) s.status = "failed";
    console.error(`job ${job.id} failed`, e);
  } finally {
    clearInterval(ticker);
    if (pending) clearTimeout(pending);
    // Show the outcome right away; cleanup below can take a while.
    dirty = true;
    await flush();
    // Nothing may outlive the job. From here on the job is closing: a box that finishes booting is
    // deleted on arrival instead of joining the job. Delete every live box, then wait (a bounded time)
    // for boxes still booting and for every deletion, including the ones scenes fired off earlier.
    // The cleanup cron is the last resort for anything slower than that.
    ended = true;
    const cleanupBy = Date.now() + 50_000;
    for (const box of [...liveBoxes.values()]) void stopBox(box);
    await settled(boxPromises, 20_000);
    for (let seen = -1; seen !== stopping.size && Date.now() < cleanupBy; ) {
      seen = stopping.size;
      await settled([...stopping], Math.max(cleanupBy - Date.now(), 0));
    }
    dirty = true;
    await flush();
    await unclaim(keys.inflight(paper), job.id).catch(() => {});
  }
}

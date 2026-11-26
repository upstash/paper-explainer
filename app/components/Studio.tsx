"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryItem, Job, JobStatus, SceneStatus } from "@/lib/types";
import Footer from "./Footer";
import Header from "./Header";
import VideoGrid from "./VideoGrid";

const STATUS_TEXT: Record<JobStatus, string> = {
  queued: "Your video will start shortly.",
  starting: "Getting things ready…",
  reading: "Reading the paper…",
  storyboarding: "Planning the explanation…",
  animating: "Animating the explanation…",
  stitching: "Finishing your video…",
  done: "Your video is ready.",
  failed: "Please try again.",
};

/** How far through its own work a scene is, 0 to 1. */
const SCENE_PROGRESS: Record<SceneStatus, number> = {
  waiting: 0, booting: 0.1, writing: 0.3, rendering: 0.5, reviewing: 0.7, finalizing: 0.85, done: 1, fallback: 1, failed: 1,
};

/** Percent complete. Animating is the long stage (30 to 88) and fills in scene by scene. */
function progress(job: Job): number {
  switch (job.status) {
    case "queued": return 2;
    case "starting": return 6;
    case "reading": return 12;
    case "storyboarding": return 22;
    case "animating": {
      const total = job.scenes.reduce((sum, scene) => sum + SCENE_PROGRESS[scene.status], 0);
      return 30 + (job.scenes.length ? total / job.scenes.length : 0) * 58;
    }
    case "stitching": return 93;
    default: return 100;
  }
}

const isLive = (job: Job) => job.status !== "done" && job.status !== "failed";

interface Notice {
  text: string;
  /** The visitor has used their allowance; point them at the repository. */
  limit?: boolean;
}

function ErrorNote({ error, repoUrl, id }: { error: Notice; repoUrl?: string; id?: string }) {
  if (!error.limit) return <p className="error" id={id} role="alert">{error.text}</p>;
  return (
    <div className="limitNote" id={id} role="alert">
      <p>{error.text}</p>
      <p>
        This project is open source and runs here for demo purposes. To make more videos,{" "}
        {repoUrl
          ? <><a href={repoUrl} target="_blank" rel="noreferrer">set it up yourself from the repo</a>.</>
          : "you can set it up yourself."}
      </p>
    </div>
  );
}

interface Props {
  /** A few finished videos for the home page. */
  examples?: GalleryItem[];
  repoUrl?: string;
  initialJob?: Job | null;
}

export default function Studio({ examples = [], repoUrl, initialJob }: Props) {
  const [input, setInput] = useState("");
  const [job, setJob] = useState<Job | null>(initialJob ?? null);
  const [error, setError] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const sourceRef = useRef<EventSource | null>(null);

  const watch = useCallback((jobId: string) => {
    sourceRef.current?.close();
    const source = new EventSource(`/api/jobs/${jobId}/events`);
    sourceRef.current = source;
    source.onmessage = (event) => {
      const next = JSON.parse(event.data) as Job;
      setJob(next);
      if (!isLive(next)) source.close();
    };
    source.addEventListener("gone", () => source.close());
  }, []);

  useEffect(() => {
    if (initialJob && isLive(initialJob)) watch(initialJob.id);
    return () => sourceRef.current?.close();
  }, [initialJob, watch]);

  const submit = useCallback(async (url: string) => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError({ text: data.error ?? "Something went wrong. Please try again.", limit: data.code === "limit" });
        return;
      }
      const jobResponse = await fetch(`/api/jobs/${data.jobId}`);
      if (!jobResponse.ok) throw new Error("Could not load the video.");
      const first = await jobResponse.json() as Job;
      setJob(first);
      setInput("");
      setCopied(false);
      window.history.pushState(null, "", `/v/${data.jobId}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (isLive(first)) watch(data.jobId);
    } catch {
      setError({ text: "Could not connect. Please try again." });
    } finally {
      setBusy(false);
    }
  }, [busy, watch]);

  const copyLink = async () => {
    if (!job) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/v/${job.id}`);
      setError(null);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError({ text: "Could not copy the link. You can copy it from your address bar." });
    }
  };

  return (
    <main className="page">
      <a className="skipLink" href="#content">Skip to content</a>
      <Header repoUrl={repoUrl} />

      {!job ? (
        <>
          <section className="hero" id="content" aria-labelledby="hero-title" tabIndex={-1}>
            <h1 id="hero-title">Papers, explained.</h1>
            <p className="lede">Turn an arXiv paper into a 90-second video.</p>
            <form
              className="ask"
              aria-busy={busy}
              onSubmit={(event) => { event.preventDefault(); void submit(input); }}
            >
              <input
                value={input}
                onChange={(event) => { setInput(event.target.value); setError(null); }}
                placeholder="arxiv.org/abs/1706.03762"
                aria-label="arXiv link or paper ID"
                aria-invalid={!!error}
                aria-describedby={error ? "submit-error" : undefined}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="none"
                required
              />
              <button type="submit" disabled={busy || !input.trim()}>
                {busy ? "Creating…" : "Create video"}
              </button>
            </form>
            {error && <ErrorNote error={error} repoUrl={repoUrl} id="submit-error" />}
          </section>

          {examples.length > 0 && (
            <section className="examples" aria-labelledby="examples-title">
              <div className="sectionHead">
                <h2 id="examples-title">Examples</h2>
                <a className="moreLink" href="/videos">View all</a>
              </div>
              <VideoGrid videos={examples} singleRow />
            </section>
          )}

        </>
      ) : (
        <section className="result" id="content" aria-labelledby="paper-title" tabIndex={-1}>
          <h1 id="paper-title">{job.paper.title}</h1>
          {job.status === "done" && job.videoUrl ? (
            <>
              <video
                className="player"
                key={job.videoUrl}
                src={job.videoUrl}
                poster={job.posterUrl}
                aria-label={`Video explaining ${job.paper.title}`}
                controls
                playsInline
                preload="metadata"
              />
              <div className="resultActions">
                <a className="sourceLink" href={job.paper.url} target="_blank" rel="noreferrer">Read the paper</a>
                <div className="actions">
                  <button className="button" type="button" onClick={() => void copyLink()}>
                    {copied ? "Link copied" : "Copy link"}
                  </button>
                  <a className="button primary" href={`/api/jobs/${job.id}/download`}>Download video</a>
                </div>
              </div>
            </>
          ) : isLive(job) ? (
            <div className="statusPanel" role="status" aria-live="polite">
              <h2>Creating your video</h2>
              <p>{STATUS_TEXT[job.status]}</p>
              <div
                className="bar"
                role="progressbar"
                aria-label="Video progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress(job))}
              >
                <i style={{ width: `${progress(job)}%` }} />
              </div>
            </div>
          ) : (
            <div className="statusPanel">
              <h2>We couldn’t create this video.</h2>
              <p>Give it another try.</p>
              <button className="button primary" type="button" disabled={busy} onClick={() => void submit(job.paper.url)}>
                {busy ? "Trying again…" : "Try again"}
              </button>
            </div>
          )}
          {error && <ErrorNote error={error} repoUrl={repoUrl} />}
        </section>
      )}
      <Footer />
    </main>
  );
}

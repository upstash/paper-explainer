/** Shared between the server pipeline and the browser. No server imports here. */

export type SceneStatus = "waiting" | "booting" | "writing" | "rendering" | "reviewing" | "finalizing" | "done" | "fallback" | "failed";
export type JobStatus = "queued" | "starting" | "reading" | "storyboarding" | "animating" | "stitching" | "done" | "failed";

export interface PaperMeta {
  id: string;
  version: number;
  title: string;
  authors: string[];
  abstract: string;
  url: string;
}

export interface SceneSpec {
  id: number;
  title: string;
  narration: string;
  visual_plan: string;
  key_latex: string[];
  duration_hint: number;
}

export interface Storyboard {
  core_idea: string;
  hook: string;
  takeaway: string;
  takeaway_card: string;
  scenes: SceneSpec[];
}

export interface FeedItem {
  t: number; // ms since job start
  text: string;
}

export interface SceneState {
  id: number;
  title: string;
  narration: string;
  status: SceneStatus;
  boxId?: string;
  startedAt?: number;
  endedAt?: number;
  drafts: number;
  frameUrl?: string;
  videoUrl?: string;
  durationSeconds?: number;
  costUsd?: number;
  note?: string;
  feed: FeedItem[];
}

export interface BoxUse {
  id: string;
  role: string; // "director" | "scene 3" | "spare"
  startedAt: number;
  endedAt?: number;
  /** CPU time the box actually used, in core-seconds: what Upstash Box bills for. */
  cpuSeconds?: number;
}

export interface Job {
  id: string;
  rev: number;
  status: JobStatus;
  paper: PaperMeta;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  heartbeatAt: number;
  step?: string; // one-line human status
  storyboard?: Storyboard;
  scenes: SceneState[];
  boxes: BoxUse[];
  directorFeed: FeedItem[];
  costUsd: number;
  tokens: number;
  videoUrl?: string;
  posterUrl?: string;
  durationSeconds?: number;
  error?: string;
}

export interface GalleryItem {
  jobId: string;
  arxivId: string;
  version: number;
  title: string;
  authors: string[];
  videoUrl: string;
  posterUrl?: string;
  durationSeconds?: number;
  finishedAt: number;
  elapsedSeconds?: number;
  computeSeconds?: number;
  costUsd?: number;
  boxes?: number;
}

export const computeSeconds = (job: Pick<Job, "boxes">, now = Date.now()) =>
  Math.round(job.boxes.reduce((sum, b) => sum + ((b.endedAt ?? now) - b.startedAt), 0) / 1000);
export const boxesRunning = (job: Pick<Job, "boxes">) => job.boxes.filter((b) => !b.endedAt).length;

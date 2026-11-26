# Paper Explainer

Paste an arXiv link, get a 60–90 second narrated, 3Blue1Brown-style animation of the paper's core idea.

[![A clip from the explainer made for "Attention Is All You Need"](docs/demo.gif)](https://b1b180e02e14.blob.upstash.io/videos/1706.03762v7-q4qetnbh9c.mp4)

*A 14-second clip from the video made for "Attention Is All You Need". Click it for the full 77 seconds with narration.*

Reading the paper, writing the Manim code, rendering, narration and stitching all run in [Upstash Box](https://upstash.com/docs/box/overall/getstarted) sandboxes, one per scene, in parallel. A video takes about three minutes and about $1 in model tokens.

The videos are AI-generated and can contain errors; nothing in the video or on the site says so, so add a notice if you need one. Every video credits the paper's title and authors and links to it; visuals are drawn from scratch, not copied from the paper.

## How it works

1. **Start.** One director box and six scene boxes are restored in parallel from a base snapshot (LaTeX, Manim, Kokoro, ffmpeg).
2. **Ingest** (director). `pe ingest` downloads the arXiv source, flattens the LaTeX, drops references, appendices and figures (captions stay) and writes `paper.md`. PDF-only papers go through `pdftotext`. The body is capped at 200,000 characters; a longer paper keeps its start and end.
3. **Storyboard** (director). An agent reads `paper.md` and returns a structured storyboard: 4–6 scenes, a hook and a takeaway.
4. **Scenes** (one box per scene, in parallel, no outbound network). Each agent writes a `VoiceoverScene`, runs `pe draft`, looks at four frames from `pe frames`, fixes what it sees, then runs `pe final`. A slot that fails falls back to a title-plus-equation scene.
5. **Stitch** (director). Title card, scenes, outro card; loudness normalised; captions burned in. The MP4 goes to Upstash Blob and every box is deleted.

Videos are cached by arXiv id + version; a repeat request returns instantly.

| Piece | Where |
|---|---|
| Web app and API | Next.js (`app/`) |
| Pipeline, job dispatch, guardrails | `lib/` |
| Job state, catalog, rate limits, catalog search (`/videos`) | Upstash Redis (with Redis Search) |
| Job queue and concurrency cap | Upstash QStash (optional; flow control) |
| Videos and posters | Upstash Blob |
| Agent | Claude Code harness in each box, model served by Vercel AI Gateway |
| Narration | Kokoro-82M (ONNX, CPU) through manim-voiceover |

## Run it

You need Node 20+, an Upstash account (Box, Redis, a public Blob bucket, optionally QStash) and a Vercel AI Gateway key.

```bash
npm install
cp .env.example .env      # fill in the keys
npm run build-base        # ~5 min, writes BASE_SNAPSHOT_ID to .env
npm run dev               # http://localhost:3000
```

Without the web app: `npm run job -- 1706.03762` (add `--force` to ignore the cache).

A render is one long async function (`runJob`, about three minutes). How it gets started depends on the setup:

- **With QStash** (`QSTASH_TOKEN` plus a public `APP_URL`): the job is published to `/api/jobs/run` under a flow-control key. QStash queues jobs, caps how many run at once, and each render gets its own invocation. Use this on Vercel.
- **Without QStash** (local dev, one long-lived server): the render runs in the same process after the response is sent. There is no queue; at capacity new requests are told to try again.

Either way a render lives inside one invocation, so the host must allow about eight minutes (`maxDuration = 800`, the Vercel Pro limit). If the runner dies, the job is marked failed after 45 seconds without a heartbeat.

## Build your own with Claude Code

You can also have Claude Code build a site like this from scratch. Connect it to the [Upstash MCP server](https://github.com/upstash/mcp-server), which signs in through the browser and lets it create the Box, QStash, Redis and Blob resources itself:

```bash
claude mcp add --transport http upstash https://mcp.upstash.com/mcp
```

Then paste this prompt:

```text
Build me a website where a visitor pastes an arXiv link and gets a 60-90 second narrated explainer video of the paper, in the style of a 3Blue1Brown animation.

Use Next.js (deployable to Vercel) and Upstash for everything behind it. Create the Upstash resources through the Upstash MCP server and write their credentials to .env. If the Upstash tools are missing, stop and tell me to run: claude mcp add --transport http upstash https://mcp.upstash.com/mcp

- Upstash Box: cloud sandboxes that do the work, one per scene, in parallel. A coding agent inside each Box writes and renders one scene.
- Upstash QStash: starts each render as its own background request, queues jobs, and caps how many run at once with flow control.
- Upstash Redis: job state for the progress bar, a cache keyed by arXiv id + version so a paper is rendered once, and Redis Search over the finished videos.
- Upstash Ratelimit: one new video per visitor IP, plus an hourly cap for the whole site.
- Upstash Blob: stores the scene clips and final videos; downloads go through short-lived signed links.

The agent inside the Boxes needs a model key at runtime (for example a Vercel AI Gateway key). Ask me for it once; everything else needs no keys from me.

One-time setup:
1. Create a Box and install Manim Community Edition (Cairo renderer, no OpenGL), TeX Live, ffmpeg, manim-voiceover and kokoro-onnx with the Kokoro-82M model files for narration.
2. Add a shared style module (dark background, one sans-serif font, a small fixed colour palette, a safe margin, the bottom strip of the frame left free for captions), a short guide for the scene agent, and render a test scene.
3. Snapshot the Box. Every later Box starts from this snapshot, so it is ready in seconds.

Pipeline for one paper:
1. Read. Download the LaTeX source from arxiv.org/e-print/<id>, flatten the \input files, drop the bibliography and appendix, keep only the captions of figures. Fall back to the PDF text if there is no source.
2. Storyboard. An agent writes a plan with a one-line hook, 4-6 scenes and a takeaway. Each scene has about 30 words of narration, a visual plan and the key formulas. Explain the one core idea, not the whole paper. Visuals are original; never copy the paper's figures.
3. Animate. One Box per scene, in parallel, with no network access. Each agent writes a manim-voiceover scene timed with tracker.duration, renders a low-quality draft, looks at four still frames, fixes overlapping and off-screen elements, then renders at 1080p30.
4. Stitch. With ffmpeg: a title card (paper title, authors, link), the scenes in order, an outro card. Normalise loudness to -16 LUFS and burn in captions from the SRT files manim-voiceover writes.
5. Record. Upload to Blob, save the result in Redis, index it for search, and delete every Box.

Website:
- Home: one input for the arXiv link, a row of example videos, and a progress bar that fills as the job moves through the steps.
- A page per video with the player, a link to the paper, copy link and download.
- A page listing all videos, with search.
- Accept only arXiv ids and links, never free text. Give each scene and each job a time and cost limit, and an environment variable that switches off new renders.

Start with the snapshot and one end-to-end video from a script, show it to me, then build the website around it.

Reference implementation: this repository.
```

## Rebuilding the base snapshot

Everything the boxes need lives in `box/`:

| File | Purpose |
|---|---|
| `box/pe.py` | The in-box tool: `ingest`, `draft`, `frames`, `final`, `fallback`, `cards`, `stitch` |
| `box/style.py` | House style: colours, fonts, safe margins, helpers, `ExplainerScene`, layout linter |
| `box/MANIM_GUIDE.md` | What the scene agent reads first: contract, API cheatsheet, common mistakes |
| `box/kokoro_service.py` | Kokoro-82M (ONNX) adapter for manim-voiceover |

After editing any of them run `npm run build-base` again. It provisions a fresh box (apt, pinned pip packages, Kokoro weights), uploads the files, runs a smoke render, snapshots, and updates `.env`. Restart the server afterwards. Old snapshots are not deleted.

## Measured (4 videos, 2026-11-25, `large` boxes, Sonnet 5.5)

| Paper | Video | Wall clock | Boxes | Box-seconds | Model cost |
|---|---|---|---|---|---|
| Attention Is All You Need | 77.5s | 188s | 7 | 896 | $0.85 |
| Deep Residual Learning | 79s | 166s | 7 | 882 | not recorded |
| Denoising Diffusion | 92s | 156s | 7 | 830 | $1.00 |
| Adam | 80s | 163s | 7 | 829 | $0.85 |

**Cost per video: about $0.90, almost all of it model tokens.** Across ten videos the model cost averaged $0.85 (range $0.65–$1.00). Box compute is billed on CPU actually used: one instrumented run used 380 core-seconds across its seven boxes, about $0.01 at $0.10 per core-hour. Blob storage (about 4 MB per video), Redis commands and the QStash message add well under a cent. Each job records its model cost and per-box CPU seconds in Redis.

Where the time goes (typical): boxes ready ~30s, storyboard ~25s, scenes ~80s, stitch and upload ~25s.

## Guardrails

- Input is an arXiv id or arxiv.org URL only, validated against the arXiv API. No free-text prompts.
- One new video per visitor IP per day (`VIDEOS_PER_VISITOR_PER_DAY`; failed renders do not count), 250 new videos per hour overall as a spend ceiling (`VIDEOS_PER_HOUR`), 30 lookups per minute. Cached videos are free.
- At most 10 jobs at once (`MAX_CONCURRENT_JOBS`, 7 boxes each); with QStash up to 20 more wait in the queue (`MAX_QUEUE`). Beyond that visitors are told there is too much demand.
- Per scene: 240s, 40 agent turns, $0.60. Per job: 480s and a token budget. A stopped job keeps the scenes that finished.
- Scene boxes: `deny-all` network. Director box: arxiv.org and the Blob host only.
- Visitors are identified by the address the platform reports (`x-vercel-forwarded-for` on Vercel, the last `x-forwarded-for` hop elsewhere), never by a header the client can set. Behind another proxy, name its header in `TRUSTED_IP_HEADER`.
- The same paper submitted twice at once produces one render: the per-paper claim and the concurrency slots are atomic in Redis.
- `DISABLE_NEW_JOBS=1` stops new jobs; the catalog and cached videos keep working.
- `npm run cleanup` deletes boxes left by a crashed run (it skips boxes of running jobs). On Vercel the same clean-up runs every 10 minutes as a cron job.

Set `REPO_URL` to show a GitHub link in the header and in the limit message.

## Scripts

| Script | Purpose |
|---|---|
| `npm run build-base` | Builds the base snapshot |
| `npm run job -- <arxiv id>` | Runs one paper end to end from the terminal |
| `npm run reindex` | Rewrites the Redis Search documents for the finished videos |
| `npm run deploy` | Deploys the web app to a keep-alive box |
| `npm run cleanup` | Removes leftover boxes |
| `scripts/feasibility.ts` | The original timing checks; results in `results/feasibility.json` |
| `scripts/contact-sheet.ts` | QA: tiles frames of a video into one image |

## Implementation notes

Behaviour that was measured or found while building this, and differs from what you might assume:

- **Docling is not in the snapshot.** With PyTorch it grew the disk from 4 GB to 12 GB and snapshot creation failed. PDF-only papers use `pdftotext` (poppler); `pe.py` uses Docling automatically if it is ever installed.
- **Kokoro needs an explicit thread count.** The box reports 64 host cores but is limited to 8; default onnxruntime threading was slower than real time. The adapter reads the cgroup limit (about 6x faster).
- **Agent model traffic ignores the box network policy.** The agent works under `deny-all`, so scene boxes are fully offline as planned.
- **Structured output** is `responseSchema` (Zod) on `agent.run` only, not on `agent.stream`.
- **`skills`** takes GitHub `owner/repo` paths; the Manim guide ships in the snapshot instead.
- **`files.download`** pulls whole folders, non-recursively. Single files use `files.read` with base64, in 4 MiB chunks.
- **Network policy, init command and API key are not inherited** from a snapshot; they are passed on every `fromSnapshot`.
- **The model is chosen by its prefix.** `vercel/anthropic/...` with a Vercel AI Gateway key is the default; the same harness also takes `openrouter/...` models with an OpenRouter key. The key is passed per box.
- **Snapshot restore** takes about 13s, with occasional 30–50s outliers. Scene boxes are therefore started before the storyboard exists, and spares are deleted.
- **Captions** come from the SRT files manim-voiceover writes, so no Whisper is needed.
- **Hook and takeaway are spoken** over the title and outro cards.
- **manim-ml** was not evaluated. **Upstash Workflow** is not used: a render is a single QStash-triggered invocation, not a set of durable steps.
- Box sizes are `small`, `medium`, `large`; no quota errors were seen with 14 boxes at once.

## Deploying

### Vercel

1. Import the repository in Vercel. Renders need the 800-second function limit, so the project must be on a Pro (or Enterprise) team.
2. Add the environment variables from `.env.example`: the required ones, the four `QSTASH_*` values, and a random `CRON_SECRET`.
3. Deploy. `APP_URL` defaults to the production domain; set it if you use a different one. `vercel.json` schedules the leftover-box clean-up.

QStash must be able to reach `/api/jobs/run`, so keep Deployment Protection off for the production domain. Preview deployments publish to the production URL unless `APP_URL` says otherwise.

### Upstash Box

`npm run deploy` packages the app, creates a keep-alive box, builds, starts `next start` on port 3000 (also set as the box's init command) and prints a public URL. To update the same box and keep its URL: `WEB_BOX_ID=<id> npm run deploy`.

The box's public URL proxy does not pass the visitor's IP (`x-forwarded-for` is an internal address), so visitors are identified by a browser cookie there instead, which is easy to clear; the hourly cap is what bounds spend. On Vercel the limit is per IP.

## License

[MIT](LICENSE) © Upstash, Inc.

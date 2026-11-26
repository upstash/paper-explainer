import { viewJob } from "@/lib/view";

export const dynamic = "force-dynamic";
export const maxDuration = 800; // Vercel Pro limit; the browser reconnects if the stream is cut

/** Server-sent events: the full job state whenever it changes, until the job ends. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (s: string) => {
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          /* client went away */
        }
      };
      let last = "";
      let beat = Date.now();
      while (!req.signal.aborted) {
        const job = await viewJob(id).catch(() => undefined);
        if (job === null) {
          send(`event: gone\ndata: {}\n\n`);
          break;
        }
        if (job) {
          const sig = String(job.rev);
          if (sig !== last) {
            last = sig;
            send(`data: ${JSON.stringify(job)}\n\n`);
          }
          if (job.status === "done" || job.status === "failed") break;
        }
        if (Date.now() - beat > 15_000) {
          beat = Date.now();
          send(`: ping\n\n`);
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}

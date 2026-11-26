import { NextResponse } from "next/server";
import { viewJob } from "@/lib/view";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const job = await viewJob((await params).id);
  return job ? NextResponse.json(job) : NextResponse.json({ error: "No such job." }, { status: 404 });
}

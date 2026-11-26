import { NextResponse } from "next/server";
import { cleanupBoxes } from "@/lib/cleanup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Scheduled by vercel.json. Vercel sends `Authorization: Bearer $CRON_SECRET`; without the secret set, the route is closed. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await cleanupBoxes());
}

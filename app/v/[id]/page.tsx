import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Studio from "@/app/components/Studio";
import { config } from "@/lib/config";
import { viewJob } from "@/lib/view";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const job = await viewJob((await params).id).catch(() => null);
  if (!job) return {};
  const title = `${job.paper.title}, explained`;
  const description = job.storyboard?.core_idea ?? "A narrated explainer animation of this paper.";
  return {
    title,
    description,
    openGraph: { title, description, images: job.posterUrl ? [job.posterUrl] : [], videos: job.videoUrl ? [{ url: job.videoUrl, type: "video/mp4", width: 1920, height: 1080 }] : [] },
    twitter: { card: "summary_large_image", title, description, images: job.posterUrl ? [job.posterUrl] : [] },
  };
}

export default async function VideoPage({ params }: Props) {
  const job = await viewJob((await params).id);
  if (!job) notFound();
  return <Studio initialJob={job} repoUrl={config.repoUrl || undefined} />;
}

import type { Metadata } from "next";
import Footer from "@/app/components/Footer";
import Header from "@/app/components/Header";
import VideoSearch from "@/app/components/VideoSearch";
import { config } from "@/lib/config";
import { searchVideos } from "@/lib/search";
import { listGallery } from "@/lib/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "All videos · Paper Explainer" };

type Props = { searchParams: Promise<{ q?: string | string[] }> };

export default async function Videos({ searchParams }: Props) {
  const raw = (await searchParams).q;
  const query = (Array.isArray(raw) ? raw[0] : raw)?.trim().slice(0, 200) ?? "";
  const videos = await (query ? searchVideos(query) : listGallery(200)).catch(() => []);

  return (
    <main className="page">
      <Header repoUrl={config.repoUrl || undefined} />
      <section className="catalog" aria-labelledby="catalog-title">
        <h1 id="catalog-title">All videos</h1>
        <VideoSearch initialQuery={query} initialVideos={videos} />
      </section>
      <Footer />
    </main>
  );
}

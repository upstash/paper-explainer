import Studio from "./components/Studio";
import { config } from "@/lib/config";
import { listGallery } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function Home() {
  const examples = await listGallery(4).catch(() => []);
  return <Studio examples={examples} repoUrl={config.repoUrl || undefined} />;
}

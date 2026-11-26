import type { PaperMeta } from "./types";

const NEW_ID = /^(\d{4}\.\d{4,5})(?:v(\d+))?$/;
const OLD_ID = /^([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v(\d+))?$/;

/** Accepts an arXiv id or an arxiv.org abs/pdf/html URL. Anything else is rejected. */
export function parseArxivInput(input: string): { id: string; version?: number } | null {
  let s = input.trim();
  if (s.length > 200) return null;
  const url = s.match(/^(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html|e-print)\/([^?#\s]+)$/i);
  if (url) s = url[1].replace(/\.pdf$/i, "");
  s = s.replace(/^arxiv:/i, "");
  const m = s.match(NEW_ID) ?? s.match(OLD_ID);
  return m ? { id: m[1], version: m[2] ? Number(m[2]) : undefined } : null;
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1];
const clean = (s: string) =>
  s.replace(/\s+/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();

/** Resolve title, authors and the concrete version from the arXiv API. Returns null when the paper does not exist. */
export async function resolvePaper(id: string, version?: number): Promise<PaperMeta | null> {
  const q = version ? `${id}v${version}` : id;
  const res = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(q)}`, {
    headers: { "User-Agent": "paper-explainer/0.1" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`arXiv API returned ${res.status}`);
  const entry = tag(await res.text(), "entry");
  const absId = entry && tag(entry, "id");
  const title = entry && tag(entry, "title");
  if (!entry || !absId || !title || !absId.includes("/abs/")) return null;
  const full = absId.split("/abs/")[1].trim();
  const v = full.match(/^(.+?)v(\d+)$/);
  return {
    id: v ? v[1] : full,
    version: v ? Number(v[2]) : 1,
    title: clean(title),
    authors: [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => clean(m[1])),
    abstract: clean(tag(entry, "summary") ?? ""),
    url: `https://arxiv.org/abs/${full}`,
  };
}

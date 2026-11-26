"use client";

import { useEffect, useRef, useState } from "react";
import type { GalleryItem } from "@/lib/types";
import VideoGrid from "./VideoGrid";

const DEBOUNCE_MS = 150;

/** The catalog with search-as-you-type. The server renders the first results; typing refines them. */
export default function VideoSearch({ initialQuery, initialVideos }: { initialQuery: string; initialVideos: GalleryItem[] }) {
  const [query, setQuery] = useState(initialQuery);
  const [videos, setVideos] = useState(initialVideos);
  const [shownQuery, setShownQuery] = useState(initialQuery); // the query `videos` belongs to
  const [failed, setFailed] = useState(false);
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const q = query.trim();
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/gallery?limit=200${q ? `&q=${encodeURIComponent(q)}` : ""}`, { signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as { items: GalleryItem[] };
        setVideos(data.items);
        setShownQuery(q);
        setFailed(false);
        window.history.replaceState(null, "", q ? `/videos?q=${encodeURIComponent(q)}` : "/videos");
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <>
      <form className="ask" action="/videos" role="search" onSubmit={(event) => event.preventDefault()}>
        <input
          name="q"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by title, topic or author"
          aria-label="Search videos"
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
        />
      </form>
      {failed && <p className="error" role="alert">Search is not responding. Please try again.</p>}
      <div aria-live="polite">
        {videos.length > 0 ? (
          <VideoGrid videos={videos} />
        ) : (
          <p className="empty">{shownQuery ? `No videos match “${shownQuery}”.` : "No videos yet."}</p>
        )}
      </div>
    </>
  );
}

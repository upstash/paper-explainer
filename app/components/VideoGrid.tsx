import type { GalleryItem } from "@/lib/types";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

export default function VideoGrid({ videos, singleRow = false }: { videos: GalleryItem[]; singleRow?: boolean }) {
  return (
    <div className={singleRow ? "grid singleRow" : "grid"}>
      {videos.map((video) => (
        <a className="tile" href={`/v/${video.jobId}`} key={video.jobId}>
          <div className="thumb">
            {video.posterUrl && <img src={video.posterUrl} alt="" loading="lazy" />}
            <span className="playBadge">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
              </svg>
            </span>
            {!!video.durationSeconds && <span className="duration">{clock(video.durationSeconds)}</span>}
          </div>
          <h3>{video.title}</h3>
        </a>
      ))}
    </div>
  );
}

// Pure helpers (type-only imports) so they can run under plain Node tests.
import type { DetectedVideo } from "../types";

const X_MEDIA_ID_RE = /(?:ext_tw_video|amplify_video)_thumb\/(\d+)\//;
const RESOLUTION_RE = /\/(\d+)x(\d+)\//;

/** x.com video poster URL -> media id shared with the video.twimg.com URLs. */
export function extractXMediaId(poster: string | undefined): string | null {
  if (!poster) return null;
  const m = X_MEDIA_ID_RE.exec(poster);
  return m ? m[1] : null;
}

function pixels(url: string): number {
  const m = RESOLUTION_RE.exec(url);
  return m ? Number(m[1]) * Number(m[2]) : -1;
}

/**
 * Pick the detected video that belongs to the element whose poster is given.
 * Master playlist first, then the largest mp4; null when the poster carries no
 * x.com media id or nothing matches (caller falls back to the old heuristics).
 */
export function findVideoByPoster(
  videos: DetectedVideo[],
  poster: string | undefined,
): DetectedVideo | null {
  const id = extractXMediaId(poster);
  if (!id) return null;
  const needle = `/${id}/`;

  const master = videos.find(
    (v) => v.hlsInfo?.isMaster === true && v.url.includes(needle),
  );
  if (master) return master;

  let best: DetectedVideo | null = null;
  let bestPixels = -2;
  for (const v of videos) {
    if (v.type !== "mp4" || !v.url.includes(needle)) continue;
    const p = pixels(v.url);
    if (p > bestPixels) {
      best = v;
      bestPixels = p;
    }
  }
  return best;
}

// Pure helpers (type-only imports) so they can run under plain Node tests.
import type { HlsVariant } from "../types";

const AUDIO_CODEC_RE = /^(mp4a|ac-3|ec-3|opus|flac|mp3|alac)/i;
// Video codecs FFmpeg cannot put in MPEG-TS: written as a data stream there,
// and that stream is dropped when the parts are merged into .mp4.
const NON_TS_VIDEO_CODEC_RE = /^(av01|vp09|vp9|vp08|vp8)/i;

function codecList(variant: HlsVariant): string[] {
  return (variant.codecs || "")
    .split(",")
    .map(c => c.trim())
    .filter(Boolean);
}

/** A variant that declares only audio codecs and no resolution. */
export function isAudioOnlyVariant(variant: HlsVariant): boolean {
  if (variant.resolution) return false;
  const codecs = codecList(variant);
  return codecs.length > 0 && codecs.every(c => AUDIO_CODEC_RE.test(c));
}

// Higher is better: H.264 plays and copies everywhere, then HEVC, then
// anything unknown, then AV1/VP9 (only usable through the Matroska path).
function codecRank(variant: HlsVariant): number {
  const video = codecList(variant).filter(c => !AUDIO_CODEC_RE.test(c));
  if (video.length === 0) return 1;
  if (video.some(c => /^avc/i.test(c))) return 3;
  if (video.some(c => /^(hvc1|hev1)/i.test(c))) return 2;
  if (video.some(c => NON_TS_VIDEO_CODEC_RE.test(c))) return 0;
  return 1;
}

function isBetter(a: HlsVariant, b: HlsVariant): boolean {
  const ra = codecRank(a);
  const rb = codecRank(b);
  if (ra !== rb) return ra > rb;
  return a.bandwidth > b.bandwidth;
}

/**
 * Variants worth offering for download: audio-only ones removed (unless
 * nothing else is left) and one variant per resolution, preferring the codec
 * that survives the download pipeline. Original order is kept.
 */
export function usableVariants(variants: HlsVariant[]): HlsVariant[] {
  const withVideo = variants.filter(v => !isAudioOnlyVariant(v));
  const source = withVideo.length > 0 ? withVideo : variants;
  const result: HlsVariant[] = [];
  const byResolution = new Map<string, number>();
  for (const variant of source) {
    if (!variant.resolution) {
      result.push(variant);
      continue;
    }
    const idx = byResolution.get(variant.resolution);
    if (idx === undefined) {
      byResolution.set(variant.resolution, result.length);
      result.push(variant);
    } else if (isBetter(variant, result[idx])) {
      result[idx] = variant;
    }
  }
  return result;
}

/** Highest-bandwidth usable variant, or undefined for an empty list. */
export function pickBestVariant(variants: HlsVariant[]): HlsVariant | undefined {
  const list = usableVariants(variants);
  if (list.length === 0) return undefined;
  return list.reduce((a, b) => (b.bandwidth > a.bandwidth ? b : a));
}

/** True when the variant's video codec cannot be stored in MPEG-TS parts. */
export function needsMatroskaParts(variant: HlsVariant | undefined): boolean {
  if (!variant) return false;
  return codecList(variant).some(c => NON_TS_VIDEO_CODEC_RE.test(c));
}

// ffprobe codec names FFmpeg can copy into MPEG-TS and read back as video.
const TS_SAFE_VIDEO_CODECS = new Set(["h264", "hevc", "mpeg2video", "mpeg1video", "mpeg4"]);

/** True when a video codec (ffprobe name, e.g. "h264", "av1") survives MPEG-TS parts. */
export function isTsSafeVideoCodec(codec: string): boolean {
  return TS_SAFE_VIDEO_CODECS.has(codec.trim().toLowerCase());
}

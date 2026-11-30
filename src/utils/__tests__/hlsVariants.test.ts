import assert from "node:assert";
import { describe, it } from "node:test";
import type { HlsVariant } from "../../types";
// Node needs the explicit .ts extension; tsc (without allowImportingTsExtensions) flags it, so silence that one line.
// @ts-ignore TS5097
import { isAudioOnlyVariant, isTsSafeVideoCodec, needsMatroskaParts, pickBestVariant, usableVariants } from "../hlsVariants.ts";

function v(uri: string, extra: Partial<HlsVariant> = {}): HlsVariant {
  return { bandwidth: 1000, uri, ...extra };
}

describe("isAudioOnlyVariant", () => {
  it("treats an audio-codec variant without resolution as audio only", () => {
    assert.strictEqual(isAudioOnlyVariant(v("a.m3u8", { codecs: "mp4a.40.2" })), true);
    assert.strictEqual(isAudioOnlyVariant(v("a.m3u8", { codecs: "opus" })), true);
  });
  it("keeps variants with a video codec or resolution, or with no codec info", () => {
    assert.strictEqual(isAudioOnlyVariant(v("b.m3u8", { codecs: "avc1.64001f,mp4a.40.2" })), false);
    assert.strictEqual(isAudioOnlyVariant(v("c.m3u8", { codecs: "mp4a.40.2", resolution: "1280x720" })), false);
    assert.strictEqual(isAudioOnlyVariant(v("d.m3u8")), false);
  });
});

describe("usableVariants", () => {
  it("drops audio-only variants", () => {
    const list = [v("audio.m3u8", { codecs: "mp4a.40.2" }), v("720.m3u8", { resolution: "1280x720", codecs: "avc1.4d401f,mp4a.40.2" })];
    assert.deepStrictEqual(usableVariants(list).map(x => x.uri), ["720.m3u8"]);
  });
  it("keeps one variant per resolution, preferring H.264 over HEVC over AV1", () => {
    const list = [
      v("av1-720.m3u8", { resolution: "1280x720", codecs: "av01.0.05M.08,mp4a.40.2", bandwidth: 900 }),
      v("hevc-720.m3u8", { resolution: "1280x720", codecs: "hvc1.1.6.L93.B0,mp4a.40.2", bandwidth: 1100 }),
      v("avc-720.m3u8", { resolution: "1280x720", codecs: "avc1.4d401f,mp4a.40.2", bandwidth: 2000 }),
      v("av1-480.m3u8", { resolution: "854x480", codecs: "av01.0.04M.08,mp4a.40.2", bandwidth: 500 }),
    ];
    assert.deepStrictEqual(usableVariants(list).map(x => x.uri), ["avc-720.m3u8", "av1-480.m3u8"]);
  });
  it("picks the higher bandwidth between equal codecs at the same resolution", () => {
    const list = [
      v("lo.m3u8", { resolution: "1280x720", codecs: "avc1.4d401f", bandwidth: 1000 }),
      v("hi.m3u8", { resolution: "1280x720", codecs: "avc1.4d401f", bandwidth: 3000 }),
    ];
    assert.deepStrictEqual(usableVariants(list).map(x => x.uri), ["hi.m3u8"]);
  });
  it("keeps every variant without a resolution", () => {
    const list = [v("x.m3u8"), v("y.m3u8")];
    assert.deepStrictEqual(usableVariants(list).map(x => x.uri), ["x.m3u8", "y.m3u8"]);
  });
  it("falls back to the full list when every variant is audio only", () => {
    const list = [v("a1.m3u8", { codecs: "mp4a.40.2" }), v("a2.m3u8", { codecs: "mp4a.40.5" })];
    assert.strictEqual(usableVariants(list).length, 2);
  });
});

describe("pickBestVariant", () => {
  it("picks the highest bandwidth among usable variants", () => {
    const list = [
      v("audio.m3u8", { codecs: "mp4a.40.2", bandwidth: 99999 }),
      v("480.m3u8", { resolution: "854x480", codecs: "avc1.4d401f", bandwidth: 800 }),
      v("720.m3u8", { resolution: "1280x720", codecs: "avc1.4d401f", bandwidth: 2000 }),
    ];
    assert.strictEqual(pickBestVariant(list)?.uri, "720.m3u8");
  });
  it("returns undefined for an empty list", () => {
    assert.strictEqual(pickBestVariant([]), undefined);
  });
});

describe("needsMatroskaParts", () => {
  it("is true for video codecs MPEG-TS cannot carry", () => {
    assert.strictEqual(needsMatroskaParts(v("a", { codecs: "av01.0.05M.08,mp4a.40.2" })), true);
    assert.strictEqual(needsMatroskaParts(v("b", { codecs: "vp09.00.31.08,opus" })), true);
    assert.strictEqual(needsMatroskaParts(v("c", { codecs: "vp8" })), true);
  });
  it("is false for H.264/HEVC, unknown codecs or no variant", () => {
    assert.strictEqual(needsMatroskaParts(v("a", { codecs: "avc1.64001f,mp4a.40.2" })), false);
    assert.strictEqual(needsMatroskaParts(v("b", { codecs: "hev1.1.6.L93.B0" })), false);
    assert.strictEqual(needsMatroskaParts(v("c")), false);
    assert.strictEqual(needsMatroskaParts(undefined), false);
  });
});

describe("isTsSafeVideoCodec", () => {
  it("accepts H.264 and HEVC, rejects AV1 and VP9", () => {
    assert.strictEqual(isTsSafeVideoCodec("h264"), true);
    assert.strictEqual(isTsSafeVideoCodec("HEVC"), true);
    assert.strictEqual(isTsSafeVideoCodec("av1"), false);
    assert.strictEqual(isTsSafeVideoCodec("vp9"), false);
  });
});

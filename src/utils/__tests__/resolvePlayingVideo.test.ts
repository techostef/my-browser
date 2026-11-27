import assert from "node:assert";
import { describe, it } from "node:test";
import type { DetectedVideo } from "../../types";
// Node needs the explicit .ts extension; tsc (without allowImportingTsExtensions) flags it, so silence that one line.
// @ts-ignore TS5097
import { extractXMediaId, findVideoByPoster } from "../resolvePlayingVideo.ts";

const ID_A = "1111111111111111111";
const ID_B = "2222222222222222222";

function vid(url: string, extra: Partial<DetectedVideo> = {}): DetectedVideo {
  return {
    url,
    type: "hls",
    pageUrl: "https://x.com/home",
    pageTitle: "X",
    timestamp: 0,
    ...extra,
  };
}

function master(url: string): DetectedVideo {
  return vid(url, { hlsInfo: { isMaster: true, variants: [], audioTracks: [], subtitleTracks: [] } });
}

const masterA = `https://video.twimg.com/ext_tw_video/${ID_A}/pu/pl/abc.m3u8?tag=12`;
const masterB = `https://video.twimg.com/ext_tw_video/${ID_B}/pu/pl/def.m3u8?tag=12`;
const posterA = `https://pbs.twimg.com/ext_tw_video_thumb/${ID_A}/pu/img/zzz.jpg`;

describe("extractXMediaId", () => {
  it("reads ext_tw_video_thumb and amplify_video_thumb ids", () => {
    assert.strictEqual(extractXMediaId(posterA), ID_A);
    assert.strictEqual(
      extractXMediaId(`https://pbs.twimg.com/amplify_video_thumb/${ID_B}/img/x.jpg`),
      ID_B,
    );
  });
  it("returns null without an id", () => {
    for (const p of [
      "",
      undefined,
      "https://example.com/a.jpg",
      "pbs.twimg.com/tweet_video_thumb/abc.jpg",
    ]) {
      assert.strictEqual(extractXMediaId(p), null);
    }
  });
});

describe("findVideoByPoster", () => {
  it("T1: picks master A even when master B comes first", () => {
    const a = master(masterA);
    const b = master(masterB);
    assert.strictEqual(findVideoByPoster([b, a], posterA), a);
  });

  it("T2: amplify poster matches amplify master", () => {
    const m = master(`https://video.twimg.com/amplify_video/${ID_A}/pl/x.m3u8?v=1`);
    const other = master(masterB);
    assert.strictEqual(
      findVideoByPoster(
        [other, m],
        `https://pbs.twimg.com/amplify_video_thumb/${ID_A}/img/x.jpg`,
      ),
      m,
    );
  });

  it("T3: poster without id gives null", () => {
    const list = [master(masterA)];
    for (const p of [
      "",
      undefined,
      "https://example.com/a.jpg",
      "pbs.twimg.com/tweet_video_thumb/abc.jpg",
    ]) {
      assert.strictEqual(findVideoByPoster(list, p), null);
    }
  });

  it("T4: only mp4 with that id, biggest resolution wins, other ids never", () => {
    const small = vid(`https://video.twimg.com/ext_tw_video/${ID_A}/pu/vid/avc1/480x270/s.mp4`, { type: "mp4" });
    const big = vid(`https://video.twimg.com/ext_tw_video/${ID_A}/pu/vid/avc1/1280x720/b.mp4`, { type: "mp4" });
    const other = vid(`https://video.twimg.com/ext_tw_video/${ID_B}/pu/vid/avc1/1920x1080/o.mp4`, { type: "mp4" });
    assert.strictEqual(findVideoByPoster([other, small, big], posterA), big);
    assert.strictEqual(findVideoByPoster([other], posterA), null);
  });

  it("T5: id but no video with it gives null", () => {
    assert.strictEqual(findVideoByPoster([master(masterB)], posterA), null);
    assert.strictEqual(findVideoByPoster([], posterA), null);
  });

  it("T6: variant playlist is not returned as master", () => {
    const variant = vid(`https://video.twimg.com/ext_tw_video/${ID_A}/pu/pl/avc1/640x360/v.m3u8`, {
      hlsInfo: { isMaster: false, variants: [], audioTracks: [], subtitleTracks: [] },
    });
    assert.strictEqual(findVideoByPoster([variant], posterA), null);
  });
});

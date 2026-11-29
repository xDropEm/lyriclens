import { describe, expect, it } from "vitest";
import type { NowPlaying } from "./nowPlaying.js";
import type { PlaybackUpdate } from "./protocol.js";
import { chooseSource, createSourceArbiter, sameChoice, tabKey } from "./source.js";
import { snapshotFromPlayback, trackFromPlayback, youtubeTrackKey } from "./track.js";

function np(overrides: Partial<NowPlaying> = {}): NowPlaying {
  return {
    sourceAppId: "Spotify.exe",
    title: "Blinding Lights",
    artist: "The Weeknd",
    albumTitle: "After Hours",
    albumArtist: "",
    durationMs: 200_000,
    positionMs: 10_000,
    positionUpdatedAtMs: null,
    playbackStatus: "playing",
    playbackRate: 1,
    ...overrides,
  };
}

function yt(overrides: Partial<PlaybackUpdate> = {}): PlaybackUpdate {
  return {
    type: "playback",
    protocolVersion: 1,
    source: "extension",
    tabId: 1,
    videoId: "BddP6PYo2gs",
    url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
    title: "Kesariya - Brahmastra | Arijit Singh",
    channel: "Sony Music India",
    durationSec: 268,
    positionSec: 30,
    playbackRate: 1,
    paused: false,
    isAd: false,
    sentAtMs: 0,
    ...overrides,
  };
}

const EXT = (tab = 1, client = 1) => ({ kind: "extension", tabKey: tabKey(client, tab) });
const MEDIA = { kind: "media-session" };

/** Feeds updates and evaluates on a fake clock. */
function harness(debounceMs = 500) {
  const arbiter = createSourceArbiter({ debounceMs });
  let now = 1_000;
  return {
    arbiter,
    at: (ms: number) => (now = ms),
    tab: (u: Partial<PlaybackUpdate> = {}, client = 1) =>
      arbiter.updateTab(client, yt({ sentAtMs: now, ...u }), now),
    media: (m: NowPlaying | null) => arbiter.updateMedia(m, now),
    evaluate: () => arbiter.evaluate(now),
    /** Advances in 250 ms ticks (like the engine) and returns the active source. */
    run: (untilMs: number, each?: () => void) => {
      while (now < untilMs) {
        now = Math.min(untilMs, now + 250);
        each?.();
        arbiter.evaluate(now);
      }
      return arbiter.active();
    },
  };
}

describe("chooseSource", () => {
  it("nothing at all → none", () => {
    expect(chooseSource({ media: null, tabs: [] }, 0)).toEqual({ kind: "none" });
  });

  it("extension only → the extension tab", () => {
    const h = harness();
    h.tab();
    expect(h.evaluate()).toEqual({ active: EXT(), changed: true });
  });

  it("media session only → the media session", () => {
    const h = harness();
    h.media(np());
    expect(h.evaluate().active).toEqual(MEDIA);
  });

  it("media session only, paused → still the media session (paused lyrics stay)", () => {
    const h = harness();
    h.media(np({ playbackStatus: "paused" }));
    expect(h.evaluate().active).toEqual(MEDIA);
  });

  it("both playing → the extension wins", () => {
    const h = harness();
    h.media(np());
    h.tab();
    expect(h.evaluate().active).toEqual(EXT());
  });

  it("several playing tabs → the one with the most recent play event", () => {
    const h = harness();
    h.tab({ tabId: 1 });
    h.at(2_000);
    h.tab({ tabId: 2, videoId: "aaaaaaaaaaa" });
    h.at(2_100);
    h.tab({ tabId: 1 }); // a later update without a new play event
    expect(h.evaluate().active).toEqual(EXT(2));
  });

  it("a playing tab beats a paused tab, whatever played last", () => {
    const h = harness();
    h.tab({ tabId: 1 });
    h.at(2_000);
    h.tab({ tabId: 2, videoId: "aaaaaaaaaaa" });
    h.tab({ tabId: 2, videoId: "aaaaaaaaaaa", paused: true });
    expect(h.evaluate().active).toEqual(EXT(1));
  });
});

describe("createSourceArbiter", () => {
  it("extension paused while Spotify plays → follows Spotify after the debounce", () => {
    const h = harness();
    h.media(np({ playbackStatus: "paused" }));
    h.tab();
    expect(h.evaluate().active).toEqual(EXT());

    h.at(5_000);
    h.tab({ paused: true });
    h.media(np({ playbackStatus: "playing" }));
    // Not yet: the switch must hold for 500 ms.
    expect(h.evaluate()).toEqual({ active: EXT(), changed: false });
    expect(h.run(5_250, () => h.tab({ paused: true }))).toEqual(EXT());
    expect(h.run(5_500, () => h.tab({ paused: true }))).toEqual(MEDIA);
  });

  it("extension paused, browser media session reports the same video → stays with the tab", () => {
    const h = harness();
    h.tab({ paused: true });
    // GSMTC lags: Chrome still says "playing" the same title for a moment.
    h.media(np({ sourceAppId: "Chrome", title: yt().title, artist: "Sony Music India" }));
    expect(h.evaluate().active).toEqual(EXT());
    expect(h.run(3_000, () => h.tab({ paused: true }))).toEqual(EXT());
  });

  it("extension paused, another browser tab plays (different title) → media session", () => {
    const h = harness(0);
    h.tab({ paused: true });
    h.media(np({ sourceAppId: "MSEdge", title: "Some podcast", artist: "Somebody" }));
    expect(h.evaluate().active).toEqual(MEDIA);
  });

  it("both paused → whichever played most recently", () => {
    const h = harness(0);
    h.tab();
    h.at(2_000);
    h.media(np()); // Spotify started after the video
    h.at(2_100);
    h.tab({ paused: true });
    h.media(np({ playbackStatus: "paused" }));
    expect(h.evaluate().active).toEqual(MEDIA);
  });

  it("extension goes stale mid-song → falls back to the media session", () => {
    const h = harness();
    h.media(np({ sourceAppId: "Chrome", title: yt().title, artist: "Sony Music India" }));
    expect(h.run(10_000, () => h.tab())).toEqual(EXT());
    // The extension stops reporting (worker crashed, browser frozen) at 10 s.
    expect(h.run(12_750)).toEqual(EXT()); // < 3 s silence: still trusted
    expect(h.run(13_250)).toEqual(EXT()); // stale at 13 s, debounce pending
    expect(h.run(13_500)).toEqual(MEDIA);
    // It comes back: the extension wins again after the debounce.
    expect(h.run(14_000, () => h.tab())).toEqual(MEDIA); // back at 13.75 s, debounce pending
    expect(h.run(14_250, () => h.tab())).toEqual(EXT());
  });

  it("extension stale, no media session → none after the debounce", () => {
    const h = harness();
    h.tab();
    h.evaluate();
    expect(h.run(3_750)).toEqual(EXT());
    expect(h.run(4_500)).toEqual({ kind: "none" });
  });

  it("ad then song → the same tab stays active, the ad is no track", () => {
    const h = harness();
    h.media(np({ sourceAppId: "Chrome", title: "Advertisement" }));
    h.tab({ isAd: true, durationSec: 15, positionSec: 0 });
    expect(h.evaluate().active).toEqual(EXT());

    const ad = h.arbiter.activeTab()?.update;
    expect(ad && trackFromPlayback(ad)).toBeNull();
    expect(ad && snapshotFromPlayback(ad, 1_000).paused).toBe(true);

    let changes = 0;
    h.run(16_000, () => {
      h.tab({ isAd: true, durationSec: 15 });
      if (h.evaluate().changed) changes++;
    });
    h.tab({ isAd: false });
    const r = h.evaluate();
    expect(r).toEqual({ active: EXT(), changed: false });
    expect(changes).toBe(0);

    const song = h.arbiter.activeTab()?.update;
    expect(song && trackFromPlayback(song)?.key).toBe(youtubeTrackKey("BddP6PYo2gs"));
  });

  it("a short blip does not switch (debounce)", () => {
    const h = harness();
    h.media(np({ playbackStatus: "paused" }));
    h.tab();
    h.evaluate();
    h.at(2_000);
    h.tab({ paused: true });
    h.media(np());
    h.evaluate();
    h.at(2_300);
    h.tab({ paused: false }); // resumed within 300 ms
    expect(h.evaluate()).toEqual({ active: EXT(), changed: false });
    expect(h.run(4_000, () => h.tab())).toEqual(EXT());
  });

  it("removeTab drops a tab at once (bye)", () => {
    const h = harness(0);
    h.media(np({ playbackStatus: "paused" }));
    h.tab();
    expect(h.evaluate().active).toEqual(EXT());
    h.arbiter.removeTab(1, 1);
    expect(h.evaluate().active).toEqual(MEDIA);
  });

  it("removeClient drops every tab of that client only", () => {
    const h = harness(0);
    h.tab({ tabId: 1 }, 1);
    h.tab({ tabId: 2 }, 1);
    h.at(1_500);
    h.tab({ tabId: 1, paused: true }, 2);
    h.arbiter.removeClient(1);
    expect(h.arbiter.inputs().tabs.map((t) => t.key)).toEqual(["2:1"]);
    expect(h.evaluate().active).toEqual(EXT(1, 2));
  });

  it("tabs of different clients do not collide", () => {
    const h = harness();
    h.tab({ tabId: 5 }, 1);
    h.at(1_500);
    h.tab({ tabId: 5, videoId: "aaaaaaaaaaa" }, 2);
    expect(h.evaluate().active).toEqual(EXT(5, 2));
  });

  it("sameChoice compares tab keys", () => {
    expect(
      sameChoice({ kind: "extension", tabKey: "1:1" }, { kind: "extension", tabKey: "1:1" }),
    ).toBe(true);
    expect(
      sameChoice({ kind: "extension", tabKey: "1:1" }, { kind: "extension", tabKey: "1:2" }),
    ).toBe(false);
    expect(sameChoice({ kind: "media-session" }, { kind: "none" })).toBe(false);
  });
});

describe("trackFromPlayback", () => {
  it("keys by video id and cleans the raw title + channel", () => {
    const t = trackFromPlayback(yt());
    expect(t).toMatchObject({
      key: "yt:BddP6PYo2gs",
      origin: "extension",
      sourceAppId: "YouTube",
      title: "Kesariya",
      durationSec: 268,
      titleCleaned: true,
      input: { rawTitle: yt().title, channel: "Sony Music India", durationSec: 268 },
    });
    expect(t?.input.cleanMeta).toBeUndefined();
  });

  it("passes cleanMeta through when the page has it", () => {
    const t = trackFromPlayback(
      yt({
        url: "https://music.youtube.com/watch?v=BddP6PYo2gs",
        cleanMeta: { title: "Kesariya", artist: "Arijit Singh", album: "Brahmastra" },
      }),
    );
    expect(t).toMatchObject({
      key: "yt:BddP6PYo2gs",
      sourceAppId: "YouTube Music",
      title: "Kesariya",
      artist: "Arijit Singh",
      titleCleaned: false,
      input: { cleanMeta: { title: "Kesariya", artist: "Arijit Singh", album: "Brahmastra" } },
    });
  });

  it("the key ignores metadata changes for the same video", () => {
    const a = trackFromPlayback(yt());
    const b = trackFromPlayback(yt({ cleanMeta: { title: "Kesariya", artist: "Arijit Singh" } }));
    expect(a?.key).toBe(b?.key);
  });
});

describe("snapshotFromPlayback", () => {
  it("carries the exact position and the playback rate", () => {
    expect(
      snapshotFromPlayback(yt({ positionSec: 12.5, playbackRate: 1.5, sentAtMs: 900 }), 1_000),
    ).toEqual({ positionMs: 12_500, atMs: 900, rate: 1.5, paused: false });
  });

  it("never dates a sample in the future", () => {
    expect(snapshotFromPlayback(yt({ sentAtMs: 5_000 }), 1_000).atMs).toBe(1_000);
  });

  it("pauses the clock while paused or during an ad", () => {
    expect(snapshotFromPlayback(yt({ paused: true }), 1).paused).toBe(true);
    expect(snapshotFromPlayback(yt({ isAd: true }), 1).paused).toBe(true);
  });
});

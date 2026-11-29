import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LookupOutcome } from "./lookup.js";
import type { NowPlaying } from "./nowPlaying.js";
import type { AbortSignalLike } from "./lrclib.js";
import { LookupCancelledError } from "./resolve.js";
import { trackFromPlayback, type TrackInfo } from "./track.js";
import { createTrackController, type TrackState } from "./trackController.js";

function np(title: string, overrides: Partial<NowPlaying> = {}): NowPlaying {
  return {
    sourceAppId: "Chrome",
    title,
    artist: "Artist",
    albumTitle: "",
    albumArtist: "",
    durationMs: 200_000,
    positionMs: 0,
    positionUpdatedAtMs: null,
    playbackStatus: "playing",
    playbackRate: 1,
    ...overrides,
  };
}

const found = (id: number): LookupOutcome => ({
  status: "found",
  source: "network",
  entry: {
    lrclibId: id,
    trackName: `T${id}`,
    artistName: "Artist",
    durationSec: 200,
    synced: "[00:01.00]hi",
    plain: null,
    strategy: "get",
    score: 0.9,
    fetchedAt: 0,
  },
});

interface Pending {
  track: TrackInfo;
  signal: AbortSignalLike;
  resolve: (o: LookupOutcome) => void;
  reject: (e: unknown) => void;
}

function setup() {
  const pending: Pending[] = [];
  const states: TrackState[] = [];
  let t = 0;
  const controller = createTrackController({
    lookup: (track, signal) =>
      new Promise<LookupOutcome>((resolve, reject) =>
        pending.push({ track, signal, resolve, reject }),
      ),
    onChange: (s) => states.push(s),
    now: () => t,
    settleMs: 400,
    flapMs: 2_000,
  });
  return {
    controller,
    pending,
    states,
    advance: async (ms: number) => {
      t += ms;
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createTrackController", () => {
  it("shows searching immediately, then looks up after the settle delay", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    expect(states.at(-1)).toMatchObject({
      status: "searching",
      lyrics: { kind: "searching", query: "Song A – Artist" },
    });
    expect(pending).toHaveLength(0);
    await advance(400);
    expect(pending).toHaveLength(1);
    pending[0]?.resolve(found(1));
    await advance(0);
    expect(states.at(-1)).toMatchObject({
      status: "found",
      lyrics: { kind: "synced" },
      match: { lrclibId: 1, strategy: "get", source: "network" },
    });
  });

  it("ignores repeated updates of the same track (position changes etc.)", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    controller.update(np("Artist - Song A", { positionMs: 5_000 }));
    controller.update(np("Artist - Song A (Official Video)")); // same cleaned key
    await advance(400);
    expect(pending).toHaveLength(1);
    expect(states).toHaveLength(1);
  });

  it("skipping quickly through tracks only looks up the last one", async () => {
    const { controller, pending, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(100);
    controller.update(np("Artist - Song B"));
    await advance(100);
    controller.update(np("Artist - Song C"));
    await advance(400);
    expect(pending.map((p) => p.track.title)).toEqual(["Song C"]);
  });

  it("metadata trickling in (duration arrives later) costs one lookup", async () => {
    const { controller, pending, advance } = setup();
    controller.update(np("Artist - Song A", { durationMs: null }));
    await advance(150);
    controller.update(np("Artist - Song A"));
    await advance(400);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.track.durationSec).toBe(200);
  });

  it("cancels an in-flight lookup when the track changes and discards its result", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400);
    const first = pending[0];
    controller.update(np("Artist - Song B"));
    expect(first?.signal.aborted).toBe(true);
    first?.resolve(found(1));
    await advance(0);
    expect(states.at(-1)).toMatchObject({ status: "searching", track: { title: "Song B" } });
    await advance(400);
    pending[1]?.resolve(found(2));
    await advance(0);
    expect(states.at(-1)).toMatchObject({ status: "found", match: { lrclibId: 2 } });
  });

  it("restores the previous result when the old key comes back within 2 s (flapping)", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400);
    pending[0]?.resolve(found(1));
    await advance(0);

    controller.update(np("Advertisement")); // brief blip, shorter than the settle delay
    await advance(300);
    controller.update(np("Artist - Song A"));
    expect(states.at(-1)).toMatchObject({ status: "found", match: { lrclibId: 1 } });
    await advance(1_000);
    // only the original lookup ran; the blip was cancelled before its settle delay ended
    expect(pending).toHaveLength(1);
  });

  it("restores the previous result even if the blip's own lookup had started", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400);
    pending[0]?.resolve(found(1));
    await advance(0);

    controller.update(np("Advertisement"));
    await advance(1_500); // blip lookup starts after 400 ms
    controller.update(np("Artist - Song A"));
    expect(pending[1]?.signal.aborted).toBe(true);
    expect(states.at(-1)).toMatchObject({ status: "found", match: { lrclibId: 1 } });
    await advance(1_000);
    expect(pending).toHaveLength(2); // no third lookup for Song A
  });

  it("looks up again when the old key returns after the flap window", async () => {
    const { controller, pending, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400);
    pending[0]?.resolve(found(1));
    await advance(0);
    controller.update(np("Artist - Song B"));
    await advance(2_500);
    controller.update(np("Artist - Song A"));
    await advance(400);
    expect(pending.map((p) => p.track.title)).toEqual(["Song A", "Song B", "Song A"]);
  });

  it("does not restore an unfinished lookup when flapping back", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400); // lookup A in flight
    controller.update(np("Artist - Song B"));
    await advance(200);
    controller.update(np("Artist - Song A"));
    expect(states.at(-1)?.status).toBe("searching");
    await advance(400);
    expect(pending.map((p) => p.track.title)).toEqual(["Song A", "Song A"]);
  });

  it("goes idle when the session disappears", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    controller.update(null);
    expect(states.at(-1)).toMatchObject({ status: "idle", lyrics: { kind: "idle" }, track: null });
    await advance(1_000);
    expect(pending).toHaveLength(0);
  });

  it("reports not-found with the query", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Obscure"));
    await advance(400);
    pending[0]?.resolve({ status: "not-found", source: "network" });
    await advance(0);
    expect(states.at(-1)).toMatchObject({
      status: "not-found",
      lyrics: { kind: "not-found", query: "Obscure – Artist" },
    });
  });

  it("reports errors but not cancellations", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400);
    pending[0]?.reject(new Error("offline"));
    await advance(0);
    expect(states.at(-1)).toMatchObject({
      status: "error",
      lyrics: { kind: "error", message: "offline" },
    });

    controller.update(np("Artist - Song B"));
    await advance(400);
    pending[1]?.reject(new LookupCancelledError());
    await advance(0);
    expect(states.at(-1)?.status).toBe("searching");
  });

  it("stops emitting after dispose", async () => {
    const { controller, pending, states, advance } = setup();
    controller.update(np("Artist - Song A"));
    await advance(400);
    controller.dispose();
    pending[0]?.resolve(found(1));
    await advance(0);
    expect(states.at(-1)?.status).toBe("searching");
  });
});

describe("createTrackController with extension tracks", () => {
  const update = (meta?: { title: string; artist: string }) => ({
    type: "playback" as const,
    protocolVersion: 1 as const,
    source: "extension" as const,
    tabId: 1,
    videoId: "BddP6PYo2gs",
    url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
    title: "Kesariya | Brahmastra",
    channel: "Sony Music India",
    durationSec: 268,
    positionSec: 0,
    playbackRate: 1,
    paused: false,
    isAd: false,
    sentAtMs: 0,
    ...(meta ? { cleanMeta: meta } : {}),
  });

  it("restarts a pending lookup when clean metadata arrives for the same video", async () => {
    const { controller, pending, advance } = setup();
    controller.setTrack(trackFromPlayback(update()));
    await advance(100);
    controller.setTrack(trackFromPlayback(update({ title: "Kesariya", artist: "Arijit Singh" })));
    await advance(400);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.track.input.cleanMeta).toEqual({
      title: "Kesariya",
      artist: "Arijit Singh",
    });
  });

  it("reload() looks the current track up again", async () => {
    const { controller, pending, states, advance } = setup();
    controller.setTrack(trackFromPlayback(update()));
    await advance(400);
    pending[0]?.resolve(found(1));
    await advance(0);
    controller.reload();
    expect(states.at(-1)?.status).toBe("searching");
    await advance(400);
    expect(pending).toHaveLength(2);
    pending[1]?.resolve(found(2));
    await advance(0);
    expect(states.at(-1)?.match?.lrclibId).toBe(2);
  });

  it("a suppressed track shows nothing", async () => {
    const { controller, pending, states, advance } = setup();
    controller.setTrack(trackFromPlayback(update()));
    await advance(400);
    pending[0]?.resolve({ status: "suppressed" });
    await advance(0);
    expect(states.at(-1)).toMatchObject({ status: "suppressed", lyrics: { kind: "idle" } });
  });
});

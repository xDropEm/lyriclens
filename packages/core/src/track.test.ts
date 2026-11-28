import { describe, expect, it } from "vitest";
import type { NowPlaying } from "./nowPlaying.js";
import {
  buildTrackKey,
  isBrowserSource,
  snapshotFromNowPlaying,
  trackFromNowPlaying,
} from "./track.js";

function np(overrides: Partial<NowPlaying> = {}): NowPlaying {
  return {
    sourceAppId: "Chrome",
    title: "Ed Sheeran - Shape of You (Official Music Video)",
    artist: "Ed Sheeran",
    albumTitle: "",
    albumArtist: "",
    durationMs: 263_400,
    positionMs: 10_000,
    positionUpdatedAtMs: 1_000_000,
    playbackStatus: "playing",
    playbackRate: 1,
    ...overrides,
  };
}

describe("isBrowserSource", () => {
  it.each(["Chrome", "MSEdge", "Brave", "Opera", "308046B0AF4A39CB", "Vivaldi.UMOFRIN8F2"])(
    "%s is a browser",
    (id) => expect(isBrowserSource(id)).toBe(true),
  );

  it.each([
    "Spotify.exe",
    "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify",
    "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic",
    "foobar2000.exe",
  ])("%s is not a browser", (id) => expect(isBrowserSource(id)).toBe(false));
});

describe("trackFromNowPlaying", () => {
  it("returns null without a session or title", () => {
    expect(trackFromNowPlaying(null)).toBeNull();
    expect(trackFromNowPlaying(np({ title: "   " }))).toBeNull();
  });

  it("cleans YouTube titles from browsers using the channel name", () => {
    const t = trackFromNowPlaying(np());
    expect(t).toMatchObject({
      title: "Shape of You",
      artist: "Ed Sheeran",
      durationSec: 263,
      titleCleaned: true,
      query: "Shape of You – Ed Sheeran",
      input: {
        rawTitle: "Ed Sheeran - Shape of You (Official Music Video)",
        channel: "Ed Sheeran",
        durationSec: 263,
      },
    });
    expect(t?.input.titleIsClean).toBeUndefined();
  });

  it("does not treat a label channel as artist", () => {
    const t = trackFromNowPlaying(
      np({
        title: "Kesariya - Brahmastra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh",
        artist: "Sony Music India",
      }),
    );
    expect(t?.title).toBe("Kesariya");
    expect(t?.artist).toBeNull();
    expect(t?.query).toBe("Kesariya");
  });

  it("uses metadata as-is for non-browser apps", () => {
    const t = trackFromNowPlaying(
      np({
        sourceAppId: "Spotify.exe",
        title: "Shape of You",
        artist: "Ed Sheeran",
        albumTitle: "÷ (Deluxe)",
      }),
    );
    expect(t).toMatchObject({
      title: "Shape of You",
      artist: "Ed Sheeran",
      titleCleaned: false,
      input: {
        rawTitle: "Shape of You",
        artist: "Ed Sheeran",
        album: "÷ (Deluxe)",
        titleIsClean: true,
      },
    });
  });

  it("does not clean Spotify titles that contain separators", () => {
    const t = trackFromNowPlaying(
      np({
        sourceAppId: "Spotify.exe",
        title: "Hey Jude - Remastered 2015",
        artist: "The Beatles",
      }),
    );
    expect(t?.title).toBe("Hey Jude - Remastered 2015");
  });

  it("omits duration when unknown", () => {
    const t = trackFromNowPlaying(np({ durationMs: null }));
    expect(t?.durationSec).toBeNull();
    expect(t?.input.durationSec).toBeUndefined();
    expect(t?.key.endsWith("|-")).toBe(true);
  });
});

describe("buildTrackKey", () => {
  it("combines source, normalised title/artist and rounded duration", () => {
    expect(buildTrackKey("Chrome", "Shape of You!", "Ed Sheeran", 263.4)).toBe(
      "chrome|shape of you|ed sheeran|263",
    );
  });

  it("is stable across noise in the raw title", () => {
    const a = trackFromNowPlaying(
      np({ title: "Ed Sheeran - Shape of You (Official Music Video)" }),
    );
    const b = trackFromNowPlaying(np({ title: "Ed Sheeran - Shape Of You [Official Video]" }));
    expect(a?.key).toBe(b?.key);
  });

  it("differs per source app and duration", () => {
    const chrome = trackFromNowPlaying(np());
    expect(trackFromNowPlaying(np({ sourceAppId: "MSEdge" }))?.key).not.toBe(chrome?.key);
    expect(trackFromNowPlaying(np({ durationMs: 120_000 }))?.key).not.toBe(chrome?.key);
  });

  it("ignores sub-second duration jitter", () => {
    expect(trackFromNowPlaying(np({ durationMs: 263_100 }))?.key).toBe(
      trackFromNowPlaying(np({ durationMs: 263_400 }))?.key,
    );
  });
});

describe("snapshotFromNowPlaying", () => {
  it("maps position, sample time, rate and paused", () => {
    expect(snapshotFromNowPlaying(np(), 1_000_500)).toEqual({
      positionMs: 10_000,
      atMs: 1_000_000,
      rate: 1,
      paused: false,
    });
    expect(snapshotFromNowPlaying(np({ playbackStatus: "paused" }), 1_000_500)?.paused).toBe(true);
  });

  it("uses now when the sample time is unknown, and never a future time", () => {
    expect(snapshotFromNowPlaying(np({ positionUpdatedAtMs: null }), 5)?.atMs).toBe(5);
    expect(snapshotFromNowPlaying(np({ positionUpdatedAtMs: 9_999_999 }), 1_000)?.atMs).toBe(1_000);
  });

  it("defaults a missing or zero rate to 1", () => {
    expect(snapshotFromNowPlaying(np({ playbackRate: null }), 0)?.rate).toBe(1);
    expect(snapshotFromNowPlaying(np({ playbackRate: 0 }), 0)?.rate).toBe(1);
  });

  it("returns null without a position", () => {
    expect(snapshotFromNowPlaying(np({ positionMs: null }), 0)).toBeNull();
  });
});

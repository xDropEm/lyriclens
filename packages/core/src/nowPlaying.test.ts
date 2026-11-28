import { describe, expect, it } from "vitest";
import { estimatePositionMs, type NowPlaying } from "./nowPlaying.js";

const base: NowPlaying = {
  sourceAppId: "Chrome",
  title: "Kesariya",
  artist: "Arijit Singh",
  albumTitle: "",
  albumArtist: "",
  durationMs: 268_000,
  positionMs: 30_000,
  positionUpdatedAtMs: 1_000_000,
  playbackStatus: "playing",
  playbackRate: 1,
};

describe("estimatePositionMs", () => {
  it("counts forward while playing", () => {
    expect(estimatePositionMs(base, 1_002_500)).toBe(32_500);
  });

  it("applies the playback rate", () => {
    expect(estimatePositionMs({ ...base, playbackRate: 1.5 }, 1_002_000)).toBe(33_000);
  });

  it("treats a missing rate as 1", () => {
    expect(estimatePositionMs({ ...base, playbackRate: null }, 1_001_000)).toBe(31_000);
  });

  it("does not move while paused, stopped or unknown", () => {
    for (const playbackStatus of ["paused", "stopped", "unknown"] as const) {
      expect(estimatePositionMs({ ...base, playbackStatus }, 1_100_000)).toBe(30_000);
    }
  });

  it("returns positionMs when the update timestamp is missing", () => {
    expect(estimatePositionMs({ ...base, positionUpdatedAtMs: null }, 2_000_000)).toBe(30_000);
  });

  it("returns null without a position", () => {
    expect(estimatePositionMs({ ...base, positionMs: null }, 1_000_500)).toBeNull();
  });

  it("clamps to the duration", () => {
    expect(estimatePositionMs(base, 9_999_999_999)).toBe(268_000);
  });

  it("does not clamp when the duration is unknown", () => {
    expect(estimatePositionMs({ ...base, durationMs: null }, 1_300_000)).toBe(330_000);
  });

  it("ignores clock skew into the past", () => {
    expect(estimatePositionMs(base, 900_000)).toBe(30_000);
  });

  it("never goes below zero", () => {
    expect(estimatePositionMs({ ...base, positionMs: -500, playbackStatus: "paused" }, 0)).toBe(0);
  });
});

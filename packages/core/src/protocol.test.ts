import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  currentPositionSec,
  isBye,
  isHello,
  isPlaybackUpdate,
  parseExtensionMessage,
  type PlaybackUpdate,
} from "./protocol.js";

const update: PlaybackUpdate = {
  type: "playback",
  source: "extension",
  tabId: 42,
  videoId: "BddP6PYo2gs",
  url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
  title: "Kesariya - Brahmastra | Ranbir Kapoor | Alia Bhatt",
  channel: "Sony Music India",
  durationSec: 268,
  positionSec: 30,
  playbackRate: 1,
  paused: false,
  isAd: false,
  sentAtMs: 1_000_000,
};

describe("protocol guards", () => {
  it("exposes a protocol version", () => {
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it("accepts a valid playback update, with and without cleanMeta", () => {
    expect(isPlaybackUpdate(update)).toBe(true);
    expect(
      isPlaybackUpdate({ ...update, cleanMeta: { title: "Kesariya", artist: "Arijit Singh" } }),
    ).toBe(true);
    expect(
      isPlaybackUpdate({
        ...update,
        cleanMeta: { title: "Kesariya", artist: "Arijit Singh", album: "Brahmastra" },
      }),
    ).toBe(true);
  });

  it("rejects playback updates with missing or wrong fields", () => {
    const missing: Record<string, unknown> = { ...update };
    delete missing["paused"];
    expect(isPlaybackUpdate(missing)).toBe(false);
    expect(isPlaybackUpdate({ ...update, positionSec: "30" })).toBe(false);
    expect(isPlaybackUpdate({ ...update, positionSec: Number.NaN })).toBe(false);
    expect(isPlaybackUpdate({ ...update, source: "page" })).toBe(false);
    expect(isPlaybackUpdate({ ...update, cleanMeta: { title: "x" } })).toBe(false);
  });

  it("validates hello and bye", () => {
    expect(isHello({ type: "hello", token: "abc", extVersion: "0.1.0" })).toBe(true);
    expect(isHello({ type: "hello", token: 1, extVersion: "0.1.0" })).toBe(false);
    expect(isBye({ type: "bye" })).toBe(true);
    expect(isBye({ type: "bye", tabId: 42, reason: "tab-closed" })).toBe(true);
    expect(isBye({ type: "bye", tabId: "42" })).toBe(false);
  });

  it("parses JSON strings and objects", () => {
    expect(parseExtensionMessage(JSON.stringify(update))).toEqual(update);
    expect(parseExtensionMessage({ type: "bye" })).toEqual({ type: "bye" });
  });

  it("returns null for invalid JSON or unknown messages", () => {
    expect(parseExtensionMessage("{not json")).toBeNull();
    expect(parseExtensionMessage({ type: "unknown" })).toBeNull();
    expect(parseExtensionMessage(null)).toBeNull();
    expect(parseExtensionMessage([update])).toBeNull();
  });
});

describe("currentPositionSec", () => {
  it("extrapolates while playing", () => {
    expect(currentPositionSec(update, update.sentAtMs + 2_500)).toBeCloseTo(32.5, 5);
  });

  it("accounts for playback rate", () => {
    expect(
      currentPositionSec({ ...update, playbackRate: 1.5 }, update.sentAtMs + 2_000),
    ).toBeCloseTo(33, 5);
  });

  it("does not move while paused or during ads", () => {
    expect(currentPositionSec({ ...update, paused: true }, update.sentAtMs + 10_000)).toBe(30);
    expect(currentPositionSec({ ...update, isAd: true }, update.sentAtMs + 10_000)).toBe(30);
  });

  it("ignores clock skew into the past and clamps at duration", () => {
    expect(currentPositionSec(update, update.sentAtMs - 5_000)).toBe(30);
    expect(currentPositionSec(update, update.sentAtMs + 10_000_000)).toBe(268);
  });
});

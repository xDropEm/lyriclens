import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  currentPositionSec,
  isBye,
  isHello,
  isPing,
  isPlaybackUpdate,
  isValidToken,
  parseDesktopMessage,
  parseExtensionMessage,
  type PlaybackUpdate,
} from "./protocol.js";

const TOKEN = "a".repeat(64);

const update: PlaybackUpdate = {
  type: "playback",
  protocolVersion: 1,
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

  it("requires protocolVersion 1 on every client message", () => {
    const noVersion: Record<string, unknown> = { ...update };
    delete noVersion["protocolVersion"];
    expect(isPlaybackUpdate(noVersion)).toBe(false);
    expect(isPlaybackUpdate({ ...update, protocolVersion: 2 })).toBe(false);
    expect(isHello({ type: "hello", token: TOKEN, extVersion: "0.1.0" })).toBe(false);
    expect(isBye({ type: "bye" })).toBe(false);
  });

  it("validates hello tokens: 64 lowercase hex characters", () => {
    const hello = { type: "hello", protocolVersion: 1, token: TOKEN, extVersion: "0.1.0" };
    expect(isHello(hello)).toBe(true);
    expect(isHello({ ...hello, token: "abc" })).toBe(false);
    expect(isHello({ ...hello, token: "A".repeat(64) })).toBe(false);
    expect(isHello({ ...hello, token: 1 })).toBe(false);
    expect(isValidToken("0123456789abcdef".repeat(4))).toBe(true);
    expect(isValidToken("g".repeat(64))).toBe(false);
  });

  it("validates bye", () => {
    expect(isBye({ type: "bye", protocolVersion: 1 })).toBe(true);
    expect(isBye({ type: "bye", protocolVersion: 1, tabId: 42, reason: "tab-closed" })).toBe(true);
    expect(isBye({ type: "bye", protocolVersion: 1, tabId: "42" })).toBe(false);
  });

  it("parses JSON strings and objects", () => {
    expect(parseExtensionMessage(JSON.stringify(update))).toEqual(update);
    expect(parseExtensionMessage({ type: "bye", protocolVersion: 1 })).toEqual({
      type: "bye",
      protocolVersion: 1,
    });
  });

  it("returns null for invalid JSON or unknown messages", () => {
    expect(parseExtensionMessage("{not json")).toBeNull();
    expect(parseExtensionMessage({ type: "unknown", protocolVersion: 1 })).toBeNull();
    expect(parseExtensionMessage(null)).toBeNull();
    expect(parseExtensionMessage([update])).toBeNull();
  });
});

describe("parseDesktopMessage", () => {
  it("parses every server message", () => {
    expect(
      parseDesktopMessage('{"type":"welcome","protocolVersion":1,"status":"pending"}'),
    ).toEqual({
      type: "welcome",
      protocolVersion: 1,
      status: "pending",
    });
    expect(parseDesktopMessage('{"type":"paired","protocolVersion":1}')?.type).toBe("paired");
    expect(
      parseDesktopMessage('{"type":"rejected","protocolVersion":1,"reason":"denied"}'),
    ).toMatchObject({ reason: "denied" });
    expect(
      parseDesktopMessage(
        '{"type":"error","protocolVersion":1,"code":"too-large","message":"frame over 16 KB"}',
      ),
    ).toMatchObject({ code: "too-large" });
  });

  it("rejects malformed or other-version frames", () => {
    expect(parseDesktopMessage("nope")).toBeNull();
    expect(parseDesktopMessage('{"type":"paired","protocolVersion":2}')).toBeNull();
    expect(parseDesktopMessage('{"type":"welcome","protocolVersion":1,"status":"x"}')).toBeNull();
    expect(parseDesktopMessage('{"type":"other","protocolVersion":1}')).toBeNull();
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

describe("keepalive", () => {
  it("validates ping and parses pong", () => {
    expect(isPing({ type: "ping", protocolVersion: 1 })).toBe(true);
    expect(isPing({ type: "ping" })).toBe(false);
    expect(parseExtensionMessage('{"type":"ping","protocolVersion":1}')).toEqual({
      type: "ping",
      protocolVersion: 1,
    });
    expect(parseDesktopMessage('{"type":"pong","protocolVersion":1}')).toEqual({
      type: "pong",
      protocolVersion: 1,
    });
  });
});

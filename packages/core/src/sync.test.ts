import { describe, expect, it } from "vitest";
import type { LrcLine } from "./lrc.js";
import { DEFAULT_OVERLAY_SETTINGS, formatOffset, lyricsScript, romanizeLyrics } from "./overlay.js";
import {
  currentLineIndex,
  durationGapSec,
  lineFontScale,
  lineWindow,
  offsetForFirstLineNow,
  plainScrollFraction,
  shouldSuggestOffset,
} from "./sync.js";

const lines: LrcLine[] = [
  { timeMs: 1_000, text: "one" },
  { timeMs: 2_000, text: "two" },
  { timeMs: 3_000, text: "" },
  { timeMs: 4_000, text: "four" },
];

describe("currentLineIndex", () => {
  it("matches lineAt without offset", () => {
    expect(currentLineIndex(lines, 500, 0)).toBe(-1);
    expect(currentLineIndex(lines, 2_500, 0)).toBe(1);
  });

  it("positive offset shows lyrics later", () => {
    // At 2.1 s with +250 ms offset we are effectively at 1.85 s -> still line 0.
    expect(currentLineIndex(lines, 2_100, 250)).toBe(0);
    expect(currentLineIndex(lines, 2_250, 250)).toBe(1);
  });

  it("negative offset shows lyrics earlier", () => {
    expect(currentLineIndex(lines, 1_800, -250)).toBe(1);
  });

  it("returns the empty gap line index", () => {
    expect(currentLineIndex(lines, 3_500, 0)).toBe(2);
  });
});

describe("lineWindow", () => {
  it("returns prev / current / next", () => {
    expect(lineWindow(lines, 1, 1, 1)).toEqual([
      { index: 0, slot: -1, line: lines[0] },
      { index: 1, slot: 0, line: lines[1] },
      { index: 2, slot: 1, line: lines[2] },
    ]);
  });

  it("pads before the first line", () => {
    const w = lineWindow(lines, -1, 1, 1);
    expect(w.map((s) => s.line)).toEqual([null, null, lines[0]]);
  });

  it("pads at the end", () => {
    const w = lineWindow(lines, 3, 2, 2);
    expect(w.map((s) => s.line?.text ?? null)).toEqual(["two", "", "four", null, null]);
    expect(w.map((s) => s.slot)).toEqual([-2, -1, 0, 1, 2]);
  });

  it("supports zero context lines", () => {
    expect(lineWindow(lines, 0, 0, 0)).toEqual([{ index: 0, slot: 0, line: lines[0] }]);
  });
});

describe("plainScrollFraction", () => {
  it("is linear and clamped", () => {
    expect(plainScrollFraction(0, 180_000)).toBe(0);
    expect(plainScrollFraction(90_000, 180_000)).toBe(0.5);
    expect(plainScrollFraction(200_000, 180_000)).toBe(1);
    expect(plainScrollFraction(-5, 180_000)).toBe(0);
  });

  it("is 0 when duration is unknown", () => {
    expect(plainScrollFraction(10_000, null)).toBe(0);
    expect(plainScrollFraction(10_000, 0)).toBe(0);
  });
});

describe("lineFontScale", () => {
  it("keeps normal lines at full size", () => {
    expect(lineFontScale("Short line")).toBe(1);
    expect(lineFontScale("x".repeat(48))).toBe(1);
  });

  it("shrinks long lines step by step to a minimum", () => {
    expect(lineFontScale("x".repeat(60))).toBe(0.92);
    expect(lineFontScale("x".repeat(75))).toBe(0.85);
    expect(lineFontScale("x".repeat(200))).toBe(0.75);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(lineFontScale("😀".repeat(48))).toBe(1);
  });
});

describe("formatOffset", () => {
  it.each([
    [500, "Offset +0.50 s"],
    [-1_250, "Offset -1.25 s"],
    [0, "Offset 0.00 s"],
    [250, "Offset +0.25 s"],
  ])("%d -> %s", (ms, text) => {
    expect(formatOffset(ms)).toBe(text);
  });
});

describe("offsetForFirstLineNow", () => {
  const withIntroGap: LrcLine[] = [
    { timeMs: 0, text: "" },
    { timeMs: 8_630, text: "first sung line" },
    { timeMs: 11_840, text: "second" },
  ];

  it("aligns the first sung line with the current position", () => {
    // Video has ~54 s of intro: singing starts at 62.63 s.
    expect(offsetForFirstLineNow(withIntroGap, 62_630)).toBe(54_000);
  });

  it("can produce a negative offset", () => {
    expect(offsetForFirstLineNow(withIntroGap, 5_000)).toBe(-3_630);
  });

  it("skips leading empty lines and returns null without sung lines", () => {
    expect(offsetForFirstLineNow([{ timeMs: 1_000, text: " " }], 2_000)).toBeNull();
    expect(offsetForFirstLineNow([], 2_000)).toBeNull();
  });

  it("works together with currentLineIndex", () => {
    const offset = offsetForFirstLineNow(withIntroGap, 62_630) ?? 0;
    expect(currentLineIndex(withIntroGap, 62_630, offset)).toBe(1);
    expect(currentLineIndex(withIntroGap, 62_000, offset)).toBe(0);
  });
});

describe("durationGapSec", () => {
  it("is positive when the video is longer", () => {
    expect(durationGapSec(285, 231)).toBe(54);
    expect(durationGapSec(200, 203.4)).toBe(-3);
  });

  it("is null when a duration is unknown", () => {
    expect(durationGapSec(null, 231)).toBeNull();
    expect(durationGapSec(285, 0)).toBeNull();
  });
});

describe("romanizeLyrics / lyricsScript", () => {
  const synced = {
    kind: "synced" as const,
    lines: [
      { timeMs: 1_000, text: "केसरिया तेरा इश्क़ है पिया" },
      { timeMs: 2_000, text: "" },
      { timeMs: 3_000, text: "Oh oh" },
    ],
  };

  it("romanizes synced lines and keeps timings", () => {
    expect(romanizeLyrics(synced)).toEqual({
      kind: "synced",
      lines: [
        { timeMs: 1_000, text: "Kesariya tera ishq hai piya" },
        { timeMs: 2_000, text: "" },
        { timeMs: 3_000, text: "Oh oh" },
      ],
    });
  });

  it("romanizes plain text and leaves status states alone", () => {
    expect(romanizeLyrics({ kind: "plain", text: "दिल", durationMs: 1 })).toEqual({
      kind: "plain",
      text: "Dil",
      durationMs: 1,
    });
    expect(romanizeLyrics({ kind: "instrumental" })).toEqual({ kind: "instrumental" });
  });

  it("reports the original script", () => {
    expect(lyricsScript(synced)).toBe("devanagari");
    expect(lyricsScript({ kind: "plain", text: "دل دیوانہ", durationMs: null })).toBe("arabic");
    expect(lyricsScript({ kind: "idle" })).toBe("none");
  });

  it("romanizes by default", () => {
    expect(DEFAULT_OVERLAY_SETTINGS.romanize).toBe(true);
  });
});

describe("shouldSuggestOffset", () => {
  it("suggests only when the video is more than 8 s longer", () => {
    expect(shouldSuggestOffset(260, 250)).toBe(true);
    expect(shouldSuggestOffset(258, 250)).toBe(false);
    expect(shouldSuggestOffset(240, 250)).toBe(false);
    expect(shouldSuggestOffset(null, 250)).toBe(false);
    expect(shouldSuggestOffset(260, null)).toBe(false);
  });
});

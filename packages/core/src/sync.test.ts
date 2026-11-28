import { describe, expect, it } from "vitest";
import type { LrcLine } from "./lrc.js";
import { formatOffset } from "./overlay.js";
import { currentLineIndex, lineFontScale, lineWindow, plainScrollFraction } from "./sync.js";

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

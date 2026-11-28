import { describe, expect, it } from "vitest";
import { createClock, type PlaybackSnapshot } from "./clock.js";

const playing = (positionMs: number, atMs: number, rate = 1): PlaybackSnapshot => ({
  positionMs,
  atMs,
  rate,
  paused: false,
});

describe("createClock", () => {
  it("returns null before the first snapshot", () => {
    expect(createClock().estimatedPositionMs(1_000)).toBeNull();
  });

  it("snaps to the first snapshot and extrapolates", () => {
    const c = createClock();
    c.update(playing(10_000, 1_000), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(10_000);
    expect(c.estimatedPositionMs(3_500)).toBe(12_500);
  });

  it("accounts for the time between sampling and update", () => {
    const c = createClock();
    c.update(playing(10_000, 1_000), 1_200);
    expect(c.estimatedPositionMs(1_200)).toBe(10_200);
  });

  it("applies the playback rate", () => {
    const c = createClock();
    c.update(playing(0, 0, 1.5), 0);
    expect(c.estimatedPositionMs(2_000)).toBe(3_000);
  });

  it("holds still while paused", () => {
    const c = createClock();
    c.update({ positionMs: 5_000, atMs: 0, rate: 1, paused: true }, 0);
    expect(c.estimatedPositionMs(10_000)).toBe(5_000);
  });

  it("blends a small correction gradually instead of jumping", () => {
    const c = createClock({ smoothMs: 500, snapThresholdMs: 300 });
    c.update(playing(0, 0), 0);
    // At t=1000 we show 1000; the source says 1200 (200 ms ahead).
    c.update(playing(1_200, 1_000), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(1_000); // no jump at the moment of update
    expect(c.estimatedPositionMs(1_250)).toBeCloseTo(1_350, 5); // half corrected: 1450 - 100
    expect(c.estimatedPositionMs(1_500)).toBe(1_700); // fully corrected
    expect(c.estimatedPositionMs(2_000)).toBe(2_200);
  });

  it("blends a small backwards correction without going backwards", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    c.update(playing(900, 1_000), 1_000); // 100 ms behind what we show
    let last = c.estimatedPositionMs(1_000) ?? 0;
    for (let t = 1_010; t <= 1_600; t += 10) {
      const p = c.estimatedPositionMs(t) ?? 0;
      expect(p).toBeGreaterThanOrEqual(last);
      last = p;
    }
    expect(c.estimatedPositionMs(1_600)).toBe(1_500);
  });

  it("snaps on a large forward jump (seek)", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    c.update(playing(60_000, 1_000), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(60_000);
  });

  it("snaps on a backwards seek", () => {
    const c = createClock();
    c.update(playing(60_000, 0), 0);
    c.update(playing(5_000, 1_000), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(5_000);
  });

  it("snaps exactly at the threshold", () => {
    const c = createClock({ snapThresholdMs: 300 });
    c.update(playing(0, 0), 0);
    c.update(playing(1_300, 1_000), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(1_300);
  });

  it("snaps on pause and on resume", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    c.update({ positionMs: 1_100, atMs: 1_000, rate: 1, paused: true }, 1_000);
    expect(c.estimatedPositionMs(5_000)).toBe(1_100);
    c.update(playing(1_150, 6_000), 6_000);
    expect(c.estimatedPositionMs(6_000)).toBe(1_150);
  });

  it("snaps on a rate change", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    c.update(playing(1_100, 1_000, 1.5), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(1_100);
    expect(c.estimatedPositionMs(2_000)).toBe(2_600);
  });

  it("converges under repeated jittery updates", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    const noise = [120, -80, 150, -140, 60, -20, 100, -100];
    noise.forEach((n, i) => {
      const t = (i + 1) * 1_000;
      c.update(playing(t + n, t), t);
      // the estimate never strays far from the truth
      expect(Math.abs((c.estimatedPositionMs(t + 250) ?? 0) - (t + 250))).toBeLessThan(300);
    });
    c.update(playing(10_000, 10_000), 10_000);
    expect(c.estimatedPositionMs(10_600)).toBe(10_600);
  });

  it("never returns a negative position", () => {
    const c = createClock();
    c.update(playing(-500, 0), 0);
    expect(c.estimatedPositionMs(0)).toBe(0);
  });

  it("reset forgets the snapshot", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    c.reset();
    expect(c.estimatedPositionMs(100)).toBeNull();
  });

  it("with smoothMs 0, small corrections apply immediately", () => {
    const c = createClock({ smoothMs: 0 });
    c.update(playing(0, 0), 0);
    c.update(playing(1_200, 1_000), 1_000);
    expect(c.estimatedPositionMs(1_000)).toBe(1_200);
  });
});

describe("createClock update result", () => {
  it("reports initial, smooth and snap with drift", () => {
    const c = createClock();
    expect(c.update(playing(0, 0), 0)).toEqual({ action: "initial", driftMs: null });
    expect(c.update(playing(1_120, 1_000), 1_000)).toEqual({ action: "smooth", driftMs: 120 });
    const seek = c.update(playing(60_000, 2_000), 2_000);
    expect(seek.action).toBe("snap");
    // the earlier +120 ms correction is fully blended in by t=2000, so we showed 2120
    expect(seek.driftMs).toBe(60_000 - 2_120);
  });

  it("reports pause as a snap", () => {
    const c = createClock();
    c.update(playing(0, 0), 0);
    expect(c.update({ positionMs: 1_000, atMs: 1_000, rate: 1, paused: true }, 1_000).action).toBe(
      "snap",
    );
  });
});

/**
 * Playback clock: turns occasional playback snapshots into a smooth position estimate.
 *
 * Small disagreements between our estimate and a new snapshot (< snapThresholdMs) are
 * corrected gradually over `smoothMs`, so the lyrics never visibly jump on jittery
 * position reports. Large disagreements (seeks), pause/resume and rate changes snap.
 */

export interface PlaybackSnapshot {
  /** Position at `atMs`. */
  positionMs: number;
  /** Wall-clock time (same clock as `nowMs`) when the position was sampled. */
  atMs: number;
  rate: number;
  paused: boolean;
}

export interface ClockOptions {
  /** Duration over which small corrections are blended in. Default 500 ms. */
  smoothMs?: number;
  /** Differences at or above this snap immediately. Default 300 ms. */
  snapThresholdMs?: number;
}

export interface ClockUpdate {
  /** initial = first snapshot; snap = jumped; smooth = blended in gradually. */
  action: "initial" | "snap" | "smooth";
  /** New snapshot's position minus what we were showing at `nowMs` (null on initial). */
  driftMs: number | null;
}

export interface Clock {
  update(snapshot: PlaybackSnapshot, nowMs: number): ClockUpdate;
  /** Estimated position, or null before the first snapshot. */
  estimatedPositionMs(nowMs: number): number | null;
  reset(): void;
}

function rawPosition(s: PlaybackSnapshot, nowMs: number): number {
  const elapsed = s.paused ? 0 : Math.max(0, nowMs - s.atMs) * s.rate;
  return Math.max(0, s.positionMs + elapsed);
}

export function createClock(options: ClockOptions = {}): Clock {
  const smoothMs = Math.max(0, options.smoothMs ?? 500);
  const snapThresholdMs = options.snapThresholdMs ?? 300;

  let snapshot: PlaybackSnapshot | null = null;
  /** Offset added to the raw estimate; decays linearly to 0 between residualAt and +smoothMs. */
  let residual = 0;
  let residualAt = 0;

  function residualAtTime(nowMs: number): number {
    if (residual === 0 || smoothMs === 0) return 0;
    const t = (nowMs - residualAt) / smoothMs;
    if (t >= 1) return 0;
    if (t <= 0) return residual;
    return residual * (1 - t);
  }

  function estimate(nowMs: number): number | null {
    if (!snapshot) return null;
    if (snapshot.paused) return rawPosition(snapshot, nowMs);
    return Math.max(0, rawPosition(snapshot, nowMs) + residualAtTime(nowMs));
  }

  return {
    update(next, nowMs) {
      const prev = snapshot;
      const shown = estimate(nowMs);
      snapshot = next;

      if (prev === null || shown === null) {
        residual = 0;
        return { action: "initial", driftMs: null };
      }
      const diff = rawPosition(next, nowMs) - shown;
      const snap =
        prev.paused !== next.paused ||
        prev.rate !== next.rate ||
        next.paused ||
        Math.abs(diff) >= snapThresholdMs;
      if (snap) {
        residual = 0;
        return { action: "snap", driftMs: diff };
      }
      // Start from where we were showing and blend into the new estimate.
      residual = -diff;
      residualAt = nowMs;
      return { action: "smooth", driftMs: diff };
    },

    estimatedPositionMs: estimate,

    reset() {
      snapshot = null;
      residual = 0;
    },
  };
}

import { lineFontScale, lineWindow, type LrcLine } from "@lyriclens/core";
import type { CSSProperties } from "react";

interface Props {
  lines: readonly LrcLine[];
  index: number;
  linesBefore: number;
  linesAfter: number;
}

/** Scale applied to context lines relative to the current line. */
const CONTEXT_SCALE = 0.6;

/**
 * Vertical distance (in em of the current-line font) from the centre of the current
 * line to slot `n`. A current line may wrap to 2 lines, so the first neighbour sits
 * further away than the next one.
 */
function slotOffsetEm(slot: number): number {
  if (slot === 0) return 0;
  const distance = 2.1 + (Math.abs(slot) - 1) * 1.6;
  return Math.sign(slot) * distance;
}

/**
 * Prev/current/next lines. Every line keeps its React key (its index), so when the
 * current line changes each element only animates `transform`/`opacity` from one slot to
 * the next: no layout work during the transition.
 */
export function SyncedLines({ lines, index, linesBefore, linesAfter }: Props) {
  // One extra hidden slot on each side lets lines fade in/out instead of popping.
  const slots = lineWindow(lines, index, linesBefore + 1, linesAfter + 1);

  return (
    <div className="synced">
      {slots.map(({ index: i, slot, line }) => {
        const intro = line === null && i === -1 && lines.length > 0;
        if (line === null && !intro) return null;
        const text = line?.text ?? "";
        const hidden = slot < -linesBefore || slot > linesAfter;
        const current = slot === 0;
        const scale = current ? 1 : CONTEXT_SCALE;
        const style: CSSProperties = {
          transform: `translateY(calc(-50% + ${slotOffsetEm(slot)}em)) scale(${scale})`,
          opacity: hidden ? 0 : current ? 1 : 0.55,
        };
        const isGap = text === "";
        return (
          <div
            key={i}
            className={`line${current ? " current" : ""}${isGap ? " gap" : ""}`}
            style={style}
          >
            <span className="line-text" style={{ fontSize: `${lineFontScale(text)}em` }}>
              {isGap ? "♪" : text}
            </span>
          </div>
        );
      })}
    </div>
  );
}

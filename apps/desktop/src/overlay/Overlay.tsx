import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  DEFAULT_OVERLAY_SETTINGS,
  OFFSET_LIMIT_MS,
  createClock,
  currentLineIndex,
  formatOffset,
  offsetForFirstLineNow,
  plainScrollFraction,
  romanizeLyrics,
  type OverlayLyrics,
  type OverlaySettings,
  type PlaybackSnapshot,
} from "@lyriclens/core";
import { Commands, OverlayEvents } from "../events";
import { SyncedLines } from "./SyncedLines";
import "./overlay.css";

type ResizeDirection =
  "East" | "North" | "NorthEast" | "NorthWest" | "South" | "SouthEast" | "SouthWest" | "West";

const RESIZE_HANDLES: { dir: ResizeDirection; className: string }[] = [
  { dir: "North", className: "rz n" },
  { dir: "South", className: "rz s" },
  { dir: "East", className: "rz e" },
  { dir: "West", className: "rz w" },
  { dir: "NorthEast", className: "rz ne" },
  { dir: "NorthWest", className: "rz nw" },
  { dir: "SouthEast", className: "rz se" },
  { dir: "SouthWest", className: "rz sw" },
];

const TOAST_MS = 1_500;
const MANUAL_SCROLL_PAUSE_MS = 5_000;

export function Overlay() {
  const [settings, setSettings] = useState<OverlaySettings>(DEFAULT_OVERLAY_SETTINGS);
  const [lyrics, setLyrics] = useState<OverlayLyrics>({ kind: "idle" });
  const [paused, setPaused] = useState(true);
  const [index, setIndex] = useState(-1);
  const [toast, setToast] = useState<string | null>(null);

  const clock = useRef(createClock());
  // Values read by the animation frame loop without re-subscribing it.
  const lyricsRef = useRef(lyrics);
  const offsetRef = useRef(settings.offsetMs);
  const plainRef = useRef<HTMLDivElement>(null);
  const manualScrollUntil = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Last offset we know about, to show the toast only when it actually changes. */
  const offsetSeen = useRef<number | null>(null);

  lyricsRef.current = lyrics;
  offsetRef.current = settings.offsetMs;

  const showToast = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  // Subscriptions
  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const keep = (p: Promise<() => void>): void =>
      void p.then((u) => (disposed ? u() : unlisteners.push(u))).catch(console.error);

    invoke<OverlaySettings>(Commands.getOverlaySettings)
      .then((s) => {
        if (disposed) return;
        offsetSeen.current = s.offsetMs;
        setSettings(s);
      })
      .catch(console.error);

    keep(
      listen<OverlaySettings>(OverlayEvents.settings, (e) => {
        const next = e.payload;
        if (offsetSeen.current !== null && offsetSeen.current !== next.offsetMs) {
          showToast(formatOffset(next.offsetMs));
        }
        offsetSeen.current = next.offsetMs;
        setSettings(next);
      }),
    );
    keep(
      listen<PlaybackSnapshot>(OverlayEvents.playback, (e) => {
        clock.current.update(e.payload, Date.now());
        setPaused(e.payload.paused);
      }),
    );
    keep(
      listen<OverlayLyrics>(OverlayEvents.lyrics, (e) => {
        setLyrics(e.payload);
        manualScrollUntil.current = 0;
      }),
    );
    // Ctrl+Alt+S: "the singing starts now" — shift lyrics so the first sung line is now.
    keep(
      listen(OverlayEvents.syncFirstLine, () => {
        const current = lyricsRef.current;
        const pos = clock.current.estimatedPositionMs(Date.now());
        const offset =
          current.kind === "synced" && pos !== null
            ? offsetForFirstLineNow(current.lines, pos)
            : null;
        if (offset === null) {
          showToast("Sync needs synced lyrics and playback");
          return;
        }
        if (Math.abs(offset) > OFFSET_LIMIT_MS) {
          showToast("Too far off to sync");
          return;
        }
        invoke(Commands.updateOverlaySettings, { patch: { offsetMs: offset } }).catch(
          console.error,
        );
      }),
    );
    // Ask the control window for the current state (it may have started first).
    emit(OverlayEvents.ready).catch(console.error);

    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
      clearTimeout(toastTimer.current);
    };
  }, [showToast]);

  // Clock loop: runs every frame but only triggers a React render when the line changes.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const now = Date.now();
      const pos = clock.current.estimatedPositionMs(now);
      const current = lyricsRef.current;
      if (pos !== null && current.kind === "synced") {
        setIndex(currentLineIndex(current.lines, pos, offsetRef.current));
      } else if (pos !== null && current.kind === "plain") {
        const el = plainRef.current;
        if (el && now >= manualScrollUntil.current) {
          const fraction = plainScrollFraction(pos - offsetRef.current, current.durationMs);
          el.scrollTop = fraction * (el.scrollHeight - el.clientHeight);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  // Timings are unchanged by romanization, so the clock loop keeps using `lyrics`.
  const shown = useMemo(
    () => (settings.romanize ? romanizeLyrics(lyrics) : lyrics),
    [lyrics, settings.romanize],
  );
  const edit = settings.mode === "edit";
  const opacity = settings.backgroundOpacity;
  const vars = {
    "--bg": `rgba(0, 0, 0, ${opacity})`,
    "--text": settings.textColor,
    "--highlight": settings.highlightColor,
    "--font": settings.fontFamily,
    "--size": `${settings.fontSizePx}px`,
    // Thicker outline the more transparent the background is.
    "--stroke": `${(0.04 + (1 - opacity) * 0.06).toFixed(3)}em`,
  } as CSSProperties;

  return (
    <div
      className={`overlay${edit ? " edit" : ""}${paused ? " paused" : ""}${settings.textShadow ? "" : " no-shadow"}`}
      style={vars}
    >
      {edit && (
        <>
          <div className="drag-handle" data-tauri-drag-region>
            <span data-tauri-drag-region>⠿ drag to move · Ctrl+Alt+E to lock</span>
          </div>
          {RESIZE_HANDLES.map(({ dir, className }) => (
            <div
              key={dir}
              className={className}
              onMouseDown={(e) => {
                e.preventDefault();
                getCurrentWindow().startResizeDragging(dir).catch(console.error);
              }}
            />
          ))}
        </>
      )}

      <div className="content">
        <Body
          lyrics={shown}
          index={index}
          settings={settings}
          plainRef={plainRef}
          onManualScroll={() => {
            if (edit) manualScrollUntil.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
          }}
        />
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

interface BodyProps {
  lyrics: OverlayLyrics;
  index: number;
  settings: OverlaySettings;
  plainRef: RefObject<HTMLDivElement>;
  onManualScroll: () => void;
}

function Body({ lyrics, index, settings, plainRef, onManualScroll }: BodyProps) {
  switch (lyrics.kind) {
    case "idle":
      // Nothing playing: keep the overlay empty (fully transparent apart from its background).
      return null;
    case "ad":
      return <Status main="Ad" className="ad" />;
    case "error":
      return <Status main="Couldn’t load lyrics" sub={lyrics.message} />;
    case "searching":
      return (
        <Status
          main="Searching…"
          sub={lyrics.query ? `for “${lyrics.query}”` : undefined}
          className="searching"
        />
      );
    case "not-found":
      return <Status main="No lyrics found" sub={`for “${lyrics.query}”`} />;
    case "instrumental":
      return <Status main="♪ Instrumental ♪" />;
    case "plain":
      return (
        <div className="plain" ref={plainRef} onWheel={onManualScroll}>
          <div className="plain-text line-text">{lyrics.text}</div>
        </div>
      );
    case "synced":
      return (
        <SyncedLines
          lines={lyrics.lines}
          index={index}
          linesBefore={settings.linesBefore}
          linesAfter={settings.linesAfter}
        />
      );
  }
}

interface StatusProps {
  main: string;
  sub?: string | undefined;
  className?: string | undefined;
}

function Status({ main, sub, className }: StatusProps) {
  return (
    <div className={`status ${className ?? ""}`}>
      <div className="status-main line-text">{main}</div>
      {sub && <div className="status-sub line-text">{sub}</div>}
    </div>
  );
}

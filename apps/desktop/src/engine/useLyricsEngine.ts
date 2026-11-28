import { useEffect, useRef, useState } from "react";
import { IDLE_STATE } from "@lyriclens/core";
import { LyricsEngine, type EngineView } from "./engine";

const INITIAL: EngineView = {
  nowPlaying: null,
  track: IDLE_STATE,
  offsetMs: 0,
  cacheError: null,
  romanize: true,
};

/** Runs the live lyrics engine for the lifetime of the component. */
export function useLyricsEngine(live: boolean): EngineView {
  const [view, setView] = useState<EngineView>(INITIAL);
  const engineRef = useRef<LyricsEngine | null>(null);

  useEffect(() => {
    const engine = new LyricsEngine();
    engineRef.current = engine;
    const unsubscribe = engine.subscribe(setView);
    engine.start().catch(console.error);
    return () => {
      unsubscribe();
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setLive(live);
  }, [live]);

  return view;
}

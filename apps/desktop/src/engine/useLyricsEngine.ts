import { useEffect, useRef, useState } from "react";
import { INITIAL_VIEW, LyricsEngine, type EngineView } from "./engine";

/** Runs the live lyrics engine for the lifetime of the component. */
export function useLyricsEngine(live: boolean): { view: EngineView; engine: LyricsEngine | null } {
  const [view, setView] = useState<EngineView>(INITIAL_VIEW);
  const [engine, setEngine] = useState<LyricsEngine | null>(null);
  const engineRef = useRef<LyricsEngine | null>(null);

  useEffect(() => {
    const e = new LyricsEngine();
    engineRef.current = e;
    setEngine(e);
    const unsubscribe = e.subscribe(setView);
    e.start().catch(console.error);
    return () => {
      unsubscribe();
      e.dispose();
      engineRef.current = null;
      setEngine(null);
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setLive(live);
  }, [live]);

  return { view, engine };
}

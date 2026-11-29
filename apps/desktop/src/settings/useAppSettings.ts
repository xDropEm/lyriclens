import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppSettings } from "@lyriclens/core";
import { AppCommands, AppEvents } from "../events";

/** App settings from Rust, kept current by the `app:settings` event. */
export function useAppSettings(): {
  settings: AppSettings | null;
  update: (patch: Partial<AppSettings>) => Promise<void>;
  error: string | null;
} {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    invoke<AppSettings>(AppCommands.getSettings)
      .then((s) => !disposed && setSettings(s))
      .catch((e: unknown) => setError(String(e)));
    listen<AppSettings>(AppEvents.settings, (e) => setSettings(e.payload))
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(console.error);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const update = useCallback(async (patch: Partial<AppSettings>) => {
    try {
      setSettings(await invoke<AppSettings>(AppCommands.updateSettings, { patch }));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  return { settings, update, error };
}

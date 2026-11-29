import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { acceleratorFromKey, formatAccelerator, type HotkeyInfo } from "@lyriclens/core";
import { AppCommands } from "../events";

/**
 * Hotkey rebinding. "Change" records the next key combination pressed in this window.
 * Conflicts with another LyricLens action are refused; a combination owned by Windows
 * or another app fails to register and is reported.
 */
export function HotkeysSection() {
  const [hotkeys, setHotkeys] = useState<HotkeyInfo[]>([]);
  const [recording, setRecording] = useState<string | null>(null);
  const [message, setMessage] = useState<{ action: string; text: string } | null>(null);

  useEffect(() => {
    invoke<HotkeyInfo[]>(AppCommands.getHotkeys).then(setHotkeys).catch(console.error);
  }, []);

  const save = useCallback((action: string, accelerator: string) => {
    invoke<HotkeyInfo[]>(AppCommands.setHotkey, { action, accelerator })
      .then((list) => {
        setHotkeys(list);
        setMessage(null);
      })
      .catch((e: unknown) => setMessage({ action, text: String(e) }));
  }, []);

  // While recording, the next key combination becomes the binding.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const r = acceleratorFromKey(e);
      if (r.kind === "pending") return;
      if (r.kind === "cancel") {
        setRecording(null);
        return;
      }
      if (r.kind === "invalid") {
        setMessage({ action: recording, text: r.reason });
        return;
      }
      setRecording(null);
      save(recording, r.accelerator);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, save]);

  const resetAll = () => {
    invoke<HotkeyInfo[]>(AppCommands.resetHotkeys)
      .then((list) => {
        setHotkeys(list);
        setMessage(null);
      })
      .catch(console.error);
  };

  return (
    <section className="panel">
      <h2>Hotkeys</h2>
      <p className="muted">
        Global shortcuts work in any app. Click “Change”, then press the new combination (Esc
        cancels). Combinations LyricLens already uses can't be recorded until they are changed.
      </p>
      <table className="list hotkeys">
        <tbody>
          {hotkeys.map((h) => (
            <tr key={h.action}>
              <td>{h.label}</td>
              <td className="mono">
                {recording === h.action ? (
                  <span className="recording">Press keys…</span>
                ) : (
                  formatAccelerator(h.accelerator)
                )}
              </td>
              <td>
                {h.registered ? (
                  <span className="ok">active</span>
                ) : h.accelerator === "" ? (
                  <span className="muted">off</span>
                ) : (
                  <span className="error" title={h.error ?? ""}>
                    not active{h.error ? `: ${h.error}` : ""}
                  </span>
                )}
                {message?.action === h.action && <div className="error">{message.text}</div>}
              </td>
              <td className="actions">
                <button onClick={() => setRecording(recording === h.action ? null : h.action)}>
                  {recording === h.action ? "Cancel" : "Change"}
                </button>
                <button disabled={h.accelerator === ""} onClick={() => save(h.action, "")}>
                  Clear
                </button>
                <button
                  disabled={h.accelerator === h.defaultAccelerator}
                  title={`Default: ${formatAccelerator(h.defaultAccelerator)}`}
                  onClick={() => save(h.action, h.defaultAccelerator)}
                >
                  Default
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button onClick={resetAll}>Reset all hotkeys</button>
      </div>
    </section>
  );
}

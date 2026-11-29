/**
 * ISOLATED-world content script: relays validated updates from the MAIN-world script to the
 * service worker. Any script on the page can post messages, so the shape is checked here.
 */
import { isRelayEnvelope, type RuntimeMessage } from "../shared/messages";

window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (!isRelayEnvelope(data)) return;
  const message: RuntimeMessage = {
    kind: "playback",
    payload: data.payload,
    metaSource: data.metaSource,
  };
  try {
    chrome.runtime.sendMessage(message).catch(() => {
      // worker restarting or extension reloaded: the next update will retry
    });
  } catch {
    // "Extension context invalidated" after the extension was reloaded: ignore until the page reloads
  }
});

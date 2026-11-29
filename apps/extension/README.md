# LyricLens browser extension (Chrome / Edge)

Sends exact YouTube / YouTube Music playback (video ID, position at 4 Hz, clean song
metadata, ad state) to the LyricLens desktop app over a local WebSocket. Protocol:
[`docs/protocol.md`](../../docs/protocol.md).

## Build

From the repo root:

```
pnpm install
pnpm --filter @lyriclens/extension build
```

This writes `apps/extension/dist/`, the folder you load in the browser. Rebuild after
changes, then click the reload icon on the extension card.

`pnpm --filter @lyriclens/extension icons` regenerates `public/icons/*.png` from
`icons/icon.svg`. The PNGs are committed, so this is only needed when the SVG changes.

## Load it unpacked

**Chrome**

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select `apps/extension/dist`.
4. Optional: pin LyricLens from the puzzle-piece menu so the popup is one click away.

**Microsoft Edge**

1. Open `edge://extensions`.
2. Turn on **Developer mode** (left sidebar).
3. Click **Load unpacked** and select `apps/extension/dist`.

Chrome / Edge 116 or newer is required.

## Pair it with the desktop app

1. Start the desktop app (`pnpm dev` from the repo root).
2. Open a video on `https://www.youtube.com` or `https://music.youtube.com`.
3. The LyricLens main window shows **"Allow LyricLens extension (id …)?"**. Click
   **Allow** within 30 s. The id matches the one on the extension card.
4. The extension popup now says **Connected**, and the desktop "Browser extension" panel
   shows live updates.

The pairing is remembered: the extension keeps a random token in `chrome.storage.local`,
and the desktop keeps only a SHA-256 hash of it. If you remove the extension in the desktop
app ("Forget") or reinstall the extension, pair again. The popup's **Reconnect** button
retries immediately.

## How it works

| Part                      | File                       | Role                                                                                                                                                                                                                                              |
| ------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MAIN-world content script | `src/page/main-world.ts`   | Runs in YouTube's page context. Reads the `<video>`, the player API (`movie_player.getVideoData()` / `getPlayerResponse()`), `navigator.mediaSession`, the description's Music section and the ad state. Posts updates with `window.postMessage`. |
| Isolated content script   | `src/content/isolated.ts`  | Validates those messages (the page is untrusted) and forwards them with `chrome.runtime.sendMessage`.                                                                                                                                             |
| Service worker            | `src/background/worker.ts` | Owns the WebSocket to `ws://127.0.0.1:48765` (48765–48770). Pairs, adds `tabId`, pings every 20 s, reconnects with 1 / 2 / 5 / 10 s backoff.                                                                                                      |
| Popup                     | `src/popup/`               | Status, detected songs and the metadata source, Reconnect.                                                                                                                                                                                        |

Song metadata, in order of preference:

1. **YouTube Music**: `navigator.mediaSession` (song / artist / album), sent as `cleanMeta`.
2. **YouTube**: the description's "Music" section (song / artist / album), when the video
   has one, sent as `cleanMeta`.
3. Otherwise only the raw video title and channel; the desktop app cleans them.

Updates go out immediately on play / pause / seek / rate change / end / track change,
otherwise every 250 ms while playing and every 1 s while paused. During ads `isAd` is true.

## Permissions

| Permission                                                                     | Why                                                |
| ------------------------------------------------------------------------------ | -------------------------------------------------- |
| `storage`                                                                      | Keeps the pairing token and the last working port. |
| `host_permissions`: `https://www.youtube.com/*`, `https://music.youtube.com/*` | The content scripts run only on these two sites.   |

There is no `tabs` permission (the tab id comes with each message) and no `<all_urls>`.

## Troubleshooting

- **Popup: "Desktop app not running"**: start the desktop app. The extension retries
  every few seconds, or click Reconnect.
- **Popup: "Waiting for approval"**: click Allow in the LyricLens main window.
- **Popup: "Not paired"**: the pairing was denied, timed out, or removed in the desktop
  app. Click Reconnect and approve.
- **No song shown**: reload the YouTube tab after installing or reloading the extension
  (content scripts only attach to pages loaded afterwards).
- Inspect the worker: `chrome://extensions` → LyricLens → "service worker" link.

## Tests

`pnpm --filter @lyriclens/extension test` runs Vitest (jsdom for DOM helpers) against
saved YouTube JSON fixtures in `src/page/__fixtures__/`. YouTube changes these structures
often; when parsing breaks, save a fresh sample there and add a test.

# Extension ↔ Desktop Protocol

How the LyricLens browser extension talks to the desktop app. The types are in
[`packages/core/src/protocol.ts`](../packages/core/src/protocol.ts) (TypeScript, shared with the
extension). The Rust server mirrors them in
[`apps/desktop/src-tauri/src/extension_server/protocol.rs`](../apps/desktop/src-tauri/src/extension_server/protocol.rs).
Keep all three in sync.

- **Version:** `PROTOCOL_VERSION = 1`. Every message carries `"protocolVersion": 1`.
- **Encoding:** one JSON object per WebSocket **text** frame, discriminated by `type`.
  Unknown fields are ignored (forward compatible). Binary frames are answered with an error.

## Transport

|             |                                                                                                                                                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Address     | `ws://127.0.0.1:<port>`. The server binds the loopback address only, never other interfaces.                                                                                                                                                         |
| Ports       | First free port of **48765–48770**. The chosen port is shown in the main window and saved in `extension.json`. Clients try 48765, then 48766, … 48770.                                                                                               |
| Origin      | The `Origin` header must be `chrome-extension://<id>` or `extension://<id>` (id: letters, digits, `-`, `_`, ≤ 64 chars). Anything else, including web pages, `moz-extension://` and a missing Origin, is refused at the HTTP handshake with **403**. |
| Frame limit | **16 KB** per frame (UTF-8 bytes). A larger frame gets `error { code: "too-large" }` and the connection stays open. Messages over 64 KB are a protocol violation and close the connection.                                                           |
| Limits      | At most 16 simultaneous connections.                                                                                                                                                                                                                 |

## Connection lifecycle and pairing

```
extension                                   desktop
    │  WebSocket handshake (Origin: chrome-extension://<id>)
    │ ─────────────────────────────────────▶ │  403 unless an extension origin
    │  hello { token, extVersion }  (≤ 5 s)  │
    │ ─────────────────────────────────────▶ │
    │                                        │  origin approved?
    │                                        │   ├─ yes, token matches ─▶ welcome{paired}
    │                                        │   ├─ yes, token differs ─▶ rejected{bad-token}, close 1008
    │                                        │   └─ no ─▶ welcome{pending}
    │                                        │            main window: "Allow LyricLens extension (id …)?"
    │                       paired           │  ◀─ Allow (within 30 s): store origin + SHA-256(token)
    │ ◀───────────────────────────────────── │  Deny ─▶ rejected{denied}, close 1008
    │                                        │  30 s  ─▶ rejected{timeout}, close 1008
    │  playback … (4 Hz playing, 1 Hz paused)│
    │ ─────────────────────────────────────▶ │  → Tauri event `extension-playback`
    │  bye                                   │
    │ ─────────────────────────────────────▶ │  close 1000
```

1. The extension generates a **token** once: 32 random bytes as 64 lowercase hex characters,
   kept in `chrome.storage.local`. It is sent in every `hello`.
2. The first frame of every connection must be `hello`, within 5 s. Otherwise:
   `rejected { reason: "hello-required" }` and close. Other frames sent before pairing get
   `error { code: "not-authenticated" }`.
3. **Unknown origin:** `welcome { status: "pending" }`, and the user is asked in the main
   window. On approval the desktop stores the origin and the token's **SHA-256** (never the
   token itself) and sends `paired`. Unapproved connections are closed after **30 s**.
4. **Known origin:** the token must match the stored hash. Otherwise
   `rejected { reason: "bad-token" }` and close. To re-pair, remove the extension in the main
   window ("Forget") and connect again.
5. While playing, the extension sends `playback` at **4 Hz**, while paused at **1 Hz**, and
   immediately on every play / pause / seek / track change. A client with no frames for **3 s**
   is marked **stale**.
6. `bye { tabId }` when one tab stops reporting: the desktop forgets that tab and keeps the
   connection open. `bye` without `tabId` before the whole extension goes away; the
   desktop closes the connection.

## Extension → desktop

### `hello`

| Field             | Type      | Description                                                        |
| ----------------- | --------- | ------------------------------------------------------------------ |
| `type`            | `"hello"` |                                                                    |
| `protocolVersion` | `1`       |                                                                    |
| `token`           | string    | 64 lowercase hex chars (32 random bytes), stable per installation. |
| `extVersion`      | string    | Extension version, e.g. `"0.1.0"` (≤ 64 chars).                    |

### `playback` (`PlaybackUpdate`)

| Field             | Type                                   | Description                                          |
| ----------------- | -------------------------------------- | ---------------------------------------------------- |
| `type`            | `"playback"`                           |                                                      |
| `protocolVersion` | `1`                                    |                                                      |
| `source`          | `"extension"`                          |                                                      |
| `tabId`           | number                                 | Browser tab id; tells several playing tabs apart.    |
| `videoId`         | string                                 | YouTube video id (`v=`), ≤ 64 chars.                 |
| `url`             | string                                 | Page URL, ≤ 2048 chars.                              |
| `title`           | string                                 | Raw title as shown on the page, ≤ 512 chars.         |
| `channel`         | string                                 | Channel / artist as shown on the page, ≤ 512 chars.  |
| `cleanMeta`       | `{ title, artist, album? }` (optional) | Clean metadata when the page has it (YouTube Music). |
| `durationSec`     | number ≥ 0                             |                                                      |
| `positionSec`     | number ≥ 0                             | Position at `sentAtMs`.                              |
| `playbackRate`    | number in (0, 16]                      | `1` = normal speed.                                  |
| `paused`          | boolean                                |                                                      |
| `isAd`            | boolean                                | An ad is playing; the overlay hides lyrics.          |
| `sentAtMs`        | number ≥ 0                             | Sender `Date.now()` when the position was sampled.   |

Between updates the desktop extrapolates with `currentPositionSec(update, nowMs)`:
`positionSec + elapsed × playbackRate`, clamped to `durationSec`, and frozen while `paused`
or `isAd`.

### `ping`

| Field             | Type     | Description |
| ----------------- | -------- | ----------- |
| `type`            | `"ping"` |             |
| `protocolVersion` | `1`      |             |

Keepalive, sent every **20 s** while connected: browsers cannot send WebSocket ping frames
from JavaScript, and the traffic keeps an MV3 service worker alive. Only accepted after
pairing. The desktop answers with `pong`. A ping counts as activity, but the status is
still "stale" between pings when no video is playing.

### `bye`

| Field             | Type             | Description                                                   |
| ----------------- | ---------------- | ------------------------------------------------------------- |
| `type`            | `"bye"`          |                                                               |
| `protocolVersion` | `1`              |                                                               |
| `tabId`           | number, optional | Tab that stopped; omitted means the whole extension.          |
| `reason`          | string, optional | e.g. `"tab-closed"`, `"navigated"`, `"unload"` (≤ 256 chars). |

## Desktop → extension

| Message    | Fields                                                             | Meaning                                             |
| ---------- | ------------------------------------------------------------------ | --------------------------------------------------- |
| `welcome`  | `status: "paired" \| "pending"`                                    | Reply to `hello`. `pending` = waiting for the user. |
| `paired`   |                                                                    | The user approved pairing; send playback updates.   |
| `pong`     |                                                                    | Reply to `ping`.                                    |
| `rejected` | `reason: "bad-token" \| "denied" \| "timeout" \| "hello-required"` | The connection will be closed (code 1008).          |
| `error`    | `code`, `message`                                                  | The frame was ignored; the connection stays open.   |

`error.code` values: `too-large` (> 16 KB), `invalid-json`, `unsupported-version` (missing or
not `1`), `invalid-message` (unknown `type`, wrong field types, values out of range, bad
token format), `not-authenticated` (frame before pairing).

Every desktop message also has `protocolVersion: 1`, for example:

```json
{ "type": "welcome", "protocolVersion": 1, "status": "pending" }
{ "type": "error", "protocolVersion": 1, "code": "too-large", "message": "frame of 17384 bytes exceeds 16384 bytes" }
```

## Desktop app events (Tauri, for the frontend)

| Event                        | Payload                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `extension-playback`         | `{ clientId, origin, receivedAtMs, update: PlaybackUpdate }` for every valid update                                 |
| `extension-status`           | `{ state: "connected" \| "stale" \| "disconnected", clients, staleClients, pendingPairings, port }` on every change |
| `extension-pairing-request`  | `{ requestId, origin, extensionId, extVersion, expiresAtMs }`                                                       |
| `extension-pairing-resolved` | `{ requestId, outcome: "approved" \| "denied" \| "expired" }`                                                       |

Commands: `get_extension_status`, `list_extensions`, `list_extension_pairings`,
`respond_extension_pairing { requestId, allow }`, `forget_extension { origin }`.

## Testing without the extension

```
pnpm --filter @lyriclens/desktop fake-extension            # pair, then 10 s playing, 4 s paused, 3 s playing
pnpm --filter @lyriclens/desktop fake-extension --bad-frames
pnpm --filter @lyriclens/desktop fake-extension --token 0000…  # wrong token → rejected{bad-token}
```

The fake client sets `Origin: chrome-extension://lyriclensfakeextensiondev` (`--origin` to
change) and keeps its token in `apps/desktop/scripts/.fake-extension-token`.

## Example

```json
{
  "type": "playback",
  "protocolVersion": 1,
  "source": "extension",
  "tabId": 42,
  "videoId": "BddP6PYo2gs",
  "url": "https://www.youtube.com/watch?v=BddP6PYo2gs",
  "title": "Kesariya - Brahmastra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh",
  "channel": "Sony Music India",
  "durationSec": 268,
  "positionSec": 31.4,
  "playbackRate": 1,
  "paused": false,
  "isAd": false,
  "sentAtMs": 1764316800000
}
```

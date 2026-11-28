# Extension ↔ Desktop Protocol

Messages sent from the browser extension to the LyricLens desktop app. Types live in
[`packages/core/src/protocol.ts`](../packages/core/src/protocol.ts) and are shared by both
sides; keep this document and that file in sync.

- **Version:** `PROTOCOL_VERSION = 1`
- **Encoding:** one JSON object per message, discriminated by `type`.
- **Transport:** not decided yet (planned: local WebSocket on `127.0.0.1`). The desktop app
  validates every message with `parseExtensionMessage()` and drops anything invalid.

## Connection lifecycle

1. Extension connects and sends **`hello`** with the pairing token shown in the desktop app.
2. Extension sends **`playback`** updates on every play / pause / seek / rate change / track
   change / ad start or end, plus a heartbeat about once a second while playing.
3. Extension sends **`bye`** when a tab stops reporting (tab closed, navigated away from the
   video, or the extension unloads).

## `hello`

| Field        | Type      | Description                                    |
| ------------ | --------- | ---------------------------------------------- |
| `type`       | `"hello"` |                                                |
| `token`      | string    | Pairing token; the desktop rejects a mismatch. |
| `extVersion` | string    | Extension version, e.g. `"0.1.0"`.             |

## `playback` (`PlaybackUpdate`)

| Field          | Type                                   | Description                                                                |
| -------------- | -------------------------------------- | -------------------------------------------------------------------------- |
| `type`         | `"playback"`                           |                                                                            |
| `source`       | `"extension"`                          | Sender kind (reserved for other sources later).                            |
| `tabId`        | number                                 | Browser tab id; lets the desktop pick between several playing tabs.        |
| `videoId`      | string                                 | YouTube video id (`v=`).                                                   |
| `url`          | string                                 | Page URL.                                                                  |
| `title`        | string                                 | Raw title as shown on the page (cleaned by `cleanTitle()` on the desktop). |
| `channel`      | string                                 | Channel / artist name as shown on the page.                                |
| `cleanMeta`    | `{ title, artist, album? }` (optional) | Clean metadata when the page has it (YouTube Music player bar).            |
| `durationSec`  | number                                 | Track length in seconds.                                                   |
| `positionSec`  | number                                 | Playback position at `sentAtMs`.                                           |
| `playbackRate` | number                                 | `1` = normal speed.                                                        |
| `paused`       | boolean                                |                                                                            |
| `isAd`         | boolean                                | An ad is playing; the overlay hides lyrics.                                |
| `sentAtMs`     | number                                 | Sender `Date.now()` when the position was sampled.                         |

Between updates the desktop extrapolates the position with
`currentPositionSec(update, nowMs)`: `positionSec + elapsed × playbackRate`, clamped to
`durationSec`, and frozen while `paused` or `isAd`.

## `bye`

| Field    | Type             | Description                                          |
| -------- | ---------------- | ---------------------------------------------------- |
| `type`   | `"bye"`          |                                                      |
| `tabId`  | number, optional | Tab that stopped; omitted means the whole extension. |
| `reason` | string, optional | e.g. `"tab-closed"`, `"navigated"`, `"unload"`.      |

## Example

```json
{
  "type": "playback",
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

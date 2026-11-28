# Decisions

Record of stack and architecture decisions. Update this file whenever a decision changes
(note the date and the reason).

## 2026-11-28 — Initial stack

| Area                  | Decision                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Desktop shell         | **Tauri v2** (not v1).                                                                                                     |
| Frontend              | React 18 + TypeScript (strict) + Vite.                                                                                     |
| Backend               | Rust, edition 2021, stable toolchain, MSVC target (`x86_64-pc-windows-msvc`) on Windows. Pinned via `rust-toolchain.toml`. |
| Monorepo              | pnpm workspaces (`apps/*`, `packages/*`). Node 20+.                                                                        |
| Shared TS logic       | `packages/core`: ESM library, built with tsup, tested with Vitest.                                                         |
| Lyrics source         | [LRCLIB public API](https://lrclib.net/api), no API key required.                                                          |
| Linting / formatting  | ESLint (flat config, `typescript-eslint` strict) + Prettier for TS; rustfmt + clippy (`-D warnings`) for Rust.             |
| Target platform (v1)  | Windows only. OS-specific Rust code lives behind the `media_source` module so Linux/macOS can be added later.              |
| Primary media sources | YouTube / YouTube Music in Chrome or Edge (via a browser extension in `apps/extension`).                                   |

### Planned Tauri plugins (not added yet)

- `tauri-plugin-sql` (SQLite) — lyrics cache
- `tauri-plugin-store` — settings
- `tauri-plugin-http` — LRCLIB requests
- `tauri-plugin-global-shortcut` — overlay hotkeys
- `tauri-plugin-autostart` — launch on login

## 2026-11-28 — TypeScript pinned to 6.x

TypeScript 7 (native compiler) does not yet ship a JS compiler API, which tsup's d.ts
generation (rollup-plugin-dts) and `typescript-eslint` both require. All workspaces pin
`typescript@^6` until those tools support TS 7.

## 2026-11-28 — Lyrics core design (`packages/core`)

- Core is pure TypeScript (no Tauri, DOM or Node APIs) so the desktop app and the browser
  extension can share it and everything is unit-testable.
- The LRCLIB client takes an injected `fetch` (`FetchLike`), so the desktop passes
  `@tauri-apps/plugin-http`'s fetch, the extension passes `fetch`, and tests pass a mock.
  It sends `User-Agent: LyricLens/0.1 (https://github.com/xDropEm/lyriclens)`, times out
  after 8 s, maps 404 to `null` and throws `LrclibError` (`http` / `timeout` / `network` /
  `invalid-response`) otherwise. Browsers ignore a custom `User-Agent` on `fetch`; if the
  extension ever calls LRCLIB directly, consider LRCLIB's `Lrclib-Client` header instead.
- Lookup order (`findLyrics`): page clean metadata → `/api/get` with cleaned title + artist
  → `/api/search` track + artist → `/api/search?q=title` scored on title + duration → best
  plain-lyrics record. Errors in one step do not stop later steps; if every request
  failed the first error is rethrown (offline ≠ not found).
- Match scoring: token-set ratio on normalised strings; weights title 0.5 / artist 0.3 /
  duration 0.2 (no artist: 0.65 / 0.35); duration full within 2 s, zero at 15 s; ×0.9 for
  plain-only, ×0.85 instrumental, 0 for no lyrics. Default `minScore` 0.6.
- Title cleanup is heuristic. Label channels are listed in `labels.ts` with a
  `titleOrder`: Indian film labels write `Song - Film`, Western labels `Artist - Song`.
  Topic channels (`Artist - Topic`) and `…VEVO` channels are trusted artists.

## 2026-11-28 — Windows media session reader

- Now-playing detection on Windows uses the official `Windows.Media.Control`
  (GlobalSystemMediaTransportControls) API through the `windows` crate, pinned to the
  0.62 line already pulled in by Tauri (features `Foundation`, `Foundation_Collections`,
  `Media_Control`, `Win32_System_WinRT`).
- A dedicated `media-source` thread joins the multi-threaded WinRT apartment
  (`RoInitialize(RO_INIT_MULTITHREADED)`). It tracks **all** sessions (`GetSessions`), not
  just `GetCurrentSession`, and subscribes to `SessionsChanged` plus each session's
  `MediaPropertiesChanged` / `TimelinePropertiesChanged` / `PlaybackInfoChanged`. Handlers
  only signal the worker; handlers are removed when a session disappears. The active session
  is also polled every 1 s because browsers debounce timeline updates.
- Active session: the one that is playing; if several, the one that most recently started
  playing; if none, the most recently active one (`media_source::select_active`, pure and
  unit-tested).
- Updates go through a tokio channel to the Tauri side, which emits `now-playing` (payload
  `NowPlaying` or `null` when no session remains; identical payloads are not re-sent) and
  serves `get_now_playing`. If the API is unavailable, an error is logged once and nothing is
  emitted.
- Logging: `log` + `tauri-plugin-log` (Info; Debug for `lyriclens_lib` in debug builds).
- Position estimation between updates is shared logic in `@lyriclens/core`
  (`estimatePositionMs`).

## 2026-11-28 — Lyrics overlay window

- A second window `overlay` is created from Rust (`src/overlay.rs`): transparent, undecorated,
  always on top, skip taskbar, resizable, no shadow, and **`focusable(false)`**
  (WS_EX_NOACTIVATE) so it never takes focus from the browser, even when clicked in edit mode.
  Both windows load `index.html`; `main.tsx` renders the overlay UI when the window label is
  `overlay`. The main window stays the control/debug window, and closing it quits the app.
- Modes: `locked` = click-through (`set_ignore_cursor_events(true)`); `edit` = cursor events,
  dashed border, drag handle (`data-tauri-drag-region`) and edge/corner resize handles
  (`startResizeDragging`).
- Default placement: 900×200 logical px, bottom centre of the primary monitor's **work area**
  (which already excludes the taskbar), 24 px margin. Saved geometry is reused only if its
  centre is still on some monitor.
- Rust owns `OverlaySettings` (mode, offset, lines before/after, font, colours, background
  opacity). They are sanitised, persisted with `tauri-plugin-store` (`overlay.json`, with
  geometry and visibility), and broadcast as `overlay:settings`. The frontend changes them
  only via `update_overlay_settings`.
- Events: `overlay:playback` (PlaybackSnapshot) and `overlay:lyrics` (OverlayLyrics) from the
  control side, `overlay:ready` from the overlay (the control side then re-sends its state),
  and `overlay:settings` / `overlay:visibility` from Rust. Today the simulated player in the
  main window drives playback and lyrics; real playback will feed the same events.
- Sync: `createClock()` in core extrapolates snapshots. Corrections under 300 ms are blended
  in linearly over 500 ms; seeks, pause/resume and rate changes snap. The line is
  `lineAt(position − offset)` (positive offset = lyrics later). The overlay runs a
  `requestAnimationFrame` loop but only re-renders when the line index changes. Line
  transitions animate only `transform`/`opacity`.
- Global hotkeys (`tauri-plugin-global-shortcut`): Ctrl+Alt+L show/hide, Ctrl+Alt+E
  lock/edit, Ctrl+Alt+Up/Down offset ±250 ms, Ctrl+Alt+0 reset. A shortcut taken by another
  app is logged and skipped. On some keyboard layouts Ctrl+Alt acts as AltGr, so these may
  need to become configurable.
- **Fullscreen:** browser fullscreen (F11, the YouTube fullscreen button) is a borderless
  window, not exclusive fullscreen, so a topmost window stays above it. Because an activated
  fullscreen window can be raised within the topmost band, the overlay re-asserts topmost every
  2 s while visible. **Limitation:** apps in true exclusive fullscreen (some games / D3D apps)
  bypass desktop composition, and no normal window (this overlay included) can draw over them.

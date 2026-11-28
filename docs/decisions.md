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

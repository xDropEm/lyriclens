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

## 2026-11-28 — Live lyrics from the media session

- The main window runs a `LyricsEngine` (`apps/desktop/src/engine/`). It wires `now-playing`
  through `createTrackController` (core) → `lookupTrack` (core) → SQLite cache / LRCLIB, and
  emits the same `overlay:lyrics` / `overlay:playback` events the simulator used. The
  simulator is still available under "Developer tools" and pauses the live feed while on.
- HTTP: `tauri-plugin-http`'s `fetch` is injected into the core LRCLIB client. The capability
  allows only `https://lrclib.net/*`. Our `User-Agent` is not a forbidden header for the
  plugin, so it is sent as is.
- Track identity: `sourceAppId | normalised title | normalised artist | duration rounded to
1 s`. Browser sessions (Chrome, Edge, Brave, Firefox…) go through `cleanTitle(title,
channel)`. Other apps (Spotify…) already report clean metadata, so findLyrics gets
  `titleIsClean` and skips `cleanTitle`.
- One lookup chain per track change: the controller waits 400 ms after a key change (absorbs
  metadata trickling in and quick skips), cancels an in-flight chain when the track changes
  again (`findLyrics` checks an abort signal between requests), and restores the previous
  result without a lookup if the old key returns within 2 s. There is no polling.
- Cache: `tauri-plugin-sql` (SQLite) file `lyriclens.db`. It is a relative `sqlite:` path,
  resolved against the app config dir, which on Windows is the same folder as the app data
  dir (`%APPDATA%\app.lyriclens.desktop`). Migrations are in `src-tauri/src/db.rs`. Tables:
  `lyrics_cache`, `not_found` (retried after 7 days), `offsets` (per track key; positive =
  lyrics later; 0 deletes the row) and `manual_matches`. Lookup order: manual match → cache →
  recent not-found → network. Network errors are not cached as not-found.
- Position: every media-session update becomes a clock snapshot (sample time =
  `LastUpdatedTime`, never in the future). In dev builds the engine logs the observed drift
  and whether the clock smoothed or snapped, via `tauri-plugin-log`.

## 2026-11-28 — Intro offsets and duration-mismatch guard

- Music videos often have a spoken or instrumental intro the LRCLIB (audio) timing does not,
  so lyrics run early (e.g. a Coke Studio video 54 s longer than its LRCLIB track). There is no
  reliable way to know where the extra time is (intro vs outro), so nothing is applied
  automatically. Instead:
  - **Ctrl+Alt+S** = "singing starts now": the overlay sets the offset so the first sung
    line starts at the current position (`offsetForFirstLineNow`).
  - **Ctrl+Alt+Shift+Up/Down** step the offset by ±5 s (Ctrl+Alt+Up/Down stays ±250 ms).
  - The Now playing panel shows the video vs lyrics length gap, with a one-click
    "shift lyrics +N s" button.
  - All of these are saved per song like any other offset. The offset limit is ±5 min.
- Matching: with no trusted artist, title-only search accepted a candidate on the title alone
  (0.65 ≥ 0.6) even when the durations were 15 s or more apart. That matched different songs
  sharing one title word. Such a candidate now needs at least 2 other words from the video
  title / channel in its names (`contextOverlap`, `MIN_CONTEXT_OVERLAP`).

## 2026-11-28 — Lyrics in English letters (romanization)

- New setting `romanize` (default **on**, "Show lyrics in English letters"). When on:
  1. **Lookup prefers romanized uploads.** LRCLIB often has several uploads of a
     Hindi/Urdu song, some already in Roman Hindi/Urdu, and those are the best quality
     because a person wrote them. If the match's lyrics are mostly not Latin letters,
     `findLyrics` (`preferLatin`) picks a Latin-letter upload of the same song scoring
     within 0.15 of the match (strategy `latin-alt`). That costs at most one extra search,
     and only when the match came from `/api/get`. The cache stores the chosen upload.
  2. **On-screen transliteration** (`romanizeText` in core) for everything else, in
     casual Roman Hindi/Urdu, not academic diacritics. Devanagari is rule-based with
     schwa deletion and is fairly reliable. Urdu script mostly omits short vowels, so it
     uses a dictionary of ~120 common lyric words plus rules. Expect unusual spellings for
     rarer Urdu words. Gurmukhi and other scripts are shown unchanged for now.
- Transliteration happens in the overlay at display time, so timings are untouched and
  turning the setting off shows the original script again (unless the cache already
  holds a romanized upload).
- No external transliteration service is used. Everything runs locally.

## 2026-11-28 — Urdu shown as written; stricter titles; descriptions need the extension

- **Urdu romanization removed.** Rule-based Urdu → English letters was wrong too often,
  because Urdu leaves short vowels unwritten ("qissa" → "qasa", "ilzaam" → "alazaam"). With
  `romanize` on, Urdu-script lyrics are shown as written. English letters for Urdu songs come
  only from human-written sources (romanized LRCLIB uploads via `preferLatin`). Hindi
  (Devanagari) conversion stays. This supersedes the Urdu part of the previous entry.
- **Title similarity floor.** Token-set ratio scored a one-word title found inside a longer
  one as a full match ("Qissa" vs "Qissa-E-Gham Mein Tera Naam", "Sachi" vs "Young Sachi").
  `titleSimilarity` now blends it with a whole-string ratio against the candidate name as
  given, cleaned (`cleanTitle`) and without brackets. Candidates below 0.75 are rejected
  whatever their duration.
- **YouTube description lyrics** are not reachable from the desktop app: the Windows media
  session exposes title/artist/album/timeline only, with no URL, video ID or description.
  Reading them needs the browser extension (`apps/extension`). Deferred to that step. Plan:
  the content script sends the description with each track change, the description lyrics
  become the first source, and they are aligned to LRCLIB timestamps where possible.

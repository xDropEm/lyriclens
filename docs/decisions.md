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

## 2026-11-28 — Extension WebSocket server

- The browser extension talks to the desktop over a local WebSocket (`tokio-tungstenite`),
  bound to **127.0.0.1 only**, on the first free port of 48765–48770. The chosen port is
  saved in the `extension.json` store. Full protocol: `docs/protocol.md`.
- Security:
  - Only `chrome-extension://` / `extension://` origins pass the HTTP handshake.
  - An unknown extension must be approved by the user in the main window, and is closed
    after 30 s without approval.
  - Approval stores the origin plus the SHA-256 of the extension's 32-byte token, never the
    token itself.
  - Afterwards the token must match (constant-time compare of hashes).
  - The Origin header only stops web pages: any local process can forge it, so the token is
    the real credential.
- Every frame is validated (`parse_frame`): at most 16 KB, valid JSON, `protocolVersion = 1`,
  known type, sane values. Bad frames are answered with an `error` message and never crash
  the server.
- Clients are stale after 3 s without frames. The aggregate state is emitted as
  `extension-status`; valid updates as `extension-playback`. The lyrics engine still uses
  the media session; switching it to extension data is the next step.

## 2026-11-28 — Browser extension (Chrome / Edge, MV3)

- `apps/extension`, built with Vite in `build.ts`: one build per entry, because MV3 content
  scripts cannot be ES modules or share chunks. Content scripts are IIFE, the worker is a
  single-file ES module, and the popup is plain TS/HTML. No `@crxjs/vite-plugin` (an extra
  dependency, and uncertain support for Vite 8).
- Permissions: `storage` plus host access to `www.youtube.com` and `music.youtube.com` only.
  No `tabs` (`sender.tab.id` is enough) and no `<all_urls>`.
- MAIN-world script reads the player and page; the ISOLATED-world script validates and
  relays; the service worker owns the WebSocket. The Origin is then
  `chrome-extension://<id>` and web-page local-network rules do not apply.
- Metadata preference: YouTube Music `mediaSession` → description "Music" section (from the
  `yt-navigate-finish` response or a matching `ytInitialData`) → raw title / channel.
  Player responses and initial data are used only when their videoId matches the current
  video, because the page globals go stale after SPA navigation. All YouTube parsing is
  best-effort, bounded and tested with saved fixtures.
- Protocol addition: `ping` / `pong` keepalive every 20 s.
- Not yet used by the lyrics engine: the desktop still shows media-session data in Now
  playing; preferring extension data is the next step. (Superseded: see "Source arbiter"
  below.)

## 2026-11-28 — Source arbiter, YouTube track keys, corrections

- **Arbiter** (`packages/core/src/source.ts`, pure, time injected, Vitest-tested): the lyrics
  follow the extension when any tab sent an update less than 3 s ago with `paused = false`
  (an ad counts as playing). Among playing tabs, the one with the newest play event wins.
  If the extension is paused and the media session plays something else (Spotify, or a
  browser session whose title is not one of the live tabs), the media session wins.
  When nothing plays, the source that played last stays, so paused lyrics remain. With no
  live tab, the media session is used. A new choice must hold for **500 ms** before it
  becomes active, so the overlay does not flicker; the first choice is immediate. The
  engine re-evaluates on every input and every 250 ms.
- A browser media session with the same title as a live tab is treated as that tab:
  Windows reports pause with a delay, and the duplicate must not take over.
- **Track key** for extension tracks: `yt:<videoId>`. Offsets, manual matches, the cache
  and "not found" all use it. Media-session tracks keep their old key, so a song played
  through the extension and through the media session has two keys.
- **Lookup input** from the extension: `cleanMeta` when present (YouTube Music media
  session, description Music section), else raw title + channel + duration (findLyrics
  cleans them). Clean metadata arriving later for the same video restarts a lookup that
  has not finished.
- **Ads**: an ad never becomes a track (the current track and its lookup stay). The
  overlay shows "Ad" (`OverlayLyrics.kind = "ad"`) and the clock is paused.
- **Playback rate** comes from the extension update and feeds the clock.
- **Corrections**: "Wrong lyrics?" (button, **Ctrl+Alt+W**) searches LRCLIB and stores the
  pick in `manual_matches` for the key, then reloads. "No lyrics for this one" writes the
  key to the new `suppressed` table (migration v2), and `lookupTrack` returns
  `suppressed` before any cache or network access. It can be undone from the dialog or
  the panel.
- **Offset UI**: a slider of −5 s to +5 s in 50 ms steps in the main window, plus the
  existing hotkeys; saved per key as before. When the video is more than **8 s** longer
  than the matched lyrics, a hint suggests adjusting the offset; nothing is applied
  automatically.
- **Protocol fix**: `bye` with a `tabId` now only drops that tab (`extension-tab-gone`
  event) and keeps the connection; before, it closed the socket, which cut every tab of
  that browser. `bye` without `tabId` still closes it.

## 2026-11-29 — Tray, settings, monitors, logging (day-to-day use)

- **Tray** (`src-tauri/src/tray.rs`, Tauri `tray-icon` feature): left-click toggles the
  overlay. The menu has Show overlay, Lock overlay, Open LyricLens, Settings…, Pause lyrics
  and Quit. The check marks follow events, so hotkeys and the main window keep them right.
  Closing the main window hides it; Quit is only in the tray menu. The main window starts
  hidden (`visible: false`) and is shown unless "Start minimised" is on; the first run, or
  a failed tray, always shows it.
- **Settings storage**: overlay appearance and position stay in `overlay.json`
  (`OverlaySettings`, now with `textShadow`, `positionPreset` and `monitor`). App
  settings go in `settings.json` (`AppSettings`: start minimised, enabled sources, ignore
  list, hotkey overrides, first-run flag). Both use tauri-plugin-store; Rust is the source
  of truth and broadcasts every change. "Start with Windows" is not stored: the autostart
  plugin's registry entry is the truth, and it is off by default.
- **Hotkeys**: bindings are KeyboardEvent.code accelerators ("Ctrl+Alt+KeyL"), which the
  global-shortcut parser accepts. Only overrides are stored; "" means unbound. A conflict
  with another LyricLens action is refused. A combination owned by Windows or another app
  fails to register: it is reported, and the old binding is restored. A shortcut needs a
  modifier (Shift alone is refused), except F1–F24. New action: Pause lyrics, Ctrl+Alt+P.
- **Sources**: the media-session switch and the ignore list are applied in Rust, inside
  session selection (`select_active_filtered`). An ignored Teams call therefore does not
  hide a playing Spotify. Entries are case-insensitive substrings of the app id; the
  defaults are Teams and Zoom. The extension switch is applied in the lyrics engine
  (updates are ignored and tabs forgotten); the WebSocket server keeps running, so
  pairing still works.
- **Pause lyrics** is runtime-only: the overlay shows nothing; lookups and the clock keep
  running.
- **Monitors**: `positionPreset` is bottom centre, top centre or custom. Presets keep the
  user's overlay size and recompute the position on the chosen monitor. Dragging in edit
  mode switches to custom on the monitor it was dropped on; moves within 1.5 s of our own
  placement are ignored. A watchdog compares the monitor layout every 2 s and places the
  overlay again when it changes. An unplugged monitor stays selected and the overlay uses
  the primary until it returns. Placement is pure and unit-tested (`plan_placement`).
- **Cache management**: shows database size and row counts. "Clear lyrics cache" deletes
  `lyrics_cache` and `not_found` and keeps the user's corrections. Export / import cover
  offsets, manual matches and "No lyrics" keys as JSON (`lyriclens-corrections` v1,
  validated in core). Import upserts and skips invalid entries. The file dialogs and file
  access are Rust commands, so the webview gets no general filesystem permission.
- **Logging**: tauri-plugin-log writes `lyriclens.log` in the app log dir
  (`%LOCALAPPDATA%\app.lyriclens.desktop\logs`), rotating at 2 MB and keeping 5 files.
  "Open logs folder" and "Open the full extension guide" are fixed Rust commands
  (tauri-plugin-opener), so the webview cannot open arbitrary paths or URLs.
- **Icons**: a placeholder set generated by `pnpm --filter @lyriclens/desktop icons` from
  `src-tauri/icons/icon.svg`, the same artwork as the extension.
- Not done: a single-instance guard. Launching LyricLens twice gives two tray icons, and
  the second instance's extension server takes the next port.

## 2026-11-29 — Release packaging, CI and robustness review

- **Installer**: NSIS only (`bundle.targets = ["nsis"]`), x64
  (`--target x86_64-pc-windows-msvc`), per-user (`installMode: currentUser`, no admin
  prompt), publisher "Sumit", version 0.1.0 in tauri.conf.json, Cargo.toml and
  package.json. WebView2 uses `embedBootstrapper` (silent): about 1.8 MB more, and no
  separate download step for the installer itself. A pre-uninstall hook
  (`src-tauri/windows/installer-hooks.nsh`) removes the autostart Run entry, whose name
  is fixed to "LyricLens" in `lib.rs`. The Tauri uninstaller already closes a running
  LyricLens. No MSI: it is per-machine by nature and adds nothing for v1.
- **Code signing** is out of scope. Unsigned installers trigger SmartScreen ("Windows
  protected your PC" → More info → Run anyway); README and release notes say so.
- **`pnpm build`** = every workspace's `build` (core → extension → `tauri build`), then
  `pnpm --filter @lyriclens/extension package`. Both artifacts land in `release/`
  (gitignored). The desktop's web build is `build:web`, and tauri.conf's
  `beforeBuildCommand` uses it, so `tauri build` does not call itself.
- **Extension zip**: `scripts/package.ts` builds and zips `dist/` with a small
  dependency-free ZIP writer (`scripts/zip.ts`: deflate + CRC-32 from `node:zlib`,
  fixed timestamps, so the output is reproducible; tested). The zip name comes from
  manifest.json's version.
- **CI** (`.github/workflows/ci.yml`, windows-latest): lint, format, typecheck, Vitest,
  cargo fmt / clippy `-D warnings` / test on every push and PR. On a `v*` tag it checks
  that the tag matches both versions, runs `pnpm build` and publishes `release/*` with
  `gh release create`, so no third-party release action is needed.
- **Lint**: type-aware `no-floating-promises` / `no-misused-promises` for all app code
  (core, desktop, extension), so an unhandled promise fails CI.
- **No network polling**: LRCLIB is only called when a track changes (one lookup, cached,
  "not found" retried after 7 days) or when the user searches. The extension only talks
  to `127.0.0.1`; while the desktop app is off it retries there with 1/2/5/10 s backoff.

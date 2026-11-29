# LyricLens

Time-synced lyrics for whatever you are listening to, as a transparent, always-on-top
overlay on Windows. It follows YouTube and YouTube Music in Chrome or Edge (exactly, with
the browser extension) and Spotify or any other player that reports to Windows. Lyrics
come from [LRCLIB](https://lrclib.net).

<!-- Screenshots: replace with real captures before the first public release. -->

| Overlay on a video                         | Main window                                    |
| ------------------------------------------ | ---------------------------------------------- |
| _screenshot: docs/screenshots/overlay.png_ | _screenshot: docs/screenshots/main-window.png_ |

## Features

- Synced lyrics with the current line highlighted, 0–2 lines of context, plain lyrics
  scrolled when no synced version exists.
- Exact YouTube playback through the extension: position, playback speed, song metadata
  and ads (lyrics hide during ads).
- Hindi lyrics in English letters (romanized uploads preferred, Devanagari converted).
- Per-song offset (slider, hotkeys, "singing starts now"), "Wrong lyrics?" search to pick
  the right LRCLIB entry, "No lyrics for this one".
- Tray icon, start with Windows, start minimised, monitor choice, rebindable hotkeys.

## Install

1. **Desktop app:** download `LyricLens_0.1.0_x64-setup.exe` from the
   [latest release](https://github.com/xDropEm/lyriclens/releases/latest) and run it.
   It installs for your user only (no admin rights) and installs Microsoft WebView2 if it
   is missing.
   - The installer is **not code-signed**, so Windows SmartScreen shows "Windows protected
     your PC" the first time. Click **More info → Run anyway**. Your antivirus may also
     ask once.
2. **Browser extension** (for YouTube / YouTube Music; optional for Spotify):
   1. Download `lyriclens-extension-0.1.0.zip` from the same release and extract it to a
      folder you will keep (the browser loads it from there).
   2. Chrome: open `chrome://extensions` · Edge: open `edge://extensions`.
   3. Turn on **Developer mode**, click **Load unpacked** and select the extracted folder.
   4. Open a YouTube video. LyricLens asks "Allow LyricLens extension (id …)?": check
      the id matches the extension card and click **Allow**.

   Details and troubleshooting: [apps/extension/README.md](apps/extension/README.md).

Uninstall from Windows Settings → Apps → LyricLens; remove the extension from the
browser's extensions page.

## Hotkeys

Global (they work in any app). Change them in Settings → Hotkeys.

| Action                                | Default              |
| ------------------------------------- | -------------------- |
| Show / hide overlay                   | Ctrl+Alt+L           |
| Lock / unlock overlay (move, resize)  | Ctrl+Alt+E           |
| Lyrics later / earlier by 0.25 s      | Ctrl+Alt+↑ / ↓       |
| Lyrics later / earlier by 5 s         | Ctrl+Alt+Shift+↑ / ↓ |
| Reset offset                          | Ctrl+Alt+0           |
| Singing starts now (align first line) | Ctrl+Alt+S           |
| Wrong lyrics? (search LRCLIB)         | Ctrl+Alt+W           |
| Pause / resume lyrics                 | Ctrl+Alt+P           |

Tray icon: left-click shows / hides the overlay; right-click for the menu.

## Privacy

- To find lyrics, LyricLens sends the **song title, artist, album (when known) and
  duration** to `lrclib.net`, plus the text you type into the "Wrong lyrics?" search.
  Nothing else leaves your PC: no account, no analytics, no telemetry.
- The browser extension runs only on `www.youtube.com` and `music.youtube.com` and talks
  only to the desktop app on `127.0.0.1` (your own PC). It has no other network access.
- Lyrics, your offsets and corrections, settings and logs stay in your user profile
  (`%APPDATA%\app.lyriclens.desktop`, logs in `%LOCALAPPDATA%\app.lyriclens.desktop\logs`).

## Build from source

Requirements: Windows 10/11 x64, Node 24, pnpm 12, Rust (stable, MSVC), WebView2.

```powershell
pnpm install
pnpm dev     # run the desktop app in development
pnpm test    # Vitest; Rust: cd apps/desktop/src-tauri; cargo test
pnpm build   # release/: NSIS installer + extension zip
```

`pnpm package:extension` builds only the extension zip. Project layout, commands and
rules: [CLAUDE.md](CLAUDE.md). Design decisions: [docs/decisions.md](docs/decisions.md).
Release testing: [docs/test-checklist.md](docs/test-checklist.md).

## Credits

- Lyrics: [LRCLIB](https://lrclib.net), a free, open lyrics database run by volunteers.
  Thank you! Please consider contributing synced lyrics there.
- Built with [Tauri](https://tauri.app), React and TypeScript.

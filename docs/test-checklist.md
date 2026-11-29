# Release test checklist

Run this on a real Windows 10/11 x64 PC before tagging a release (`v<version>`). Use the
installer and extension zip from `release/` (`pnpm build`), not `pnpm dev`. Tick every box;
write down anything odd with the time and attach `lyriclens.log` (Settings → Logs → Open
logs folder).

Build under test: `LyricLens_<version>_x64-setup.exe` + `lyriclens-extension-<version>.zip`
Tester / date / Windows version / browser + version: ______________________

## Test songs

Use the same five songs every release; they cover the cases that broke before.

| #   | Song                         | Where                         | What it exercises                                     |
| --- | ---------------------------- | ----------------------------- | ----------------------------------------------------- |
| S1  | Ed Sheeran – Shape of You    | YouTube, official music video | English synced lyrics, raw title cleaning             |
| S2  | Arijit Singh – Kesariya      | YouTube Music                 | Page metadata (`clean-meta`), Hindi → English letters |
| S3  | Arijit Singh – Tum Hi Ho     | YouTube, lyric video          | Hindi lyrics, title with extra text                   |
| S4  | Diwanay Dil (music video)    | YouTube                       | Long intro: offset hint, Ctrl+Alt+S, Urdu as written  |
| S5  | The Weeknd – Blinding Lights | Spotify desktop app           | Media-session source (no extension)                   |

For every song: lyrics appear within ~2 s, the highlighted line matches the singing
(±0.3 s after any offset you set), and the main window's "Following" chip names the
expected source.

## Install and first run

- [ ] **Install fresh** on a PC (or Windows user) that never had LyricLens: run the
      installer. SmartScreen warns ("Windows protected your PC") → More info → Run anyway.
      No admin prompt (per-user install). WebView2 installs silently if missing.
- [ ] Start menu has a "LyricLens" folder with the app; the app starts after install.
- [ ] The first-run screen appears and explains the extension.
- [ ] **First-run pairing:** extract the extension zip, load it unpacked in Chrome
      (`chrome://extensions` → Developer mode → Load unpacked). Open a YouTube video. The
      LyricLens window shows "Allow LyricLens extension (id …)?": the id matches the
      extension card → Allow. First-run "Pairing" turns to Connected; the popup says
      Connected. Click Done.
- [ ] Restart LyricLens: no first-run screen; the extension reconnects by itself (no
      second approval).

## Songs and playback

- [ ] **S1–S5** all pass the checks above. S2 shows strategy `clean-meta`; S4 shows the
      "Video is longer than the song — adjust offset?" hint; S5 follows "Windows media
      session · Spotify.exe".
- [ ] **Ads:** play a video with a pre-roll ad. Overlay shows "Ad", panel shows "Ad playing";
      when the ad ends the song's lyrics start in sync. A mid-roll ad does not restart the
      lookup.
- [ ] **Seeking:** in S1 jump forward 60 s, back 30 s, and drag the scrubber. Lyrics follow
      within ~0.3 s each time.
- [ ] **Speed 1.25×:** set S1 to 1.25× (YouTube settings → Playback speed). Lyrics keep pace
      for a full minute; back to 1× stays in sync.
- [ ] **Two YouTube tabs:** play S1 in tab A, then S3 in tab B → follows B. Pause B →
      back to A after ~0.5 s. Close B → A keeps updating (the connection is not dropped).
- [ ] **Spotify fallback:** pause YouTube, play S5 in Spotify → switches to Spotify within
      ~1 s. Resume YouTube → back to the extension.
- [ ] **Browser closed:** with S1 playing, close the browser completely. Within ~4 s the
      overlay falls back to the media session (or shows nothing); no error, no crash.
      Reopen the browser and play: reconnects without approval.

## System events

- [ ] **Sleep / resume:** with S5 playing, sleep the PC (Start → Power → Sleep), wait
      1 min, wake it. LyricLens still runs, hotkeys work, lyrics resync once playback
      resumes; the extension reconnects (popup: Connected) within ~15 s.
- [ ] **Monitor change** (two monitors): Settings → Overlay → Monitor = the second one →
      overlay moves there. Unplug it → overlay moves to the primary within ~2 s; plug it
      back → returns. Restart LyricLens: still on the chosen monitor.
- [ ] **Fullscreen YouTube:** play S1 fullscreen (F) in the browser. The overlay stays
      visible on top within ~2 s and is click-through (clicks reach the video).
- [ ] Tray: left-click toggles the overlay; menu items Show / Lock / Open / Settings /
      Pause lyrics / Quit all work. Closing the main window hides it to the tray.

## Persistence

- [ ] **Offset persistence:** in S4 press Ctrl+Alt+S when the singing starts (or use the
      slider). Play another song, come back to S4: the same offset is applied. Restart
      LyricLens and play S4 again: still applied.
- [ ] **Wrong-lyrics fix persistence:** on any song press Ctrl+Alt+W, pick a different
      LRCLIB result → overlay reloads with it. Play another song and come back, then
      restart LyricLens: the picked lyrics are still used ("from cache", strategy
      `manual`). Undo by picking the original result again.
- [ ] Settings (font, colours, position preset, a rebound hotkey) survive a restart.

## Uninstall

- [ ] Turn on Settings → Startup → "Start LyricLens when I sign in to Windows" (to check it
      is cleaned up).
- [ ] **Uninstall leaves no running process:** with LyricLens running, uninstall from
      Windows Settings → Apps. The uninstaller asks to close LyricLens (or closes it).
      Afterwards Task Manager shows no `lyriclens.exe`, the tray icon is gone, the Start
      menu entry is gone, and `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` has no
      "LyricLens" value. Sign out and in: nothing starts.
- [ ] The browser extension shows "Desktop app not running" and keeps retrying quietly
      (no error popups).

Result: ☐ pass ☐ fail — notes: ______________________

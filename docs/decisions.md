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

# LyricLens

LyricLens is a Windows desktop app that shows time-synced song lyrics as a transparent,
always-on-top overlay for the song currently playing — mainly YouTube / YouTube Music in
Chrome or Edge. Lyrics come from the LRCLIB public API. Stack decisions: `docs/decisions.md`.

## Repo layout

```
apps/desktop/            Tauri v2 app: React 18 + TS + Vite frontend (src/)
apps/desktop/src-tauri/  Rust backend (media_source module = platform boundary)
apps/extension/          Browser extension (placeholder, built later)
packages/core/           Shared TS library (ESM, tsup, Vitest) — @lyriclens/core
docs/decisions.md        Stack / architecture decisions
docs/protocol.md         Extension <-> desktop protocol
```

## Commands (run from repo root unless noted)

- Install: `pnpm install`
- Dev (launch desktop app): `pnpm dev`
- Tests (all workspaces): `pnpm test`
- Lint: `pnpm lint` · Format: `pnpm format` (check only: `pnpm format:check`)
- Typecheck: `pnpm typecheck`
- Build: `pnpm build`
- Rust (in `apps/desktop/src-tauri`): `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`

## Rules

- TypeScript strict mode everywhere; no `any` (ESLint enforces `no-explicit-any`).
- Shared logic goes in `packages/core` and must have Vitest tests.
- Rust code must pass `cargo clippy -- -D warnings` and be rustfmt-formatted.
- Never commit secrets (`.env*` files are gitignored; LRCLIB needs no key).
- Keep `docs/decisions.md` updated whenever a decision changes.
- Windows is the only target platform for v1, but keep all platform-specific Rust code behind
  the `media_source` module boundary so Linux/macOS can be added later.
- Before saying a task is done, run `pnpm test`, `pnpm typecheck`, and
  `cargo clippy --all-targets -- -D warnings` (in `apps/desktop/src-tauri`) and show the output.

//! Local WebSocket server for the LyricLens browser extension.
//!
//! - Listens on 127.0.0.1 only, first free port of 48765–48770.
//! - Accepts only `chrome-extension://` / `extension://` origins; unknown extensions must be
//!   approved by the user in the main window (pairing), then their token must match.
//! - Validated playback updates are emitted as `extension-playback`; connection health as
//!   `extension-status`.
//!
//! See docs/protocol.md.

pub mod pairing;
pub mod protocol;
/// Commands must be registered as `extension_server::server::<name>` (Tauri's command
/// macro generates helpers next to the function, which a re-export would not carry).
pub mod server;

pub use server::start;

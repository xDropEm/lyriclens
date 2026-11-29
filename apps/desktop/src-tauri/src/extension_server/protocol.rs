//! Wire protocol between the browser extension and the desktop app.
//! Mirrors packages/core/src/protocol.ts; documented in docs/protocol.md.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PROTOCOL_VERSION: u32 = 1;
/// Frames larger than this (UTF-8 bytes) are rejected with `error { code: "too-large" }`.
pub const MAX_FRAME_BYTES: usize = 16 * 1024;
/// Hard cap enforced by the WebSocket layer; larger messages close the connection.
pub const MAX_MESSAGE_BYTES: usize = 64 * 1024;

const MAX_SHORT_STRING: usize = 512;
const MAX_URL: usize = 2048;
const MAX_TOKEN_HEX: usize = 64;

// ---------------------------------------------------------------------------
// Client → desktop

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanMeta {
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackUpdate {
    pub protocol_version: u32,
    pub source: String,
    pub tab_id: i64,
    pub video_id: String,
    pub url: String,
    pub title: String,
    pub channel: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clean_meta: Option<CleanMeta>,
    pub duration_sec: f64,
    pub position_sec: f64,
    pub playback_rate: f64,
    pub paused: bool,
    pub is_ad: bool,
    pub sent_at_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub protocol_version: u32,
    pub token: String,
    pub ext_version: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bye {
    pub protocol_version: u32,
    #[serde(default)]
    pub tab_id: Option<i64>,
    #[serde(default)]
    pub reason: Option<String>,
}

/// Keepalive sent every 20 s by the extension (browsers cannot send WebSocket pings).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ping {
    pub protocol_version: u32,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ClientMessage {
    Hello(Hello),
    Playback(PlaybackUpdate),
    Bye(Bye),
    Ping(Ping),
}

// ---------------------------------------------------------------------------
// Desktop → client

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WelcomeStatus {
    Paired,
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RejectReason {
    BadToken,
    Denied,
    Timeout,
    HelloRequired,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum ServerMessage {
    Welcome {
        protocol_version: u32,
        status: WelcomeStatus,
    },
    Paired {
        protocol_version: u32,
    },
    Pong {
        protocol_version: u32,
    },
    Rejected {
        protocol_version: u32,
        reason: RejectReason,
    },
    Error {
        protocol_version: u32,
        code: &'static str,
        message: String,
    },
}

impl ServerMessage {
    pub fn welcome(status: WelcomeStatus) -> Self {
        Self::Welcome {
            protocol_version: PROTOCOL_VERSION,
            status,
        }
    }

    pub fn pong() -> Self {
        Self::Pong {
            protocol_version: PROTOCOL_VERSION,
        }
    }

    pub fn paired() -> Self {
        Self::Paired {
            protocol_version: PROTOCOL_VERSION,
        }
    }

    pub fn rejected(reason: RejectReason) -> Self {
        Self::Rejected {
            protocol_version: PROTOCOL_VERSION,
            reason,
        }
    }

    pub fn error(err: &FrameError) -> Self {
        Self::Error {
            protocol_version: PROTOCOL_VERSION,
            code: err.code(),
            message: err.to_string(),
        }
    }

    pub fn not_authenticated() -> Self {
        Self::Error {
            protocol_version: PROTOCOL_VERSION,
            code: "not-authenticated",
            message: "pair first: send hello and wait for paired".into(),
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".into())
    }
}

// ---------------------------------------------------------------------------
// Frame validation

#[derive(Debug, Clone, PartialEq)]
pub enum FrameError {
    TooLarge(usize),
    InvalidJson(String),
    UnsupportedVersion(Option<i64>),
    InvalidMessage(String),
}

impl FrameError {
    /// Matches `ErrorCode` in packages/core/src/protocol.ts.
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooLarge(_) => "too-large",
            Self::InvalidJson(_) => "invalid-json",
            Self::UnsupportedVersion(_) => "unsupported-version",
            Self::InvalidMessage(_) => "invalid-message",
        }
    }
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge(n) => write!(f, "frame of {n} bytes exceeds {MAX_FRAME_BYTES} bytes"),
            Self::InvalidJson(e) => write!(f, "invalid JSON: {e}"),
            Self::UnsupportedVersion(Some(v)) => {
                write!(
                    f,
                    "protocolVersion {v} is not supported (expected {PROTOCOL_VERSION})"
                )
            }
            Self::UnsupportedVersion(None) => write!(f, "protocolVersion is missing"),
            Self::InvalidMessage(e) => write!(f, "invalid message: {e}"),
        }
    }
}

fn invalid(msg: impl Into<String>) -> FrameError {
    FrameError::InvalidMessage(msg.into())
}

fn check_len(name: &str, value: &str, max: usize) -> Result<(), FrameError> {
    if value.len() > max {
        return Err(invalid(format!("{name} longer than {max} bytes")));
    }
    Ok(())
}

fn check_non_negative(name: &str, value: f64) -> Result<(), FrameError> {
    if !value.is_finite() || value < 0.0 {
        return Err(invalid(format!(
            "{name} must be a finite, non-negative number"
        )));
    }
    Ok(())
}

fn validate_playback(p: &PlaybackUpdate) -> Result<(), FrameError> {
    if p.source != "extension" {
        return Err(invalid("source must be \"extension\""));
    }
    check_len("videoId", &p.video_id, 64)?;
    check_len("url", &p.url, MAX_URL)?;
    check_len("title", &p.title, MAX_SHORT_STRING)?;
    check_len("channel", &p.channel, MAX_SHORT_STRING)?;
    if let Some(m) = &p.clean_meta {
        check_len("cleanMeta.title", &m.title, MAX_SHORT_STRING)?;
        check_len("cleanMeta.artist", &m.artist, MAX_SHORT_STRING)?;
        check_len(
            "cleanMeta.album",
            m.album.as_deref().unwrap_or(""),
            MAX_SHORT_STRING,
        )?;
    }
    check_non_negative("durationSec", p.duration_sec)?;
    check_non_negative("positionSec", p.position_sec)?;
    check_non_negative("sentAtMs", p.sent_at_ms)?;
    if !p.playback_rate.is_finite() || p.playback_rate <= 0.0 || p.playback_rate > 16.0 {
        return Err(invalid("playbackRate must be in (0, 16]"));
    }
    Ok(())
}

/// Parses and validates one text frame. Never panics on any input.
pub fn parse_frame(text: &str) -> Result<ClientMessage, FrameError> {
    if text.len() > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge(text.len()));
    }
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|e| FrameError::InvalidJson(e.to_string()))?;
    let version = value
        .get("protocolVersion")
        .and_then(serde_json::Value::as_i64);
    if version != Some(i64::from(PROTOCOL_VERSION)) {
        return Err(FrameError::UnsupportedVersion(version));
    }
    let message: ClientMessage =
        serde_json::from_value(value).map_err(|e| invalid(e.to_string()))?;
    match &message {
        ClientMessage::Hello(h) => {
            if !is_valid_token(&h.token) {
                return Err(invalid("token must be 64 lowercase hex characters"));
            }
            check_len("extVersion", &h.ext_version, 64)?;
        }
        ClientMessage::Playback(p) => validate_playback(p)?,
        ClientMessage::Bye(b) => check_len("reason", b.reason.as_deref().unwrap_or(""), 256)?,
        ClientMessage::Ping(_) => {}
    }
    Ok(message)
}

// ---------------------------------------------------------------------------
// Origins and tokens

/// Accepts only `chrome-extension://<id>` and `extension://<id>` origins (ids are letters,
/// digits, `-`, `_`, at most 64 chars). Returns the normalised lower-case origin.
pub fn parse_extension_origin(origin: &str) -> Option<String> {
    let (scheme, rest) = origin.trim().split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "chrome-extension" && scheme != "extension" {
        return None;
    }
    let id = rest.strip_suffix('/').unwrap_or(rest);
    let valid_id = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    valid_id.then(|| format!("{scheme}://{}", id.to_ascii_lowercase()))
}

/// The id part of a normalised extension origin.
pub fn extension_id(origin: &str) -> &str {
    origin.split_once("://").map_or(origin, |(_, id)| id)
}

/// 32 bytes as 64 lowercase hex characters.
pub fn is_valid_token(token: &str) -> bool {
    token.len() == MAX_TOKEN_HEX
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// SHA-256 of the token, hex encoded. Only this hash is stored.
pub fn token_hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// Comparison whose duration does not depend on where the inputs differ.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn playback_json(extra: &str) -> String {
        format!(
            r#"{{"type":"playback","protocolVersion":1,"source":"extension","tabId":7,
            "videoId":"abc123","url":"https://www.youtube.com/watch?v=abc123","title":"Song",
            "channel":"Artist","durationSec":200,"positionSec":12.5,"playbackRate":1,
            "paused":false,"isAd":false,"sentAtMs":1700000000000{extra}}}"#
        )
    }

    #[test]
    fn parses_valid_messages() {
        let hello = format!(
            r#"{{"type":"hello","protocolVersion":1,"token":"{TOKEN}","extVersion":"0.1.0"}}"#
        );
        assert!(matches!(parse_frame(&hello), Ok(ClientMessage::Hello(h)) if h.token == TOKEN));

        match parse_frame(&playback_json("")) {
            Ok(ClientMessage::Playback(p)) => {
                assert_eq!(p.video_id, "abc123");
                assert_eq!(p.position_sec, 12.5);
                assert!(p.clean_meta.is_none());
            }
            other => panic!("unexpected {other:?}"),
        }

        let with_meta = playback_json(r#","cleanMeta":{"title":"Song","artist":"Artist"}"#);
        assert!(
            matches!(parse_frame(&with_meta), Ok(ClientMessage::Playback(p)) if p.clean_meta.is_some())
        );

        assert!(matches!(
            parse_frame(r#"{"type":"bye","protocolVersion":1,"reason":"tab-closed"}"#),
            Ok(ClientMessage::Bye(_))
        ));
    }

    #[test]
    fn parses_ping_and_serializes_pong() {
        assert!(matches!(
            parse_frame(r#"{"type":"ping","protocolVersion":1}"#),
            Ok(ClientMessage::Ping(_))
        ));
        assert_eq!(
            ServerMessage::pong().to_json(),
            r#"{"type":"pong","protocolVersion":1}"#
        );
    }

    #[test]
    fn ignores_unknown_fields_for_forward_compatibility() {
        assert!(parse_frame(&playback_json(r#","futureField":true"#)).is_ok());
    }

    #[test]
    fn rejects_oversized_frames_before_parsing() {
        let big = format!(
            r#"{{"type":"bye","protocolVersion":1,"reason":"{}"}}"#,
            "x".repeat(MAX_FRAME_BYTES)
        );
        assert!(matches!(parse_frame(&big), Err(FrameError::TooLarge(n)) if n > MAX_FRAME_BYTES));
        let exactly = "x".repeat(MAX_FRAME_BYTES);
        assert!(!matches!(
            parse_frame(&exactly),
            Err(FrameError::TooLarge(_))
        ));
    }

    #[test]
    fn rejects_invalid_json() {
        for bad in ["", "{", "not json", "{\"type\":}", "\u{0}"] {
            let err = parse_frame(bad).expect_err(bad);
            assert_eq!(err.code(), "invalid-json", "{bad:?}");
        }
    }

    #[test]
    fn rejects_missing_or_wrong_protocol_version() {
        assert_eq!(
            parse_frame(r#"{"type":"bye"}"#),
            Err(FrameError::UnsupportedVersion(None))
        );
        assert_eq!(
            parse_frame(r#"{"type":"bye","protocolVersion":2}"#),
            Err(FrameError::UnsupportedVersion(Some(2)))
        );
        assert_eq!(
            parse_frame(r#"{"type":"bye","protocolVersion":"1"}"#),
            Err(FrameError::UnsupportedVersion(None))
        );
        assert_eq!(
            parse_frame("[1,2]").map_err(|e| e.code()),
            Err("unsupported-version")
        );
    }

    #[test]
    fn rejects_unknown_types_and_wrong_shapes() {
        for bad in [
            r#"{"type":"teleport","protocolVersion":1}"#,
            r#"{"protocolVersion":1}"#,
            r#"{"type":"playback","protocolVersion":1}"#,
            r#"{"type":"hello","protocolVersion":1,"token":5,"extVersion":"1"}"#,
        ] {
            assert_eq!(
                parse_frame(bad).map_err(|e| e.code()),
                Err("invalid-message"),
                "{bad}"
            );
        }
    }

    #[test]
    fn rejects_bad_values() {
        for extra in [
            r#","source":"page""#,
            r#","positionSec":-1"#,
            r#","playbackRate":0"#,
            r#","playbackRate":100"#,
            r#","durationSec":1e400"#,
        ] {
            // later keys win in serde_json, so `extra` overrides the defaults
            let frame = playback_json(extra);
            let r = parse_frame(&frame);
            assert!(r.is_err(), "{extra} should be rejected, got {r:?}");
        }
        let long_title = playback_json(&format!(r#","title":"{}""#, "t".repeat(600)));
        assert_eq!(
            parse_frame(&long_title).map_err(|e| e.code()),
            Err("invalid-message")
        );
    }

    #[test]
    fn hello_requires_a_well_formed_token() {
        for token in [
            "abc",
            &TOKEN.to_uppercase(),
            &"g".repeat(64),
            &format!("{TOKEN}0"),
        ] {
            let frame = format!(
                r#"{{"type":"hello","protocolVersion":1,"token":"{token}","extVersion":"0.1.0"}}"#
            );
            assert_eq!(
                parse_frame(&frame).map_err(|e| e.code()),
                Err("invalid-message")
            );
        }
    }

    #[test]
    fn origin_rules() {
        assert_eq!(
            parse_extension_origin("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
            Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop".into())
        );
        assert_eq!(
            parse_extension_origin("Chrome-Extension://ABCdef/"),
            Some("chrome-extension://abcdef".into())
        );
        assert_eq!(
            parse_extension_origin("extension://lyriclens-dev_1"),
            Some("extension://lyriclens-dev_1".into())
        );
        for bad in [
            "",
            "null",
            "http://localhost:1420",
            "https://evil.example",
            "moz-extension://abc",
            "chrome-extension://",
            "chrome-extension://abc/path",
            "chrome-extension://abc.def",
            "chrome-extension://a b",
        ] {
            assert_eq!(parse_extension_origin(bad), None, "{bad:?}");
        }
        assert_eq!(extension_id("chrome-extension://abc"), "abc");
    }

    #[test]
    fn token_hashing_and_comparison() {
        assert!(is_valid_token(TOKEN));
        assert_eq!(token_hash(TOKEN).len(), 64);
        assert_eq!(token_hash(TOKEN), token_hash(TOKEN));
        assert_ne!(token_hash(TOKEN), token_hash(&"f".repeat(64)));
        assert!(constant_time_eq("abc", "abc"));
        assert!(!constant_time_eq("abc", "abd"));
        assert!(!constant_time_eq("abc", "abcd"));
    }

    #[test]
    fn server_messages_serialize_to_the_documented_shape() {
        assert_eq!(
            ServerMessage::welcome(WelcomeStatus::Pending).to_json(),
            r#"{"type":"welcome","protocolVersion":1,"status":"pending"}"#
        );
        assert_eq!(
            ServerMessage::paired().to_json(),
            r#"{"type":"paired","protocolVersion":1}"#
        );
        assert_eq!(
            ServerMessage::rejected(RejectReason::BadToken).to_json(),
            r#"{"type":"rejected","protocolVersion":1,"reason":"bad-token"}"#
        );
        let err = ServerMessage::error(&FrameError::TooLarge(20_000)).to_json();
        assert!(err.starts_with(r#"{"type":"error","protocolVersion":1,"code":"too-large""#));
    }
}

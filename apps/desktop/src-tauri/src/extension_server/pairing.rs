//! Approved extensions (origin + token hash) and client status aggregation. Pure logic.

use serde::{Deserialize, Serialize};

use super::protocol::{constant_time_eq, extension_id, token_hash};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovedExtension {
    pub origin: String,
    /// SHA-256 (hex) of the extension's token; the token itself is never stored.
    pub token_hash: String,
    pub approved_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthCheck {
    Approved,
    /// The origin has never been approved: ask the user.
    UnknownOrigin,
    /// The origin is approved but the token does not match: reject.
    BadToken,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovedExtensions(pub Vec<ApprovedExtension>);

impl ApprovedExtensions {
    pub fn check(&self, origin: &str, token: &str) -> AuthCheck {
        match self.0.iter().find(|e| e.origin == origin) {
            None => AuthCheck::UnknownOrigin,
            Some(e) if constant_time_eq(&e.token_hash, &token_hash(token)) => AuthCheck::Approved,
            Some(_) => AuthCheck::BadToken,
        }
    }

    /// Approves (or re-approves with a new token) an origin.
    pub fn approve(&mut self, origin: &str, token: &str, now_ms: i64) {
        self.0.retain(|e| e.origin != origin);
        self.0.push(ApprovedExtension {
            origin: origin.to_string(),
            token_hash: token_hash(token),
            approved_at_ms: now_ms,
        });
    }

    /// Removes an origin; returns whether it was present.
    pub fn forget(&mut self, origin: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|e| e.origin != origin);
        self.0.len() != before
    }

    /// Public view for the UI (no hashes).
    pub fn summaries(&self) -> Vec<ExtensionSummary> {
        self.0
            .iter()
            .map(|e| ExtensionSummary {
                origin: e.origin.clone(),
                extension_id: extension_id(&e.origin).to_string(),
                approved_at_ms: e.approved_at_ms,
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionSummary {
    pub origin: String,
    pub extension_id: String,
    pub approved_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkState {
    Connected,
    Stale,
    Disconnected,
}

/// Payload of the `extension-status` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionStatus {
    pub state: LinkState,
    /// Authenticated clients (fresh + stale).
    pub clients: usize,
    pub stale_clients: usize,
    pub pending_pairings: usize,
    pub port: Option<u16>,
}

/// Aggregates authenticated clients' last-frame times into a status.
pub fn aggregate(
    last_seen_ms: &[i64],
    now_ms: i64,
    stale_after_ms: i64,
    pending_pairings: usize,
    port: Option<u16>,
) -> ExtensionStatus {
    let stale = last_seen_ms
        .iter()
        .filter(|&&t| now_ms - t > stale_after_ms)
        .count();
    let clients = last_seen_ms.len();
    let state = if clients > stale {
        LinkState::Connected
    } else if clients > 0 {
        LinkState::Stale
    } else {
        LinkState::Disconnected
    };
    ExtensionStatus {
        state,
        clients,
        stale_clients: stale,
        pending_pairings,
        port,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "chrome-extension://abc";
    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const OTHER: &str = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

    #[test]
    fn unknown_origin_needs_pairing() {
        assert_eq!(
            ApprovedExtensions::default().check(ORIGIN, TOKEN),
            AuthCheck::UnknownOrigin
        );
    }

    #[test]
    fn approved_origin_requires_the_same_token() {
        let mut a = ApprovedExtensions::default();
        a.approve(ORIGIN, TOKEN, 1);
        assert_eq!(a.check(ORIGIN, TOKEN), AuthCheck::Approved);
        assert_eq!(a.check(ORIGIN, OTHER), AuthCheck::BadToken);
        assert_eq!(
            a.check("chrome-extension://other", TOKEN),
            AuthCheck::UnknownOrigin
        );
    }

    #[test]
    fn only_the_hash_is_stored() {
        let mut a = ApprovedExtensions::default();
        a.approve(ORIGIN, TOKEN, 1);
        let json = serde_json::to_string(&a).unwrap_or_default();
        assert!(!json.contains(TOKEN));
        assert!(json.contains(&token_hash(TOKEN)));
    }

    #[test]
    fn reapproving_replaces_the_token_and_forget_removes() {
        let mut a = ApprovedExtensions::default();
        a.approve(ORIGIN, TOKEN, 1);
        a.approve(ORIGIN, OTHER, 2);
        assert_eq!(a.0.len(), 1);
        assert_eq!(a.check(ORIGIN, OTHER), AuthCheck::Approved);
        assert_eq!(a.check(ORIGIN, TOKEN), AuthCheck::BadToken);
        assert!(a.forget(ORIGIN));
        assert!(!a.forget(ORIGIN));
        assert_eq!(a.check(ORIGIN, OTHER), AuthCheck::UnknownOrigin);
    }

    #[test]
    fn summaries_hide_hashes() {
        let mut a = ApprovedExtensions::default();
        a.approve(ORIGIN, TOKEN, 5);
        let s = a.summaries();
        assert_eq!(s[0].extension_id, "abc");
        let json = serde_json::to_string(&s).unwrap_or_default();
        assert!(!json.contains("tokenHash"));
    }

    #[test]
    fn status_aggregation() {
        let d = aggregate(&[], 10_000, 3_000, 0, Some(48765));
        assert_eq!(d.state, LinkState::Disconnected);
        assert_eq!(d.port, Some(48765));

        let c = aggregate(&[9_000, 5_000], 10_000, 3_000, 1, None);
        assert_eq!(
            (c.state, c.clients, c.stale_clients, c.pending_pairings),
            (LinkState::Connected, 2, 1, 1)
        );

        let s = aggregate(&[5_000], 10_000, 3_000, 0, None);
        assert_eq!((s.state, s.stale_clients), (LinkState::Stale, 1));

        // exactly 3 s is not yet stale
        assert_eq!(
            aggregate(&[7_000], 10_000, 3_000, 0, None).state,
            LinkState::Connected
        );
    }
}

//! Platform boundary for detecting the currently playing media.
//!
//! All OS-specific code (e.g. Windows SMTC / GlobalSystemMediaTransportControls)
//! must live behind this module so other platforms can be added later.
//! Nothing is implemented yet.

/// Name of the platform backend compiled into this build.
pub fn backend_name() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else {
        "unsupported"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backend_name_is_known() {
        assert!(["windows", "unsupported"].contains(&backend_name()));
    }
}

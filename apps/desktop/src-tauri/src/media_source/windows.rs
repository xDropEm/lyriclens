//! Windows implementation using `Windows.Media.Control`
//! (GlobalSystemMediaTransportControlsSessionManager).
//!
//! A dedicated thread joins the multi-threaded WinRT apartment, tracks every media
//! session, and re-reads a session whenever one of its events fires. WinRT event
//! handlers run on thread-pool threads and only post a [`Signal`] back to the worker;
//! all WinRT reads happen on the worker. The active session is also polled every second
//! because browsers debounce timeline updates.
//!
//! WinRT failures are logged and skipped; nothing here panics.

use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

use ::windows::core::{IUnknown, Interface, Result as WinResult, RuntimeType, HSTRING};
use ::windows::Foundation::TypedEventHandler;
use ::windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as WinStatus,
};
use ::windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use tokio::sync::mpsc::UnboundedSender;

use super::{
    current_filter, duration_ms, filetime_to_unix_ms, now_unix_ms, select_active_filtered,
    ticks_to_ms, NowPlaying, PlaybackStatus, SessionSnapshot,
};

const POLL_INTERVAL: Duration = Duration::from_secs(1);

/// Posted by WinRT event handlers to the worker thread.
enum Signal {
    SessionsChanged,
    SessionChanged(u64),
}

pub fn spawn(tx: UnboundedSender<Option<NowPlaying>>) {
    let started = thread::Builder::new()
        .name("media-source".into())
        .spawn(move || run(&tx));
    if let Err(e) = started {
        log::error!("media source: failed to start thread: {e}");
    }
}

fn run(tx: &UnboundedSender<Option<NowPlaying>>) {
    // SAFETY: first WinRT call on this freshly created thread; balanced by RoUninitialize
    // below after every WinRT object created in `watch` has been dropped.
    if let Err(e) = unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
        log::error!("media source: RoInitialize failed, media detection disabled: {e}");
        return;
    }
    watch(tx);
    // SAFETY: matches the successful RoInitialize above on the same thread.
    unsafe { RoUninitialize() };
}

fn watch(tx: &UnboundedSender<Option<NowPlaying>>) {
    let manager = match Manager::RequestAsync().and_then(|op| op.join()) {
        Ok(m) => m,
        Err(e) => {
            log::error!("media source: Windows media session API unavailable: {e}");
            return;
        }
    };
    log::info!("media source: session manager ready");

    let (sig_tx, sig_rx) = mpsc::channel();
    let sessions_token = {
        let sig = sig_tx.clone();
        manager
            .SessionsChanged(&TypedEventHandler::new(move |_, _| {
                let _ = sig.send(Signal::SessionsChanged);
                Ok(())
            }))
            .map_err(|e| log::warn!("media source: SessionsChanged subscribe failed: {e}"))
            .ok()
    };

    let mut watcher = Watcher {
        manager,
        signals: sig_tx,
        sessions: Vec::new(),
        next_id: 1,
        last_sent: None,
    };
    watcher.resync();
    if watcher.publish(tx) {
        watcher.event_loop(&sig_rx, tx);
    }

    if let Some(token) = sessions_token {
        if let Err(e) = watcher.manager.RemoveSessionsChanged(token) {
            log::debug!("media source: RemoveSessionsChanged failed: {e}");
        }
    }
    // Dropping `watcher` unsubscribes every session (see `Tracked::drop`).
}

/// A session we are subscribed to.
struct Tracked {
    id: u64,
    /// COM identity (IUnknown pointer) used to recognise the session across GetSessions calls.
    identity: usize,
    session: Session,
    media_token: Option<i64>,
    timeline_token: Option<i64>,
    playback_token: Option<i64>,
    snapshot: SessionSnapshot,
}

impl Drop for Tracked {
    fn drop(&mut self) {
        if let Some(t) = self.media_token {
            if let Err(e) = self.session.RemoveMediaPropertiesChanged(t) {
                log::debug!("media source: RemoveMediaPropertiesChanged failed: {e}");
            }
        }
        if let Some(t) = self.timeline_token {
            if let Err(e) = self.session.RemoveTimelinePropertiesChanged(t) {
                log::debug!("media source: RemoveTimelinePropertiesChanged failed: {e}");
            }
        }
        if let Some(t) = self.playback_token {
            if let Err(e) = self.session.RemovePlaybackInfoChanged(t) {
                log::debug!("media source: RemovePlaybackInfoChanged failed: {e}");
            }
        }
    }
}

struct Watcher {
    manager: Manager,
    signals: Sender<Signal>,
    sessions: Vec<Tracked>,
    next_id: u64,
    last_sent: Option<NowPlaying>,
}

impl Watcher {
    fn event_loop(&mut self, signals: &Receiver<Signal>, tx: &UnboundedSender<Option<NowPlaying>>) {
        let mut next_poll = Instant::now() + POLL_INTERVAL;
        loop {
            let wait = next_poll.saturating_duration_since(Instant::now());
            match signals.recv_timeout(wait) {
                Ok(first) => {
                    // Coalesce bursts: browsers often fire several events per change.
                    let mut resync = false;
                    let mut changed: Vec<u64> = Vec::new();
                    for signal in std::iter::once(first).chain(signals.try_iter()) {
                        match signal {
                            Signal::SessionsChanged => resync = true,
                            Signal::SessionChanged(id) if !changed.contains(&id) => {
                                changed.push(id)
                            }
                            Signal::SessionChanged(_) => {}
                        }
                    }
                    if resync {
                        self.resync();
                    } else {
                        for id in changed {
                            self.refresh(id);
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if Instant::now() >= next_poll {
                self.poll_active();
                next_poll = Instant::now() + POLL_INTERVAL;
            }
            if !self.publish(tx) {
                log::info!("media source: receiver closed, stopping");
                return;
            }
        }
    }

    /// Re-reads the session list, subscribing to new sessions and dropping vanished ones.
    fn resync(&mut self) {
        let list = match self.manager.GetSessions() {
            Ok(list) => list,
            Err(e) => {
                log::warn!("media source: GetSessions failed: {e}");
                return;
            }
        };
        let count = list.Size().unwrap_or(0);
        let mut old = std::mem::take(&mut self.sessions);
        let now = now_unix_ms();

        for i in 0..count {
            let session = match list.GetAt(i) {
                Ok(s) => s,
                Err(e) => {
                    log::debug!("media source: GetAt({i}) failed: {e}");
                    continue;
                }
            };
            let identity = identity_of(&session);
            if let Some(pos) = old.iter().position(|t| t.identity == identity) {
                let mut tracked = old.swap_remove(pos);
                update_snapshot(
                    &mut tracked.snapshot,
                    read_now_playing(&tracked.session),
                    now,
                );
                self.sessions.push(tracked);
            } else {
                let tracked = self.track(session, identity, now);
                log::info!(
                    "media source: session added: {}",
                    tracked.snapshot.now_playing.source_app_id
                );
                self.sessions.push(tracked);
            }
        }

        for gone in &old {
            log::info!(
                "media source: session removed: {}",
                gone.snapshot.now_playing.source_app_id
            );
        }
        // `old` drops here, unsubscribing the vanished sessions.
    }

    fn track(&mut self, session: Session, identity: usize, now: i64) -> Tracked {
        let id = self.next_id;
        self.next_id += 1;

        let media_token = session
            .MediaPropertiesChanged(&self.handler(id))
            .map_err(|e| log::debug!("media source: MediaPropertiesChanged subscribe failed: {e}"))
            .ok();
        let timeline_token = session
            .TimelinePropertiesChanged(&self.handler(id))
            .map_err(|e| {
                log::debug!("media source: TimelinePropertiesChanged subscribe failed: {e}")
            })
            .ok();
        let playback_token = session
            .PlaybackInfoChanged(&self.handler(id))
            .map_err(|e| log::debug!("media source: PlaybackInfoChanged subscribe failed: {e}"))
            .ok();

        let now_playing = read_now_playing(&session);
        let playing_since_ms =
            (now_playing.playback_status == PlaybackStatus::Playing).then_some(now);
        Tracked {
            id,
            identity,
            session,
            media_token,
            timeline_token,
            playback_token,
            snapshot: SessionSnapshot {
                now_playing,
                playing_since_ms,
                last_active_ms: now,
            },
        }
    }

    /// Event handler that tells the worker which session changed.
    fn handler<A: RuntimeType + 'static>(&self, id: u64) -> TypedEventHandler<Session, A> {
        let sig = self.signals.clone();
        TypedEventHandler::new(move |_, _| {
            let _ = sig.send(Signal::SessionChanged(id));
            Ok(())
        })
    }

    fn refresh(&mut self, id: u64) {
        if let Some(t) = self.sessions.iter_mut().find(|t| t.id == id) {
            let np = read_now_playing(&t.session);
            update_snapshot(&mut t.snapshot, np, now_unix_ms());
        }
    }

    /// Safety-net poll: re-read timeline and playback info of the active session.
    fn poll_active(&mut self) {
        let snapshots: Vec<SessionSnapshot> =
            self.sessions.iter().map(|t| t.snapshot.clone()).collect();
        let Some(index) = select_active_filtered(&snapshots, &current_filter()) else {
            return;
        };
        if let Some(t) = self.sessions.get_mut(index) {
            let mut np = t.snapshot.now_playing.clone();
            read_timeline_and_playback(&t.session, &mut np);
            update_snapshot(&mut t.snapshot, np, now_unix_ms());
        }
    }

    /// Sends the active session if it differs from the last value sent.
    /// Returns false when the receiving side is gone.
    fn publish(&mut self, tx: &UnboundedSender<Option<NowPlaying>>) -> bool {
        let snapshots: Vec<SessionSnapshot> =
            self.sessions.iter().map(|t| t.snapshot.clone()).collect();
        let current = select_active_filtered(&snapshots, &current_filter())
            .and_then(|i| snapshots.get(i))
            .map(|s| s.now_playing.clone());
        if current == self.last_sent {
            return true;
        }
        if tx.send(current.clone()).is_err() {
            return false;
        }
        self.last_sent = current;
        true
    }
}

/// Records a freshly read state, tracking when the session started playing and when it
/// last changed.
fn update_snapshot(snapshot: &mut SessionSnapshot, now_playing: NowPlaying, now: i64) {
    let is_playing = now_playing.playback_status == PlaybackStatus::Playing;
    let was_playing = snapshot.now_playing.playback_status == PlaybackStatus::Playing;
    if now_playing != snapshot.now_playing {
        snapshot.last_active_ms = now;
    }
    snapshot.playing_since_ms = match (is_playing, was_playing) {
        (true, false) => Some(now),
        (true, true) => snapshot.playing_since_ms.or(Some(now)),
        (false, _) => None,
    };
    snapshot.now_playing = now_playing;
}

fn identity_of(session: &Session) -> usize {
    session
        .cast::<IUnknown>()
        .map(|unknown| unknown.as_raw() as usize)
        .unwrap_or_else(|_| session.as_raw() as usize)
}

fn hstring(value: WinResult<HSTRING>) -> String {
    value.map(|h| h.to_string()).unwrap_or_default()
}

fn read_now_playing(session: &Session) -> NowPlaying {
    let source_app_id = session
        .SourceAppUserModelId()
        .map(|h| h.to_string())
        .unwrap_or_else(|e| {
            log::debug!("media source: SourceAppUserModelId failed: {e}");
            String::new()
        });

    let mut np = NowPlaying {
        source_app_id,
        title: String::new(),
        artist: String::new(),
        album_title: String::new(),
        album_artist: String::new(),
        duration_ms: None,
        position_ms: None,
        position_updated_at_ms: None,
        playback_status: PlaybackStatus::Unknown,
        playback_rate: None,
    };

    match session
        .TryGetMediaPropertiesAsync()
        .and_then(|op| op.join())
    {
        Ok(props) => {
            np.title = hstring(props.Title());
            np.artist = hstring(props.Artist());
            np.album_title = hstring(props.AlbumTitle());
            np.album_artist = hstring(props.AlbumArtist());
        }
        Err(e) => log::debug!("media source: TryGetMediaPropertiesAsync failed: {e}"),
    }

    read_timeline_and_playback(session, &mut np);
    np
}

fn read_timeline_and_playback(session: &Session, np: &mut NowPlaying) {
    match session.GetTimelineProperties() {
        Ok(timeline) => {
            let start = timeline.StartTime().map(|t| t.Duration).unwrap_or(0);
            let end = timeline.EndTime().map(|t| t.Duration).unwrap_or(0);
            np.duration_ms = duration_ms(start, end);
            np.position_ms = timeline
                .Position()
                .ok()
                .map(|p| ticks_to_ms(p.Duration - start).max(0));
            np.position_updated_at_ms = timeline
                .LastUpdatedTime()
                .ok()
                .and_then(|d| filetime_to_unix_ms(d.UniversalTime));
        }
        Err(e) => log::debug!("media source: GetTimelineProperties failed: {e}"),
    }

    match session.GetPlaybackInfo() {
        Ok(info) => {
            np.playback_status = info
                .PlaybackStatus()
                .map(map_status)
                .unwrap_or(PlaybackStatus::Unknown);
            np.playback_rate = info.PlaybackRate().and_then(|r| r.Value()).ok();
        }
        Err(e) => log::debug!("media source: GetPlaybackInfo failed: {e}"),
    }
}

fn map_status(status: WinStatus) -> PlaybackStatus {
    if status == WinStatus::Playing {
        PlaybackStatus::Playing
    } else if status == WinStatus::Paused {
        PlaybackStatus::Paused
    } else if status == WinStatus::Stopped || status == WinStatus::Closed {
        PlaybackStatus::Stopped
    } else {
        PlaybackStatus::Unknown
    }
}

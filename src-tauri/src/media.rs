use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::imageops::FilterType;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub has_session: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub updated_at_ms: u64,
    pub cover_data_url: Option<String>,
    pub primary_color: String,
    pub secondary_color: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackTick {
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub updated_at_ms: u64,
}

impl Default for MediaInfo {
    fn default() -> Self {
        Self {
            has_session: false,
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            is_playing: false,
            position_ms: 0,
            duration_ms: 0,
            updated_at_ms: 0,
            cover_data_url: None,
            primary_color: "#f5e1b8".to_string(),
            secondary_color: "#d98254".to_string(),
        }
    }
}

pub fn clean_search_term(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0usize;
    for ch in s.chars() {
        match ch {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    let no_remaster = out.split(" - Remaster").next().unwrap_or(&out);
    let no_feat = no_remaster.split(" feat.").next().unwrap_or(no_remaster);
    no_feat.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn rgb_to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{:02x}{:02x}{:02x}", r, g, b)
}

fn boost_vibrance(r: u8, g: u8, b: u8) -> (u8, u8, u8) {
    let mut rf = r as f32;
    let mut gf = g as f32;
    let mut bf = b as f32;

    let max_c = rf.max(gf).max(bf);
    let min_c = rf.min(gf).min(bf);

    if max_c < 105.0 && max_c > 5.0 {
        let scale = (155.0 / max_c).min(2.8);
        rf = (rf * scale).min(255.0);
        gf = (gf * scale).min(255.0);
        bf = (bf * scale).min(255.0);
    }

    let avg = (rf + gf + bf) / 3.0;
    if (max_c - min_c) > 12.0 {
        let sat_boost = 1.25;
        rf = (avg + (rf - avg) * sat_boost).clamp(0.0, 255.0);
        gf = (avg + (gf - avg) * sat_boost).clamp(0.0, 255.0);
        bf = (avg + (bf - avg) * sat_boost).clamp(0.0, 255.0);
    }

    (rf as u8, gf as u8, bf as u8)
}

fn color_distance(a: (u8, u8, u8), b: (u8, u8, u8)) -> f32 {
    let dr = a.0 as f32 - b.0 as f32;
    let dg = a.1 as f32 - b.1 as f32;
    let db = a.2 as f32 - b.2 as f32;
    (dr * dr + dg * dg + db * db).sqrt()
}

pub fn extract_album_colors(bytes: &[u8]) -> Option<(String, String)> {
    let img = image::load_from_memory(bytes).ok()?;
    let small = img.resize_exact(48, 48, FilterType::Triangle).to_rgba8();

    let mut buckets: HashMap<(u8, u8, u8), (f64, f64, f64, f64)> = HashMap::new();

    for pixel in small.pixels() {
        let [r, g, b, a] = pixel.0;
        if a < 128 {
            continue;
        }
        let max_c = r.max(g).max(b) as f64;
        let min_c = r.min(g).min(b) as f64;
        let sat = if max_c > 0.0 {
            (max_c - min_c) / max_c
        } else {
            0.0
        };
        let luma = (0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64) / 255.0;

        let luma_weight = if luma < 0.06 {
            0.05
        } else if luma > 0.94 {
            0.25
        } else {
            1.0
        };
        let sat_weight = if sat < 0.14 {
            0.04
        } else {
            0.15 + sat.powi(2) * 10.0
        };
        let weight = sat_weight * luma_weight;

        let key = (r >> 4, g >> 4, b >> 4);
        let entry = buckets.entry(key).or_insert((0.0, 0.0, 0.0, 0.0));
        entry.0 += (r as f64) * weight;
        entry.1 += (g as f64) * weight;
        entry.2 += (b as f64) * weight;
        entry.3 += weight;
    }

    if buckets.is_empty() {
        return None;
    }

    let mut ranked: Vec<((u8, u8, u8), f64)> = buckets
        .into_values()
        .filter(|(_, _, _, w)| *w > 0.0)
        .map(|(sr, sg, sb, w)| {
            (
                (
                    (sr / w).round().clamp(0.0, 255.0) as u8,
                    (sg / w).round().clamp(0.0, 255.0) as u8,
                    (sb / w).round().clamp(0.0, 255.0) as u8,
                ),
                w,
            )
        })
        .collect();

    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let primary_raw = ranked.first()?.0;
    let secondary_raw = ranked
        .iter()
        .skip(1)
        .find(|(c, _)| color_distance(primary_raw, *c) >= 52.0)
        .map(|(c, _)| *c)
        .unwrap_or_else(|| {
            (
                primary_raw.0.saturating_sub(28).max(40),
                primary_raw.1.saturating_sub(18).max(40),
                primary_raw.2.saturating_add(24),
            )
        });

    let p = boost_vibrance(primary_raw.0, primary_raw.1, primary_raw.2);
    let s = boost_vibrance(secondary_raw.0, secondary_raw.1, secondary_raw.2);

    Some((rgb_to_hex(p.0, p.1, p.2), rgb_to_hex(s.0, s.1, s.2)))
}

fn url_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn fetch_itunes_artwork(title: &str, artist: &str) -> Option<Vec<u8>> {
    let clean_title = clean_search_term(title);
    let clean_artist = clean_search_term(artist);
    let query = format!("{} {}", clean_artist, clean_title).trim().to_string();
    if query.is_empty() {
        return None;
    }
    let url = format!(
        "https://itunes.apple.com/search?term={}&entity=song&limit=1",
        url_encode_query(&query)
    );
    let resp = ureq::get(&url).timeout(Duration::from_secs(4)).call().ok()?;
    let text = resp.into_string().ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    let art_url = json
        .get("results")?
        .get(0)?
        .get("artworkUrl100")?
        .as_str()?
        .replace("100x100bb", "600x600bb");

    let img_resp = ureq::get(&art_url)
        .timeout(Duration::from_secs(4))
        .call()
        .ok()?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut img_resp.into_reader(), &mut bytes).ok()?;
    if bytes.is_empty() {
        None
    } else {
        Some(bytes)
    }
}

struct ArtworkCache {
    map: HashMap<String, (String, (String, String))>,
    order: VecDeque<String>,
    last_fetch: Instant,
    pending: Option<String>,
}

impl ArtworkCache {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            last_fetch: Instant::now() - Duration::from_secs(10),
            pending: None,
        }
    }

    fn get(&self, key: &str) -> Option<&(String, (String, String))> {
        self.map.get(key)
    }

    fn insert(&mut self, key: String, val: (String, (String, String))) {
        if !self.map.contains_key(&key) {
            if self.order.len() >= 64 {
                if let Some(old) = self.order.pop_front() {
                    self.map.remove(&old);
                }
            }
            self.order.push_back(key.clone());
        }
        self.map.insert(key, val);
    }
}

fn emit_media_to_targets(app: &AppHandle, info: &MediaInfo) {
    for label in ["settings", "player"] {
        if let Some(w) = app.get_webview_window(label) {
            if w.is_visible().unwrap_or(false) || label == "settings" {
                let _ = app.emit_to(label, "media-updated", info);
            }
        }
    }
    let mut overlay_info = info.clone();
    overlay_info.cover_data_url = None;
    for (label, _) in app.webview_windows() {
        if label.starts_with("overlay-") {
            let _ = app.emit_to(&label, "media-updated", &overlay_info);
        }
    }
}

fn emit_tick_to_ui(app: &AppHandle, tick: &PlaybackTick) {
    for label in ["settings", "player"] {
        if let Some(w) = app.get_webview_window(label) {
            if w.is_visible().unwrap_or(false) {
                let _ = app.emit_to(label, "playback-tick", tick);
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod win_gsmtc {
    use super::*;
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::{DataReader, InputStreamOptions};

    fn read_thumbnail_bytes(
        thumb_ref: &windows::Storage::Streams::IRandomAccessStreamReference,
    ) -> Option<Vec<u8>> {
        let stream = thumb_ref.OpenReadAsync().ok()?.join().ok()?;
        let _ = stream.Seek(0);
        let size_u64 = stream.Size().ok()?;
        if size_u64 == 0 || size_u64 > 10 * 1024 * 1024 {
            return None;
        }
        let size = size_u64 as u32;
        let input_stream = stream.GetInputStreamAt(0).ok()?;
        let reader = DataReader::CreateDataReader(&input_stream).ok()?;
        let _ = reader.SetInputStreamOptions(InputStreamOptions::ReadAhead);
        let loaded = reader.LoadAsync(size).ok()?.join().ok()?;
        if loaded == 0 {
            return None;
        }
        let mut buf = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut buf).ok()?;
        Some(buf)
    }

    pub fn select_best_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Option<GlobalSystemMediaTransportControlsSession> {
        if let Ok(sessions) = manager.GetSessions() {
            let count = sessions.Size().unwrap_or(0);
            let mut first_valid = None;
            for i in 0..count {
                if let Ok(sess) = sessions.GetAt(i) {
                    let is_playing = sess
                        .GetPlaybackInfo()
                        .and_then(|info| info.PlaybackStatus())
                        .map(|s| s == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                        .unwrap_or(false);
                    if is_playing {
                        return Some(sess);
                    }
                    if first_valid.is_none() {
                        first_valid = Some(sess);
                    }
                }
            }
            if first_valid.is_some() {
                return first_valid;
            }
        }
        manager.GetCurrentSession().ok()
    }

    pub struct WakeSignal {
        pub dirty: AtomicBool,
        pub lock: Mutex<()>,
        pub cv: Condvar,
    }

    impl WakeSignal {
        pub fn new() -> Arc<Self> {
            Arc::new(Self {
                dirty: AtomicBool::new(true),
                lock: Mutex::new(()),
                cv: Condvar::new(),
            })
        }
        pub fn notify(&self) {
            self.dirty.store(true, Ordering::Release);
            self.cv.notify_all();
        }
    }

    pub struct SessionSubscription {
        pub session_ptr: usize,
        pub session: GlobalSystemMediaTransportControlsSession,
        pub media_token: Option<i64>,
        pub playback_token: Option<i64>,
        pub timeline_token: Option<i64>,
    }

    impl Drop for SessionSubscription {
        fn drop(&mut self) {
            if let Some(tok) = self.media_token.take() {
                let _ = self.session.RemoveMediaPropertiesChanged(tok);
            }
            if let Some(tok) = self.playback_token.take() {
                let _ = self.session.RemovePlaybackInfoChanged(tok);
            }
            if let Some(tok) = self.timeline_token.take() {
                let _ = self.session.RemoveTimelinePropertiesChanged(tok);
            }
        }
    }

    pub fn attach_manager_events(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
        wake: Arc<WakeSignal>,
    ) {
        let w1 = wake.clone();
        let _ = manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
            w1.notify();
            Ok(())
        }));
        let w2 = wake;
        let _ = manager.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
            w2.notify();
            Ok(())
        }));
    }

    pub fn subscribe_session(
        session_ptr: usize,
        session: GlobalSystemMediaTransportControlsSession,
        wake: Arc<WakeSignal>,
    ) -> SessionSubscription {
        let w1 = wake.clone();
        let media_token = session
            .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                w1.notify();
                Ok(())
            }))
            .ok();

        let w2 = wake.clone();
        let playback_token = session
            .PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                w2.notify();
                Ok(())
            }))
            .ok();

        let w3 = wake;
        let timeline_token = session
            .TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                w3.notify();
                Ok(())
            }))
            .ok();

        SessionSubscription {
            session_ptr,
            session,
            media_token,
            playback_token,
            timeline_token,
        }
    }

    pub fn poll_once(
        app: &AppHandle,
        session: &GlobalSystemMediaTransportControlsSession,
        last_track_key: &mut String,
        last_cover_url: &mut Option<String>,
        last_colors: &mut (String, String),
        art_cache: &Arc<Mutex<ArtworkCache>>,
    ) -> MediaInfo {
        let playback_status = session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .unwrap_or(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed);

        let is_playing =
            playback_status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;

        let Ok(props_op) = session.TryGetMediaPropertiesAsync() else {
            return MediaInfo::default();
        };
        let Ok(props) = props_op.join() else {
            return MediaInfo::default();
        };

        let title = props.Title().map(|s| s.to_string_lossy()).unwrap_or_default();
        let artist = props
            .Artist()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();
        let album = props
            .AlbumTitle()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();

        if title.is_empty() && artist.is_empty() {
            return MediaInfo::default();
        }

        let track_key = format!("{}|{}|{}", title, artist, album);
        let track_changed = &track_key != last_track_key;
        if track_changed {
            *last_track_key = track_key.clone();
            *last_cover_url = None;
        }

        if track_changed || last_cover_url.is_none() {
            let smtc_bytes = props
                .Thumbnail()
                .ok()
                .and_then(|thumb_ref| read_thumbnail_bytes(&thumb_ref));

            if let Some(bytes) = smtc_bytes {
                if let Some((p, s)) = extract_album_colors(&bytes) {
                    *last_colors = (p, s);
                }
                let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                    "image/png"
                } else {
                    "image/jpeg"
                };
                *last_cover_url = Some(format!("data:{};base64,{}", mime, BASE64.encode(&bytes)));
            } else if track_changed {
                let cached = art_cache
                    .lock()
                    .ok()
                    .and_then(|c| c.get(&track_key).cloned());
                if let Some((url, cols)) = cached {
                    *last_cover_url = Some(url);
                    *last_colors = cols;
                } else {
                    let should_spawn = art_cache
                        .lock()
                        .map(|mut c| {
                            let ok = c.pending.as_deref() != Some(&track_key)
                                && c.last_fetch.elapsed() >= Duration::from_millis(500);
                            if ok {
                                c.pending = Some(track_key.clone());
                                c.last_fetch = Instant::now();
                            }
                            ok
                        })
                        .unwrap_or(false);

                    if should_spawn {
                        let app_clone = app.clone();
                        let t_title = title.clone();
                        let t_artist = artist.clone();
                        let t_key = track_key;
                        let cache_clone = art_cache.clone();
                        std::thread::spawn(move || {
                            if let Some(bytes) = fetch_itunes_artwork(&t_title, &t_artist) {
                                let colors = extract_album_colors(&bytes)
                                    .unwrap_or_else(|| ("#f5e1b8".to_string(), "#d98254".to_string()));
                                let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                                    "image/png"
                                } else {
                                    "image/jpeg"
                                };
                                let data_url =
                                    format!("data:{};base64,{}", mime, BASE64.encode(&bytes));

                                if let Ok(mut c) = cache_clone.lock() {
                                    c.insert(t_key.clone(), (data_url.clone(), colors.clone()));
                                }

                                let state = app_clone.state::<crate::AppState>();
                                let updated_opt = if let Ok(mut guard) = state.media.lock() {
                                    let cur_key = format!(
                                        "{}|{}|{}",
                                        guard.title, guard.artist, guard.album
                                    );
                                    if cur_key == t_key {
                                        guard.cover_data_url = Some(data_url);
                                        guard.primary_color = colors.0;
                                        guard.secondary_color = colors.1;
                                        Some(guard.clone())
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                };
                                if let Some(updated) = updated_opt {
                                    emit_media_to_targets(&app_clone, &updated);
                                }
                            }
                            if let Ok(mut c) = cache_clone.lock() {
                                if c.pending.as_deref() == Some(&t_key) {
                                    c.pending = None;
                                }
                            }
                        });
                    }
                }
            }
        }

        let (position_ms, duration_ms) = session
            .GetTimelineProperties()
            .map(|tl| {
                let pos = tl
                    .Position()
                    .map(|d| (d.Duration.max(0) / 10_000) as u64)
                    .unwrap_or(0);
                let end = tl
                    .EndTime()
                    .map(|d| (d.Duration.max(0) / 10_000) as u64)
                    .unwrap_or(0);
                (pos, end)
            })
            .unwrap_or((0, 0));

        let updated_at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        MediaInfo {
            has_session: true,
            title,
            artist,
            album,
            is_playing,
            position_ms,
            duration_ms,
            updated_at_ms,
            cover_data_url: last_cover_url.clone(),
            primary_color: last_colors.0.clone(),
            secondary_color: last_colors.1.clone(),
        }
    }

    pub fn send_transport_command(action: &str) -> Result<(), String> {
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| e.to_string())?
            .join()
            .map_err(|e| e.to_string())?;
        let session = select_best_session(&manager)
            .ok_or_else(|| "No active media session".to_string())?;
        match action {
            "play_pause" => {
                session
                    .TryTogglePlayPauseAsync()
                    .map_err(|e| e.to_string())?
                    .join()
                    .map_err(|e| e.to_string())?;
            }
            "next" => {
                session
                    .TrySkipNextAsync()
                    .map_err(|e| e.to_string())?
                    .join()
                    .map_err(|e| e.to_string())?;
            }
            "previous" => {
                session
                    .TrySkipPreviousAsync()
                    .map_err(|e| e.to_string())?
                    .join()
                    .map_err(|e| e.to_string())?;
            }
            _ => return Err("Unknown transport action".to_string()),
        }
        Ok(())
    }

    pub fn seek_to_ms(position_ms: u64) -> Result<(), String> {
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| e.to_string())?
            .join()
            .map_err(|e| e.to_string())?;
        let session = select_best_session(&manager)
            .ok_or_else(|| "No active media session".to_string())?;
        let ticks = (position_ms as i64) * 10_000;
        session
            .TryChangePlaybackPositionAsync(ticks)
            .map_err(|e| e.to_string())?
            .join()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

pub fn start_media_watcher(app: AppHandle) {
    #[cfg(target_os = "windows")]
    std::thread::spawn(move || {
        use windows::core::Interface;
        use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;

        let wake = win_gsmtc::WakeSignal::new();
        let mut manager: Option<GlobalSystemMediaTransportControlsSessionManager> = None;
        let mut subscription: Option<win_gsmtc::SessionSubscription> = None;
        let mut last_track_key = String::new();
        let mut last_cover_url: Option<String> = None;
        let mut last_colors = ("#f5e1b8".to_string(), "#d98254".to_string());
        let mut last_media_sig = String::new();
        let mut last_playing = false;
        let mut last_raw_pos_ms: u64 = 0;
        let mut est_pos_ms: u64 = 0;
        let mut last_pos_wall = Instant::now();
        let art_cache = Arc::new(Mutex::new(ArtworkCache::new()));

        loop {
            if manager.is_none() {
                if let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
                    if let Ok(mgr) = op.join() {
                        win_gsmtc::attach_manager_events(&mgr, wake.clone());
                        manager = Some(mgr);
                    }
                }
            }

            if let Some(ref mgr) = manager {
                if let Some(session) = win_gsmtc::select_best_session(mgr) {
                    let session_ptr = session.as_raw() as usize;
                    let need_resub = subscription
                        .as_ref()
                        .map(|s| s.session_ptr != session_ptr)
                        .unwrap_or(true);
                    if need_resub {
                        drop(subscription.take()); // Revokes old EventRegistrationTokens
                        subscription = Some(win_gsmtc::subscribe_session(
                            session_ptr,
                            session.clone(),
                            wake.clone(),
                        ));
                    }

                    let prev_track = last_track_key.clone();
                    let mut info = win_gsmtc::poll_once(
                        &app,
                        &session,
                        &mut last_track_key,
                        &mut last_cover_url,
                        &mut last_colors,
                        &art_cache,
                    );

                    let now_inst = Instant::now();
                    if crate::system::take_power_resumed() {
                        last_pos_wall = now_inst;
                    }
                    if last_track_key != prev_track {
                        last_raw_pos_ms = info.position_ms;
                        est_pos_ms = info.position_ms;
                    } else if info.position_ms != last_raw_pos_ms {
                        last_raw_pos_ms = info.position_ms;
                        est_pos_ms = info.position_ms;
                    } else if info.is_playing {
                        let delta_ms = (now_inst.duration_since(last_pos_wall).as_millis() as u64).min(2500);
                        est_pos_ms = est_pos_ms.saturating_add(delta_ms);
                        if info.duration_ms > 0 {
                            est_pos_ms = est_pos_ms.min(info.duration_ms);
                        }
                    }
                    last_pos_wall = now_inst;
                    info.position_ms = est_pos_ms;

                    {
                        let state = app.state::<crate::AppState>();
                        if let Ok(guard) = state.media.lock() {
                            let cur_key =
                                format!("{}|{}|{}", guard.title, guard.artist, guard.album);
                            if cur_key == last_track_key && info.cover_data_url.is_none() {
                                info.cover_data_url = guard.cover_data_url.clone();
                                info.primary_color = guard.primary_color.clone();
                                info.secondary_color = guard.secondary_color.clone();
                            }
                        }
                    }

                    let media_sig = format!(
                        "{}|{}|{}|{}|{}|{}",
                        info.has_session,
                        info.title,
                        info.artist,
                        info.album,
                        info.primary_color,
                        info.secondary_color
                    );

                    {
                        let state = app.state::<crate::AppState>();
                        if let Ok(mut guard) = state.media.lock() {
                            *guard = info.clone();
                        }
                    }

                    if info.is_playing != last_playing {
                        last_playing = info.is_playing;
                        let keep_awake = {
                            let state = app.state::<crate::AppState>();
                            state
                                .settings
                                .lock()
                                .map(|s| s.keep_screen_awake)
                                .unwrap_or(false)
                        };
                        crate::system::set_keep_screen_awake(keep_awake && info.is_playing);
                    }

                    if media_sig != last_media_sig {
                        last_media_sig = media_sig;
                        let np = if info.has_session {
                            format!("♪ {} — {}", info.title, info.artist)
                        } else {
                            "Bezel — Ready".to_string()
                        };
                        let settings_snap = {
                            let state = app.state::<crate::AppState>();
                            state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
                        };
                        crate::tray::sync_tray_state(&settings_snap, Some(&np));
                        emit_media_to_targets(&app, &info);
                    } else {
                        emit_tick_to_ui(
                            &app,
                            &PlaybackTick {
                                is_playing: info.is_playing,
                                position_ms: info.position_ms,
                                duration_ms: info.duration_ms,
                                updated_at_ms: info.updated_at_ms,
                            },
                        );
                    }
                } else if !last_media_sig.is_empty() {
                    subscription = None;
                    last_track_key.clear();
                    last_cover_url = None;
                    last_media_sig.clear();
                    if last_playing {
                        last_playing = false;
                        crate::system::set_keep_screen_awake(false);
                    }
                    let empty = MediaInfo::default();
                    {
                        let state = app.state::<crate::AppState>();
                        if let Ok(mut guard) = state.media.lock() {
                            *guard = empty.clone();
                        }
                    }
                    emit_media_to_targets(&app, &empty);
                }
            }

            let wait_ms = if last_playing { 1000 } else { 2000 };
            if let Ok(guard) = wake.lock.lock() {
                let _ = wake.cv.wait_timeout(guard, Duration::from_millis(wait_ms));
            }
            wake.dirty.store(false, Ordering::Release);
        }
    });
}

pub fn transport_command(action: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_gsmtc::send_transport_command(action)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = action;
        Err("Media controls are only supported on Windows".to_string())
    }
}

pub fn seek_media(position_ms: u64) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_gsmtc::seek_to_ms(position_ms)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = position_ms;
        Err("Seek is only supported on Windows".to_string())
    }
}

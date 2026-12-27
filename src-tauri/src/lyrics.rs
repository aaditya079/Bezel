use crate::media::clean_search_term;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWord {
    pub time_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: u64,
    pub text: String,
    #[serde(default)]
    pub words: Vec<LyricWord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    pub synced: Vec<LyricLine>,
    pub plain: Option<String>,
}

struct CacheInner {
    map: HashMap<String, LyricsResult>,
    order: VecDeque<String>,
    disk_path: Option<PathBuf>,
}

#[derive(Clone)]
pub struct LyricsCache {
    inner: Arc<Mutex<CacheInner>>,
}

impl Default for LyricsCache {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(CacheInner {
                map: HashMap::new(),
                order: VecDeque::new(),
                disk_path: None,
            })),
        }
    }
}

impl LyricsCache {
    pub fn load_from_app(&self, app: &AppHandle) {
        let Some(path) = app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join("lyrics_cache_v2.json"))
        else {
            return;
        };
        if let Ok(mut guard) = self.inner.lock() {
            guard.disk_path = Some(path.clone());
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(map) = serde_json::from_str::<HashMap<String, LyricsResult>>(&raw) {
                    for k in map.keys() {
                        guard.order.push_back(k.clone());
                    }
                    guard.map = map;
                }
            }
        }
    }
}

fn url_encode(s: &str) -> String {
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

fn parse_timestamp_tag(tag: &str) -> Option<u64> {
    let mut parts = tag.split(':');
    let mins = parts.next()?.trim().parse::<u64>().ok()?;
    let secs = parts.next()?.trim().parse::<f64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(mins * 60_000 + (secs * 1000.0).round() as u64)
}

fn parse_enhanced_words(raw: &str, offset_ms: i64) -> (String, Vec<LyricWord>) {
    if !raw.contains('<') {
        return (raw.trim().to_string(), Vec::new());
    }
    let mut words = Vec::new();
    let mut plain_parts = Vec::new();
    let mut rest = raw;

    while let Some(open) = rest.find('<') {
        let before = rest[..open].trim();
        if !before.is_empty() {
            plain_parts.push(before.to_string());
        }
        let after_open = &rest[open + 1..];
        let Some(close) = after_open.find('>') else {
            break;
        };
        let tag = &after_open[..close];
        rest = &after_open[close + 1..];

        if let Some(ts) = parse_timestamp_tag(tag) {
            let next_tag = rest.find('<').unwrap_or(rest.len());
            let word_text = rest[..next_tag].trim();
            rest = &rest[next_tag..];
            if !word_text.is_empty() {
                for w in word_text.split_whitespace() {
                    plain_parts.push(w.to_string());
                    words.push(LyricWord {
                        time_ms: (ts as i64 - offset_ms).max(0) as u64,
                        text: w.to_string(),
                    });
                }
            }
        }
    }
    let tail = rest.trim();
    if !tail.is_empty() {
        plain_parts.push(tail.to_string());
    }

    (plain_parts.join(" "), words)
}

pub fn parse_lrc(raw: &str) -> Vec<LyricLine> {
    let mut offset_ms: i64 = 0;
    let mut raw_entries: Vec<(i64, String, Vec<LyricWord>)> = Vec::new();

    for raw_line in raw.lines() {
        let mut rest = raw_line.trim();
        if rest.is_empty() {
            continue;
        }

        if let Some(after_open) = rest.strip_prefix("[offset:") {
            if let Some(close_idx) = after_open.find(']') {
                if let Ok(val) = after_open[..close_idx].trim().parse::<i64>() {
                    offset_ms = val;
                }
            }
            continue;
        }

        let mut timestamps: Vec<u64> = Vec::new();
        while rest.starts_with('[') {
            let Some(close_idx) = rest.find(']') else {
                break;
            };
            let tag = &rest[1..close_idx];
            if let Some(ts) = parse_timestamp_tag(tag) {
                timestamps.push(ts);
                rest = rest[close_idx + 1..].trim_start();
            } else {
                timestamps.clear();
                break;
            }
        }

        if timestamps.is_empty() {
            continue;
        }

        let (text, words) = parse_enhanced_words(rest, offset_ms);
        for ts in timestamps {
            raw_entries.push((ts as i64 - offset_ms, text.clone(), words.clone()));
        }
    }

    let mut lines: Vec<LyricLine> = raw_entries
        .into_iter()
        .map(|(t, text, words)| LyricLine {
            time_ms: t.max(0) as u64,
            text,
            words,
        })
        .collect();
    lines.sort_by_key(|l| l.time_ms);
    lines
}

fn fetch_lrclib(
    title: &str,
    artist: &str,
    album: &str,
    duration_ms: u64,
) -> (LyricsResult, bool) {
    let clean_title = clean_search_term(title);
    let clean_artist = clean_search_term(artist);
    let clean_album = clean_search_term(album);

    if clean_title.is_empty() {
        return (LyricsResult::default(), false);
    }

    let mut direct_url = format!(
        "https://lrclib.net/api/get?track_name={}&artist_name={}&album_name={}",
        url_encode(&clean_title),
        url_encode(&clean_artist),
        url_encode(&clean_album)
    );
    if duration_ms > 0 {
        direct_url.push_str(&format!("&duration={}", (duration_ms + 500) / 1000));
    }

    let mut any_network_ok = false;
    let mut fallback_plain: Option<String> = None;

    if let Ok(resp) = ureq::get(&direct_url).timeout(Duration::from_secs(5)).call() {
        any_network_ok = true;
        if let Ok(body) = resp.into_string() {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&body) {
                if let Some(synced) = json.get("syncedLyrics").and_then(|v| v.as_str()) {
                    let parsed = parse_lrc(synced);
                    if !parsed.is_empty() {
                        return (
                            LyricsResult {
                                synced: parsed,
                                plain: json
                                    .get("plainLyrics")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string()),
                            },
                            true,
                        );
                    }
                }
                if fallback_plain.is_none() {
                    fallback_plain = json
                        .get("plainLyrics")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                }
            }
        }
    }

    let query = format!("{} {}", clean_artist, clean_title);
    let search_url = format!(
        "https://lrclib.net/api/search?q={}",
        url_encode(query.trim())
    );

    if let Ok(resp) = ureq::get(&search_url).timeout(Duration::from_secs(5)).call() {
        any_network_ok = true;
        if let Ok(body) = resp.into_string() {
            if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&body) {
                for item in arr {
                    if let Some(synced) = item.get("syncedLyrics").and_then(|v| v.as_str()) {
                        let parsed = parse_lrc(synced);
                        if !parsed.is_empty() {
                            return (
                                LyricsResult {
                                    synced: parsed,
                                    plain: item
                                        .get("plainLyrics")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string()),
                                },
                                true,
                            );
                        }
                    }
                    if fallback_plain.is_none() {
                        fallback_plain = item
                            .get("plainLyrics")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                    }
                }
            }
        }
    }

    (
        LyricsResult {
            synced: Vec::new(),
            plain: fallback_plain,
        },
        any_network_ok,
    )
}

pub fn get_or_fetch_lyrics(
    cache: &LyricsCache,
    title: &str,
    artist: &str,
    album: &str,
    duration_ms: u64,
    force_refresh: bool,
) -> LyricsResult {
    let key = format!(
        "{}|{}|{}|{}",
        title.trim(),
        artist.trim(),
        album.trim(),
        duration_ms / 1000
    );
    if !force_refresh {
        if let Ok(guard) = cache.inner.lock() {
            if let Some(cached) = guard.map.get(&key) {
                return cached.clone();
            }
        }
    }

    let (fetched, should_cache) = fetch_lrclib(title, artist, album, duration_ms);
    if should_cache {
        if let Ok(mut guard) = cache.inner.lock() {
            if !guard.map.contains_key(&key) {
                if guard.order.len() >= 64 {
                    if let Some(old) = guard.order.pop_front() {
                        guard.map.remove(&old);
                    }
                }
                guard.order.push_back(key.clone());
            }
            guard.map.insert(key, fetched.clone());
            if let Some(ref path) = guard.disk_path {
                if let Some(parent) = path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Ok(json) = serde_json::to_string(&guard.map) {
                    let _ = fs::write(path, json);
                }
            }
        }
    }
    fetched
}

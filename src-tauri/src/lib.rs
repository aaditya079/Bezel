mod audio;
mod lyrics;
mod media;
mod monitors;
mod settings;
mod system;
mod tray;

use lyrics::{get_or_fetch_lyrics, parse_lrc, LyricLine, LyricsCache, LyricsResult};
use media::{seek_media, start_media_watcher, transport_command, MediaInfo};
use monitors::{
    get_monitors as list_monitors, reapply_overlay_click_through, refresh_audio_capture_flag,
    set_player_expanded, set_player_fullscreen, sync_overlay_windows, toggle_player_window,
    MonitorInfo,
};
use settings::{load_settings, save_settings, AppSettings};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub struct AppState {
    pub settings: Mutex<AppSettings>,
    pub media: Mutex<MediaInfo>,
    pub lyrics: LyricsCache,
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    new_settings: AppSettings,
) -> Result<AppSettings, String> {
    {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        *guard = new_settings.clone();
    }
    let is_playing = state.media.lock().map(|m| m.is_playing).unwrap_or(false);
    system::set_keep_screen_awake(new_settings.enabled && new_settings.keep_screen_awake && is_playing);
    save_settings(&app, &new_settings)?;
    sync_overlay_windows(&app, &new_settings);
    system::refresh_fullscreen_state();
    tray::sync_tray_state(&new_settings, None);
    let _ = app.emit("settings-updated", &new_settings);
    Ok(new_settings)
}

#[tauri::command]
fn reset_settings(app: AppHandle, state: State<'_, AppState>) -> Result<AppSettings, String> {
    let mut defaults = AppSettings::default();
    defaults.seen_welcome = true;
    {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        *guard = defaults.clone();
    }
    system::set_keep_screen_awake(false);
    save_settings(&app, &defaults)?;
    sync_overlay_windows(&app, &defaults);
    system::refresh_fullscreen_state();
    tray::sync_tray_state(&defaults, None);
    let _ = app.emit("settings-updated", &defaults);
    Ok(defaults)
}

#[tauri::command]
fn get_monitors(app: AppHandle, state: State<'_, AppState>) -> Vec<MonitorInfo> {
    let guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
    list_monitors(&app, &guard)
}

#[tauri::command]
fn toggle_monitor(
    app: AppHandle,
    state: State<'_, AppState>,
    monitor_id: String,
    enabled: bool,
) -> Result<AppSettings, String> {
    let updated = {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        if enabled {
            guard.disabled_monitors.retain(|id| id != &monitor_id);
        } else if !guard.disabled_monitors.contains(&monitor_id) {
            guard.disabled_monitors.push(monitor_id);
        }
        guard.clone()
    };
    save_settings(&app, &updated)?;
    sync_overlay_windows(&app, &updated);
    let _ = app.emit("settings-updated", &updated);
    Ok(updated)
}

#[tauri::command]
fn get_media_info(state: State<'_, AppState>) -> MediaInfo {
    state.media.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
fn media_transport(action: String) -> Result<(), String> {
    transport_command(&action)
}

#[tauri::command]
fn media_seek(position_ms: u64) -> Result<(), String> {
    seek_media(position_ms)
}

#[tauri::command]
fn overlay_ready(window: tauri::WebviewWindow) {
    reapply_overlay_click_through(&window);
}

#[tauri::command]
async fn open_mini_player(app: AppHandle) {
    toggle_player_window(&app);
}

#[tauri::command]
async fn set_player_lyrics_mode(app: AppHandle, expanded: bool) {
    set_player_expanded(&app, expanded);
}

#[tauri::command]
async fn toggle_player_fullscreen(app: AppHandle, fullscreen: bool) {
    set_player_fullscreen(&app, fullscreen);
}

#[tauri::command]
fn notify_player_hidden(app: AppHandle, state: State<'_, AppState>) {
    let settings = state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone();
    refresh_audio_capture_flag(&app, &settings);
}

#[tauri::command]
async fn get_synced_lyrics(
    state: State<'_, AppState>,
    title: String,
    artist: String,
    album: String,
    duration_ms: Option<u64>,
    force_refresh: Option<bool>,
) -> Result<LyricsResult, String> {
    let cache = state.lyrics.clone();
    let dur = duration_ms.unwrap_or(0);
    let force = force_refresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        get_or_fetch_lyrics(&cache, &title, &artist, &album, dur, force)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn parse_lrc_file(raw: String) -> Vec<LyricLine> {
    parse_lrc(&raw)
}

#[tauri::command]
fn trigger_test_beat(app: AppHandle) {
    std::thread::spawn(move || {
        for step in 0..18 {
            let t = step as f32 / 18.0;
            let pulse = (1.0 - t).powf(1.5);
            let payload = audio::AudioBeatPayload {
                energy: pulse,
                bass: pulse,
                mid: pulse * 0.7,
                high: pulse * 0.5,
                pulse,
            };
            for (label, _) in app.webview_windows() {
                if label.starts_with("overlay-") {
                    let _ = app.emit_to(&label, "audio-beat", &payload);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(24));
        }
    });
}

#[tauri::command]
fn get_launch_at_startup() -> bool {
    system::get_startup_enabled()
}

#[tauri::command]
fn set_launch_at_startup(enabled: bool) -> Result<bool, String> {
    system::set_startup_enabled(enabled)?;
    Ok(system::get_startup_enabled())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        system::set_keep_screen_awake(false);
        eprintln!("[Bezel panic] {}", info);
        default_hook(info);
    }));

    let toggle_glow_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyG);
    let toggle_player_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyP);
    let start_minimized = std::env::args().any(|a| a == "--minimized");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_settings_window(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if shortcut == &toggle_glow_shortcut {
                        let updated = {
                            let state = app.state::<AppState>();
                            let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
                            guard.enabled = !guard.enabled;
                            guard.clone()
                        };
                        let is_playing = {
                            let state = app.state::<AppState>();
                            state.media.lock().map(|m| m.is_playing).unwrap_or(false)
                        };
                        system::set_keep_screen_awake(
                            updated.enabled && updated.keep_screen_awake && is_playing,
                        );
                        let _ = save_settings(app, &updated);
                        sync_overlay_windows(app, &updated);
                        system::refresh_fullscreen_state();
                        tray::sync_tray_state(&updated, None);
                        let _ = app.emit("settings-updated", &updated);
                    } else if shortcut == &toggle_player_shortcut {
                        toggle_player_window(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let initial_settings = load_settings(app.handle());
            let lyrics_cache = LyricsCache::default();
            lyrics_cache.load_from_app(app.handle());

            app.manage(AppState {
                settings: Mutex::new(initial_settings.clone()),
                media: Mutex::new(MediaInfo::default()),
                lyrics: lyrics_cache,
            });

            let _ = app.global_shortcut().register(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT),
                Code::KeyG,
            ));
            let _ = app.global_shortcut().register(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT),
                Code::KeyP,
            ));

            tray::setup_tray(app.handle(), &initial_settings)?;
            sync_overlay_windows(app.handle(), &initial_settings);
            start_media_watcher(app.handle().clone());
            audio::start_audio_watcher(app.handle().clone());
            system::start_fullscreen_watcher(app.handle().clone());

            if let Some(settings_win) = app.get_webview_window("settings") {
                if start_minimized {
                    let _ = settings_win.hide();
                }
                let win_clone = settings_win.clone();
                settings_win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win_clone.hide();
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            update_settings,
            reset_settings,
            get_monitors,
            toggle_monitor,
            get_media_info,
            media_transport,
            media_seek,
            overlay_ready,
            open_mini_player,
            set_player_lyrics_mode,
            toggle_player_fullscreen,
            notify_player_hidden,
            get_synced_lyrics,
            parse_lrc_file,
            trigger_test_beat,
            get_launch_at_startup,
            set_launch_at_startup
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

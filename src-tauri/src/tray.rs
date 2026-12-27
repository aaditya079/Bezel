use crate::monitors::sync_overlay_windows;
use crate::settings::{save_settings, AppSettings, GlowMode};
use crate::{system, AppState};
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub struct TrayHandles {
    pub tray: TrayIcon,
    pub toggle_item: CheckMenuItem<tauri::Wry>,
    pub auto_sync_item: CheckMenuItem<tauri::Wry>,
    pub mode_items: Vec<(GlowMode, CheckMenuItem<tauri::Wry>)>,
    pub now_playing_item: MenuItem<tauri::Wry>,
}

static TRAY_STATE: Mutex<Option<TrayHandles>> = Mutex::new(None);

pub fn show_settings_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn sync_tray_state(settings: &AppSettings, now_playing: Option<&str>) {
    if let Ok(guard) = TRAY_STATE.lock() {
        if let Some(ref h) = *guard {
            let _ = h.toggle_item.set_checked(settings.enabled);
            let _ = h.auto_sync_item.set_checked(settings.auto_album_colors);
            for (mode, item) in &h.mode_items {
                let _ = item.set_checked(*mode == settings.mode);
            }
            if let Some(np) = now_playing {
                let _ = h.now_playing_item.set_text(np);
                let _ = h.tray.set_tooltip(Some(np));
            }
        }
    }
}

fn mutate_settings<F>(app: &AppHandle, f: F)
where
    F: FnOnce(&mut AppSettings),
{
    let updated = {
        let state = app.state::<AppState>();
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard);
        guard.clone()
    };
    let is_playing = {
        let state = app.state::<AppState>();
        state.media.lock().map(|m| m.is_playing).unwrap_or(false)
    };
    system::set_keep_screen_awake(updated.enabled && updated.keep_screen_awake && is_playing);
    let _ = save_settings(app, &updated);
    sync_overlay_windows(app, &updated);
    system::refresh_fullscreen_state();
    sync_tray_state(&updated, None);
    let _ = app.emit("settings-updated", &updated);
}

pub fn setup_tray(app: &AppHandle, initial: &AppSettings) -> tauri::Result<()> {
    let now_playing_item = MenuItem::with_id(
        app,
        "now_playing",
        "Bezel — Ready",
        false,
        None::<&str>,
    )?;
    let toggle_item = CheckMenuItem::with_id(
        app,
        "toggle",
        "Glow Enabled",
        true,
        initial.enabled,
        None::<&str>,
    )?;
    let auto_sync_item = CheckMenuItem::with_id(
        app,
        "auto_sync",
        "Auto Album Colors",
        true,
        initial.auto_album_colors,
        None::<&str>,
    )?;

    let m_music = CheckMenuItem::with_id(app, "mode_music", "Music Sync", true, initial.mode == GlowMode::MusicSync, None::<&str>)?;
    let m_ambient = CheckMenuItem::with_id(app, "mode_ambient", "Ambient", true, initial.mode == GlowMode::Ambient, None::<&str>)?;
    let m_cyclic = CheckMenuItem::with_id(app, "mode_cyclic", "Cyclic", true, initial.mode == GlowMode::Cyclic, None::<&str>)?;
    let m_breathe = CheckMenuItem::with_id(app, "mode_breathe", "Breathe", true, initial.mode == GlowMode::Breathe, None::<&str>)?;
    let m_static = CheckMenuItem::with_id(app, "mode_static", "Static", true, initial.mode == GlowMode::Static, None::<&str>)?;

    let mode_submenu = Submenu::with_items(
        app,
        "Animation Mode",
        true,
        &[&m_music, &m_ambient, &m_cyclic, &m_breathe, &m_static],
    )?;

    let player_item = MenuItem::with_id(app, "player", "Mini Player", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "Open Settings", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Bezel", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &now_playing_item,
            &sep1,
            &toggle_item,
            &auto_sync_item,
            &mode_submenu,
            &sep2,
            &player_item,
            &settings_item,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("bezel-tray")
        .menu(&menu)
        .tooltip("Bezel — Ambient Screen Glow")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => mutate_settings(app, |s| s.enabled = !s.enabled),
            "auto_sync" => mutate_settings(app, |s| s.auto_album_colors = !s.auto_album_colors),
            "mode_music" => mutate_settings(app, |s| s.mode = GlowMode::MusicSync),
            "mode_ambient" => mutate_settings(app, |s| s.mode = GlowMode::Ambient),
            "mode_cyclic" => mutate_settings(app, |s| s.mode = GlowMode::Cyclic),
            "mode_breathe" => mutate_settings(app, |s| s.mode = GlowMode::Breathe),
            "mode_static" => mutate_settings(app, |s| s.mode = GlowMode::Static),
            "player" => crate::monitors::toggle_player_window(app),
            "settings" => show_settings_window(app),
            "quit" => {
                system::set_keep_screen_awake(false);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_settings_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let tray = builder.build(app)?;
    if let Ok(mut guard) = TRAY_STATE.lock() {
        *guard = Some(TrayHandles {
            tray,
            toggle_item,
            auto_sync_item,
            mode_items: vec![
                (GlowMode::MusicSync, m_music),
                (GlowMode::Ambient, m_ambient),
                (GlowMode::Cyclic, m_cyclic),
                (GlowMode::Breathe, m_breathe),
                (GlowMode::Static, m_static),
            ],
            now_playing_item,
        });
    }
    Ok(())
}

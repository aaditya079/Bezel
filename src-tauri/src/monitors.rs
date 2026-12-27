use crate::settings::AppSettings;
use serde::Serialize;
use std::collections::HashSet;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: u32,
    pub work_height: u32,
    pub scale_factor: f64,
    pub is_primary: bool,
    pub enabled: bool,
}

fn make_click_through(win: &WebviewWindow) {
    let _ = win.set_ignore_cursor_events(true);

    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = win.hwnd() {
        use windows::core::BOOL;
        use windows::Win32::Foundation::{HWND, LPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumChildWindows, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
            SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
            WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
        };

        unsafe extern "system" fn enum_child_proc(child: HWND, _lparam: LPARAM) -> BOOL {
            unsafe {
                let ex = GetWindowLongPtrW(child, GWL_EXSTYLE);
                if (ex & (WS_EX_TRANSPARENT.0 as isize)) == 0 {
                    SetWindowLongPtrW(child, GWL_EXSTYLE, ex | (WS_EX_TRANSPARENT.0 as isize));
                }
            }
            BOOL(1)
        }

        unsafe {
            let hwnd = HWND(hwnd.0);
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let new_style = ex_style
                | (WS_EX_TRANSPARENT.0 as isize)
                | (WS_EX_TOOLWINDOW.0 as isize)
                | (WS_EX_NOACTIVATE.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_style);
            let _ = EnumChildWindows(Some(hwnd), Some(enum_child_proc), LPARAM(0));
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

pub fn reapply_overlay_click_through(win: &WebviewWindow) {
    make_click_through(win);
}

fn monitor_id(raw_name: Option<&String>, index: usize) -> String {
    match raw_name {
        Some(name) if !name.trim().is_empty() => {
            let cleaned: String = name
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect();
            let trimmed = cleaned.trim_matches('-');
            if trimmed.is_empty() {
                format!("display-{}", index)
            } else {
                trimmed.to_string()
            }
        }
        _ => format!("display-{}", index),
    }
}

fn display_name(raw_name: Option<&String>, index: usize, is_primary: bool) -> String {
    let base = match raw_name {
        Some(name) if !name.trim().is_empty() => name.trim_start_matches(r"\\.\").to_string(),
        _ => format!("Display {}", index + 1),
    };
    if is_primary {
        format!("{} (Primary)", base)
    } else {
        base
    }
}

pub fn get_monitors(app: &AppHandle, settings: &AppSettings) -> Vec<MonitorInfo> {
    let primary_name = app
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());

    let Ok(monitors) = app.available_monitors() else {
        return Vec::new();
    };

    monitors
        .into_iter()
        .enumerate()
        .map(|(idx, m)| {
            let raw_name = m.name();
            let is_primary = primary_name.as_ref() == raw_name;
            let id = monitor_id(raw_name, idx);
            let name = display_name(raw_name, idx, is_primary);
            let pos = m.position();
            let size = m.size();
            let work = m.work_area();
            let enabled = !settings.disabled_monitors.contains(&id);

            MonitorInfo {
                id,
                name,
                width: size.width,
                height: size.height,
                x: pos.x,
                y: pos.y,
                work_x: work.position.x,
                work_y: work.position.y,
                work_width: work.size.width,
                work_height: work.size.height,
                scale_factor: m.scale_factor(),
                is_primary,
                enabled,
            }
        })
        .collect()
}

pub fn refresh_audio_capture_flag(app: &AppHandle, settings: &AppSettings) {
    let player_visible = app
        .get_webview_window("player")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let active = settings.enabled
        && (settings.mode == crate::settings::GlowMode::MusicSync || player_visible);
    crate::audio::set_audio_capture_active(active);
}

pub fn reassert_topmost_windows(app: &AppHandle) {
    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") && win.is_visible().unwrap_or(false) {
            let _ = win.set_always_on_top(true);
            make_click_through(&win);
        }
    }
    if let Some(player) = app.get_webview_window("player") {
        if player.is_visible().unwrap_or(false) {
            let is_expanded = player.is_fullscreen().unwrap_or(false)
                || player
                    .inner_size()
                    .ok()
                    .zip(player.scale_factor().ok())
                    .map(|(s, sf)| (s.width as f64 / sf) > 500.0)
                    .unwrap_or(false);
            let _ = player.set_always_on_top(!is_expanded);
        }
    }
}

pub fn sync_overlay_windows(app: &AppHandle, settings: &AppSettings) {
    refresh_audio_capture_flag(app, settings);
    let monitors = get_monitors(app, settings);
    let mut active_labels = HashSet::new();

    for mon in &monitors {
        let label = format!("overlay-{}", mon.id);
        let should_show = settings.enabled && mon.enabled;

        if should_show {
            active_labels.insert(label.clone());
            let (target_x, target_y, target_w, target_h) = if settings.taskbar_inset {
                (mon.work_x, mon.work_y, mon.work_width, mon.work_height)
            } else {
                (mon.x, mon.y, mon.width, mon.height)
            };

            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.set_position(Position::Physical(PhysicalPosition::new(
                    target_x, target_y,
                )));
                let _ = win.set_size(Size::Physical(PhysicalSize::new(target_w, target_h)));
                make_click_through(&win);
                let _ = win.show();
            } else {
                let logical_w = target_w as f64 / mon.scale_factor;
                let logical_h = target_h as f64 / mon.scale_factor;
                let logical_x = target_x as f64 / mon.scale_factor;
                let logical_y = target_y as f64 / mon.scale_factor;

                let url = format!("index.html?view=overlay&mon={}", mon.id);
                if let Ok(win) = WebviewWindowBuilder::new(
                    app,
                    &label,
                    WebviewUrl::App(url.into()),
                )
                .title("Bezel Overlay")
                .visible(false)
                .transparent(true)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .shadow(false)
                .resizable(false)
                .focusable(false)
                .position(logical_x, logical_y)
                .inner_size(logical_w, logical_h)
                .build()
                {
                    let _ = win.set_position(Position::Physical(PhysicalPosition::new(
                        target_x, target_y,
                    )));
                    let _ = win.set_size(Size::Physical(PhysicalSize::new(target_w, target_h)));
                    make_click_through(&win);
                    let _ = win.show();
                }
            }
        } else if let Some(win) = app.get_webview_window(&label) {
            let _ = win.close();
        }
    }

    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") && !active_labels.contains(&label) {
            let _ = win.close();
        }
    }

    // Keep player above overlay-* when both are always-on-top
    if let Some(player) = app.get_webview_window("player") {
        if player.is_visible().unwrap_or(false) {
            let is_expanded = player.is_fullscreen().unwrap_or(false)
                || player
                    .inner_size()
                    .ok()
                    .zip(player.scale_factor().ok())
                    .map(|(s, sf)| (s.width as f64 / sf) > 500.0)
                    .unwrap_or(false);
            let _ = player.set_always_on_top(!is_expanded);
        }
    }
}

pub fn toggle_player_window(app: &AppHandle) {
    let settings = {
        let state = app.state::<crate::AppState>();
        state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
    };

    if let Some(win) = app.get_webview_window("player") {
        let is_expanded = win.is_fullscreen().unwrap_or(false)
            || win
                .inner_size()
                .ok()
                .zip(win.scale_factor().ok())
                .map(|(s, sf)| (s.width as f64 / sf) > 500.0)
                .unwrap_or(false);
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_always_on_top(!is_expanded);
            let _ = win.set_focus();
        } else if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_always_on_top(!is_expanded);
            let _ = win.set_focus();
        }
        refresh_audio_capture_flag(app, &settings);
        return;
    }

    if let Ok(win) = WebviewWindowBuilder::new(
        app,
        "player",
        WebviewUrl::App("index.html?view=player".into()),
    )
    .title("Bezel Player")
    .visible(false)
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(true)
    .inner_size(390.0, 152.0)
    .center()
    .build()
    {
        let _ = win.show();
        let _ = win.set_focus();
        refresh_audio_capture_flag(app, &settings);

        let win_clone = win.clone();
        let app_clone = app.clone();
        win.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = win_clone.hide();
                let s = {
                    let state = app_clone.state::<crate::AppState>();
                    state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
                };
                refresh_audio_capture_flag(&app_clone, &s);
            }
        });
    }
}

pub fn set_player_expanded(app: &AppHandle, expanded: bool) {
    if let Some(win) = app.get_webview_window("player") {
        if !expanded {
            let _ = win.set_fullscreen(false);
        }
        let _ = win.set_always_on_top(!expanded);
        let (w, h) = if expanded { (720.0, 440.0) } else { (390.0, 152.0) };
        let _ = win.set_size(tauri::LogicalSize::new(w, h));
    }
}

pub fn set_player_fullscreen(app: &AppHandle, fullscreen: bool) {
    if let Some(win) = app.get_webview_window("player") {
        let _ = win.set_fullscreen(fullscreen);
    }
}

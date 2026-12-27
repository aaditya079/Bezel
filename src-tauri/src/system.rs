use crate::monitors::{get_monitors, reassert_topmost_windows, sync_overlay_windows};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

pub static POWER_RESUMED_FLAG: AtomicBool = AtomicBool::new(false);
pub static SESSION_LOCKED: AtomicBool = AtomicBool::new(false);

pub fn take_power_resumed() -> bool {
    POWER_RESUMED_FLAG.swap(false, Ordering::AcqRel)
}

#[cfg(target_os = "windows")]
mod win_sys {
    use super::*;
    use std::ffi::c_void;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_SZ,
    };
    use windows::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClassNameW, GetForegroundWindow,
        GetMessageW, GetWindowRect, GetWindowThreadProcessId, RegisterClassW, TranslateMessage,
        EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_FOREGROUND, HWND_MESSAGE, MSG,
        PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND, WINEVENT_OUTOFCONTEXT,
        WM_DISPLAYCHANGE, WM_DPICHANGED, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE, WNDCLASSW,
        WS_EX_NOACTIVATE, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
    };

    const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const APP_VAL_NAME: &str = "Bezel";

    static HOOK_APP: OnceLock<AppHandle> = OnceLock::new();
    static PAUSED_LABELS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn set_keep_awake(active: bool) {
        let locked = SESSION_LOCKED.load(Ordering::Relaxed);
        unsafe {
            let flags = if active && !locked {
                ES_CONTINUOUS | ES_DISPLAY_REQUIRED
            } else {
                ES_CONTINUOUS
            };
            let _ = SetThreadExecutionState(flags);
        }
    }

    pub fn is_startup_enabled() -> bool {
        unsafe {
            let subkey = to_wide(RUN_SUBKEY);
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                Some(0),
                KEY_READ,
                &mut hkey,
            )
            .is_err()
            {
                return false;
            }
            let val_name = to_wide(APP_VAL_NAME);
            let exists = RegQueryValueExW(
                hkey,
                PCWSTR(val_name.as_ptr()),
                None,
                None,
                None,
                None,
            )
            .is_ok();
            let _ = RegCloseKey(hkey);
            exists
        }
    }

    pub fn set_startup_enabled(enable: bool) -> Result<(), String> {
        unsafe {
            let subkey = to_wide(RUN_SUBKEY);
            let mut hkey = HKEY::default();
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                Some(0),
                KEY_WRITE,
                &mut hkey,
            )
            .ok()
            .map_err(|e| e.to_string())?;

            let val_name = to_wide(APP_VAL_NAME);
            let res = if enable {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let quoted = format!("\"{}\" --minimized", exe.to_string_lossy());
                let wide_val = to_wide(&quoted);
                let bytes = std::slice::from_raw_parts(
                    wide_val.as_ptr() as *const u8,
                    wide_val.len() * 2,
                );
                RegSetValueExW(hkey, PCWSTR(val_name.as_ptr()), Some(0), REG_SZ, Some(bytes))
                    .ok()
                    .map_err(|e| e.to_string())
            } else {
                let _ = RegDeleteValueW(hkey, PCWSTR(val_name.as_ptr()));
                Ok(())
            };

            let _ = RegCloseKey(hkey);
            res
        }
    }

    fn is_window_cloaked(hwnd: HWND) -> bool {
        unsafe {
            let mut cloaked: u32 = 0;
            let hr = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut c_void,
                std::mem::size_of::<u32>() as u32,
            );
            hr.is_ok() && cloaked != 0
        }
    }

    fn fullscreen_monitor_rect() -> Option<(i32, i32, i32, i32)> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() || is_window_cloaked(hwnd) {
                return None;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == std::process::id() {
                return None;
            }

            let mut cls_buf = [0u16; 128];
            let len = GetClassNameW(hwnd, &mut cls_buf) as usize;
            let cls = String::from_utf16_lossy(&cls_buf[..len]);
            if matches!(
                cls.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                return None;
            }

            let mut win_rect = RECT::default();
            if GetWindowRect(hwnd, &mut win_rect).is_err() {
                return None;
            }

            let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut mon_info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(hmon, &mut mon_info).as_bool() {
                return None;
            }

            let m = mon_info.rcMonitor;
            if win_rect.left <= m.left
                && win_rect.top <= m.top
                && win_rect.right >= m.right
                && win_rect.bottom >= m.bottom
            {
                Some((m.left, m.top, m.right, m.bottom))
            } else {
                None
            }
        }
    }

    pub fn evaluate_fullscreen() {
        let Some(app) = HOOK_APP.get() else {
            return;
        };
        let settings = {
            let state = app.state::<crate::AppState>();
            state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
        };

        let fs_rect = if settings.enabled && settings.pause_on_fullscreen {
            fullscreen_monitor_rect()
        } else {
            None
        };

        let mut next_paused: HashSet<String> = HashSet::new();
        if let Some((fl, ft, fr, fb)) = fs_rect {
            let monitors = get_monitors(app, &settings);
            for mon in &monitors {
                let ml = mon.x;
                let mt = mon.y;
                let mr = mon.x + mon.width as i32;
                let mb = mon.y + mon.height as i32;
                if (ml - fl).abs() <= 4
                    && (mt - ft).abs() <= 4
                    && (mr - fr).abs() <= 4
                    && (mb - fb).abs() <= 4
                {
                    next_paused.insert(format!("overlay-{}", mon.id));
                }
            }
        }

        let paused_mutex = PAUSED_LABELS.get_or_init(|| Mutex::new(HashSet::new()));
        let mut guard = paused_mutex.lock().unwrap_or_else(|e| e.into_inner());
        for label in next_paused.difference(&guard) {
            let _ = app.emit_to(label, "fullscreen-paused", true);
        }
        for label in guard.difference(&next_paused) {
            let _ = app.emit_to(label, "fullscreen-paused", false);
        }
        *guard = next_paused;
    }

    unsafe extern "system" fn win_event_proc(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _id_event_thread: u32,
        _dwms_event_time: u32,
    ) {
        let fg = unsafe { GetForegroundWindow() };
        if event == EVENT_SYSTEM_FOREGROUND
            || (event == EVENT_OBJECT_LOCATIONCHANGE && hwnd == fg)
        {
            evaluate_fullscreen();
        }
    }

    unsafe extern "system" fn msg_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_DISPLAYCHANGE | WM_DPICHANGED => {
                if let Some(app) = HOOK_APP.get() {
                    let settings = {
                        let state = app.state::<crate::AppState>();
                        state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
                    };
                    sync_overlay_windows(app, &settings);
                    let monitors = get_monitors(app, &settings);
                    let _ = app.emit_to("settings", "monitors-changed", &monitors);
                    evaluate_fullscreen();
                }
            }
            WM_POWERBROADCAST => {
                let evt = wparam.0 as u32;
                if evt == PBT_APMSUSPEND {
                    set_keep_awake(false);
                } else if evt == PBT_APMRESUMEAUTOMATIC || evt == PBT_APMRESUMESUSPEND {
                    POWER_RESUMED_FLAG.store(true, Ordering::Release);
                    if let Some(app) = HOOK_APP.get() {
                        reassert_topmost_windows(app);
                    }
                }
            }
            WM_WTSSESSION_CHANGE => {
                let evt = wparam.0 as u32;
                if evt == WTS_SESSION_LOCK {
                    SESSION_LOCKED.store(true, Ordering::Release);
                    set_keep_awake(false);
                } else if evt == WTS_SESSION_UNLOCK {
                    SESSION_LOCKED.store(false, Ordering::Release);
                    if let Some(app) = HOOK_APP.get() {
                        reassert_topmost_windows(app);
                        let state = app.state::<crate::AppState>();
                        let keep = state
                            .settings
                            .lock()
                            .map(|s| s.enabled && s.keep_screen_awake)
                            .unwrap_or(false);
                        let playing = state
                            .media
                            .lock()
                            .map(|m| m.is_playing)
                            .unwrap_or(false);
                        set_keep_awake(keep && playing);
                    }
                }
            }
            _ => {}
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    pub fn run_event_pump(app: AppHandle) {
        let _ = HOOK_APP.set(app);

        unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let class_name = to_wide("BezelSysHookClass");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(msg_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            RegisterClassW(&wc);

            let msg_hwnd = CreateWindowExW(
                WS_EX_NOACTIVATE,
                PCWSTR(class_name.as_ptr()),
                PCWSTR(class_name.as_ptr()),
                Default::default(),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(hinstance.into()),
                None,
            );

            if let Ok(hwnd) = msg_hwnd {
                let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
            }

            let hook_fg = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(win_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            let hook_loc = SetWinEventHook(
                EVENT_OBJECT_LOCATIONCHANGE,
                EVENT_OBJECT_LOCATIONCHANGE,
                None,
                Some(win_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );

            evaluate_fullscreen();

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            if let Ok(hwnd) = msg_hwnd {
                let _ = WTSUnRegisterSessionNotification(hwnd);
            }
            if !hook_fg.is_invalid() {
                let _ = UnhookWinEvent(hook_fg);
            }
            if !hook_loc.is_invalid() {
                let _ = UnhookWinEvent(hook_loc);
            }
        }
    }
}

pub fn set_keep_screen_awake(active: bool) {
    #[cfg(target_os = "windows")]
    win_sys::set_keep_awake(active);
    #[cfg(not(target_os = "windows"))]
    let _ = active;
}

pub fn get_startup_enabled() -> bool {
    #[cfg(target_os = "windows")]
    {
        win_sys::is_startup_enabled()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn set_startup_enabled(enable: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_sys::set_startup_enabled(enable)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enable;
        Ok(())
    }
}

pub fn refresh_fullscreen_state() {
    #[cfg(target_os = "windows")]
    win_sys::evaluate_fullscreen();
}

pub fn start_fullscreen_watcher(app: AppHandle) {
    #[cfg(target_os = "windows")]
    std::thread::spawn(move || {
        win_sys::run_event_pump(app);
    });
}

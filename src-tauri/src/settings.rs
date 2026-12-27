use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum GlowMode {
    MusicSync,
    Ambient,
    Cyclic,
    Breathe,
    Static,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum GradientType {
    TwoColor,
    OneColor,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPreset {
    pub id: String,
    pub name: String,
    pub primary_color: String,
    pub secondary_color: String,
    pub gradient_type: GradientType,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeFlags {
    pub top: bool,
    pub right: bool,
    pub bottom: bool,
    pub left: bool,
}

impl Default for EdgeFlags {
    fn default() -> Self {
        Self {
            top: true,
            right: true,
            bottom: true,
            left: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub auto_album_colors: bool,
    #[serde(default)]
    pub pause_on_fullscreen: bool,
    #[serde(default)]
    pub keep_screen_awake: bool,
    #[serde(default)]
    pub taskbar_inset: bool,
    #[serde(default)]
    pub edges: EdgeFlags,
    #[serde(default)]
    pub monitor_multipliers: HashMap<String, f32>,
    #[serde(default)]
    pub custom_presets: Vec<CustomPreset>,
    #[serde(default)]
    pub lyrics_offset_ms: i32,
    #[serde(default)]
    pub seen_welcome: bool,
    pub mode: GlowMode,
    pub gradient_type: GradientType,
    pub primary_color: String,
    pub secondary_color: String,
    pub thickness: f32,
    pub glow: f32,
    pub opacity: f32,
    pub speed: f32,
    pub corner_radius: f32,
    pub disabled_monitors: Vec<String>,
}

fn default_true() -> bool {
    true
}

fn default_schema_version() -> u32 {
    1
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            enabled: true,
            auto_album_colors: true,
            pause_on_fullscreen: false,
            keep_screen_awake: false,
            taskbar_inset: false,
            edges: EdgeFlags::default(),
            monitor_multipliers: HashMap::new(),
            custom_presets: Vec::new(),
            lyrics_offset_ms: 0,
            seen_welcome: false,
            mode: GlowMode::MusicSync,
            gradient_type: GradientType::TwoColor,
            primary_color: "#f5e1b8".to_string(),
            secondary_color: "#d98254".to_string(),
            thickness: 16.0,
            glow: 0.72,
            opacity: 0.92,
            speed: 1.0,
            corner_radius: 16.0,
            disabled_monitors: Vec::new(),
        }
    }
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("settings.json"))
}

pub fn load_settings(app: &AppHandle) -> AppSettings {
    let Some(path) = settings_path(app) else {
        return AppSettings::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return AppSettings::default();
    };
    match serde_json::from_str::<AppSettings>(&raw) {
        Ok(s) => s,
        Err(_) => {
            let bak = path.with_extension("json.bak");
            let _ = fs::copy(&path, bak);
            AppSettings::default()
        }
    }
}

pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = settings_path(app).ok_or_else(|| "Unable to resolve app data dir".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

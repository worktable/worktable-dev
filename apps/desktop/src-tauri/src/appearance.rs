//! The person's Worktable appearance (light, dark or system), which the
//! workspace page reports and Desktop applies to its window. The trusted shell
//! follows the window, so start-up, sign-in and recovery screens match the
//! Worktable rather than only the system setting.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Theme;

const APPEARANCE_FILE: &str = "desktop-appearance.json";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Appearance {
    Light,
    Dark,
    System,
}

impl Appearance {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            "system" => Some(Self::System),
            _ => None,
        }
    }
}

/// The window theme for a saved appearance. Before the person has opened a
/// Worktable, Desktop matches the web app's default, which is dark.
pub fn window_theme(appearance: Option<Appearance>) -> Option<Theme> {
    match appearance.unwrap_or(Appearance::Dark) {
        Appearance::Light => Some(Theme::Light),
        Appearance::Dark => Some(Theme::Dark),
        Appearance::System => None,
    }
}

#[derive(Deserialize, Serialize)]
struct SavedAppearance {
    appearance: Appearance,
}

#[derive(Default)]
pub struct DesktopAppearance {
    saved: Mutex<Option<Appearance>>,
    path: Mutex<Option<PathBuf>>,
}

impl DesktopAppearance {
    /// Reads the saved appearance. An unreadable file counts as none saved.
    pub fn initialize(&self, app_data_root: &Path) -> Option<Appearance> {
        let path = app_data_root.join(APPEARANCE_FILE);
        let saved = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SavedAppearance>(&bytes).ok())
            .map(|saved| saved.appearance);
        if let Ok(mut current) = self.saved.lock() {
            *current = saved;
        }
        if let Ok(mut current) = self.path.lock() {
            *current = Some(path);
        }
        saved
    }

    /// Saves `appearance`, returning whether it differs from the saved one.
    pub fn record(&self, appearance: Appearance) -> Result<bool, String> {
        let mut saved = self
            .saved
            .lock()
            .map_err(|_| "desktop appearance lock is poisoned".to_string())?;
        if *saved == Some(appearance) {
            return Ok(false);
        }
        let path = self
            .path
            .lock()
            .map_err(|_| "desktop appearance lock is poisoned".to_string())?
            .clone()
            .ok_or_else(|| "desktop appearance is not initialized".to_string())?;
        let bytes = serde_json::to_vec(&SavedAppearance { appearance })
            .map_err(|error| format!("failed to encode the Desktop appearance: {error}"))?;
        fs::write(&path, bytes)
            .map_err(|error| format!("failed to save the Desktop appearance: {error}"))?;
        *saved = Some(appearance);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_follows_the_saved_appearance_and_defaults_to_dark() {
        assert_eq!(window_theme(None), Some(Theme::Dark));
        assert_eq!(window_theme(Some(Appearance::Light)), Some(Theme::Light));
        assert_eq!(window_theme(Some(Appearance::Dark)), Some(Theme::Dark));
        assert_eq!(window_theme(Some(Appearance::System)), None);
        assert_eq!(Appearance::parse("sepia"), None);
    }

    #[test]
    fn a_reported_appearance_survives_a_relaunch() {
        let root = std::env::temp_dir().join(format!(
            "worktable-appearance-{}-{}",
            std::process::id(),
            line!()
        ));
        fs::create_dir_all(&root).unwrap();
        let first = DesktopAppearance::default();
        assert_eq!(first.initialize(&root), None);
        assert!(first.record(Appearance::Light).unwrap());
        assert!(!first.record(Appearance::Light).unwrap());

        let relaunched = DesktopAppearance::default();
        assert_eq!(relaunched.initialize(&root), Some(Appearance::Light));
        fs::remove_dir_all(&root).unwrap();
    }
}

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

/// The window theme for a saved appearance. Until a Worktable has reported
/// one, the window follows macOS, so a light Mac doesn't start dark.
pub fn window_theme(appearance: Option<Appearance>) -> Option<Theme> {
    match appearance? {
        Appearance::Light => Some(Theme::Light),
        Appearance::Dark => Some(Theme::Dark),
        Appearance::System => None,
    }
}

#[derive(Deserialize, Serialize)]
struct SavedAppearance {
    appearance: Appearance,
}

/// The appearance Desktop shows and keeps. What the window shows and what is
/// saved are tracked apart and each is recorded only once it succeeds, so a
/// report that failed to apply or to save is tried again when it repeats.
#[derive(Default)]
pub struct DesktopAppearance {
    state: Mutex<AppearanceState>,
}

#[derive(Default)]
struct AppearanceState {
    path: Option<PathBuf>,
    applied: Option<Appearance>,
    saved: Option<Appearance>,
    /// The latest report from a page the update screen covers.
    held: Option<Appearance>,
}

impl DesktopAppearance {
    /// Reads the saved appearance, which the window opens with. An
    /// unreadable file counts as none saved.
    pub fn initialize(&self, app_data_root: &Path) -> Option<Appearance> {
        let path = app_data_root.join(APPEARANCE_FILE);
        let saved = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SavedAppearance>(&bytes).ok())
            .map(|saved| saved.appearance);
        if let Ok(mut state) = self.state.lock() {
            *state = AppearanceState {
                path: Some(path),
                applied: saved,
                saved,
                held: None,
            };
        }
        saved
    }

    /// Keeps only the latest report from a covered page; nothing changes
    /// until it is shown again.
    pub fn hold(&self, appearance: Appearance) {
        if let Ok(mut state) = self.state.lock() {
            state.held = Some(appearance);
        }
    }

    /// The report held while the page was covered, if any.
    pub fn take_held(&self) -> Option<Appearance> {
        self.state
            .lock()
            .ok()
            .and_then(|mut state| state.held.take())
    }

    /// Shows `appearance` through `set_theme` unless the window already
    /// shows it, then saves it unless it is already saved. The window and
    /// the disk are touched outside the lock.
    pub fn apply(
        &self,
        appearance: Appearance,
        set_theme: impl FnOnce(Option<Theme>) -> Result<(), String>,
    ) -> Result<(), String> {
        let (needs_theme, save_to) = {
            let mut state = self.lock()?;
            // A newer report replaces any held one.
            state.held = None;
            (
                state.applied != Some(appearance),
                (state.saved != Some(appearance)).then(|| state.path.clone()),
            )
        };
        if needs_theme {
            set_theme(window_theme(Some(appearance)))
                .map_err(|error| format!("failed to apply the Desktop appearance: {error}"))?;
            self.lock()?.applied = Some(appearance);
        }
        if let Some(path) = save_to {
            let path = path.ok_or_else(|| "desktop appearance is not initialized".to_string())?;
            save(&path, appearance)?;
            self.lock()?.saved = Some(appearance);
        }
        Ok(())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, AppearanceState>, String> {
        self.state
            .lock()
            .map_err(|_| "desktop appearance lock is poisoned".to_string())
    }
}

fn save(path: &Path, appearance: Appearance) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to save the Desktop appearance: {error}"))?;
    }
    let bytes = serde_json::to_vec(&SavedAppearance { appearance })
        .map_err(|error| format!("failed to encode the Desktop appearance: {error}"))?;
    fs::write(path, bytes)
        .map_err(|error| format!("failed to save the Desktop appearance: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_follows_the_saved_appearance_and_otherwise_macos() {
        assert_eq!(window_theme(None), None);
        assert_eq!(window_theme(Some(Appearance::Light)), Some(Theme::Light));
        assert_eq!(window_theme(Some(Appearance::Dark)), Some(Theme::Dark));
        assert_eq!(window_theme(Some(Appearance::System)), None);
        assert_eq!(Appearance::parse("sepia"), None);
    }

    fn temporary_root(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "worktable-appearance-{}-{name}",
            std::process::id()
        ))
    }

    #[test]
    fn a_reported_appearance_survives_a_relaunch() {
        // A fresh install has no app data directory yet.
        let root = temporary_root("relaunch");
        let _ = fs::remove_dir_all(&root);
        let first = DesktopAppearance::default();
        assert_eq!(first.initialize(&root), None);
        let mut themes = Vec::new();
        first
            .apply(Appearance::Light, |theme| {
                themes.push(theme);
                Ok(())
            })
            .unwrap();
        // The same report again changes nothing.
        first
            .apply(Appearance::Light, |_| panic!("already shown"))
            .unwrap();
        assert_eq!(themes, vec![Some(Theme::Light)]);

        let relaunched = DesktopAppearance::default();
        assert_eq!(relaunched.initialize(&root), Some(Appearance::Light));
        relaunched
            .apply(Appearance::Light, |_| panic!("opened with it"))
            .unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_failed_save_or_theme_change_is_tried_again() {
        let root = temporary_root("retry");
        let _ = fs::remove_dir_all(&root);
        // A file where the app data directory should be makes saving fail.
        fs::write(&root, b"in the way").unwrap();
        let appearance = DesktopAppearance::default();
        appearance.initialize(&root);
        assert!(appearance
            .apply(Appearance::Dark, |_| Err("window gone".into()))
            .is_err());
        assert!(appearance.apply(Appearance::Dark, |_| Ok(())).is_err());

        // Once saving can succeed, the same report saves without changing
        // the window again.
        fs::remove_file(&root).unwrap();
        appearance
            .apply(Appearance::Dark, |_| panic!("already shown"))
            .unwrap();
        assert_eq!(
            DesktopAppearance::default().initialize(&root),
            Some(Appearance::Dark)
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_covered_page_keeps_only_its_latest_report() {
        let appearance = DesktopAppearance::default();
        appearance.hold(Appearance::Light);
        appearance.hold(Appearance::Dark);
        assert_eq!(appearance.take_held(), Some(Appearance::Dark));
        assert_eq!(appearance.take_held(), None);
    }
}

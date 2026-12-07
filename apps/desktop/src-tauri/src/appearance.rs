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

/// The appearance Desktop shows and keeps.
///
/// - What the window shows and what is saved are tracked apart, each
///   recorded only once it succeeds; a failed save leaves the saved value
///   unknown. A report that failed to apply or save is tried again when it
///   repeats.
/// - Reports are numbered as they arrive and applied one at a time, and an
///   older report is never applied after a newer one.
/// - A report from a page the update screen covers is held for the
///   workspace webview it came from, and dropped if that webview closes.
#[derive(Default)]
pub struct DesktopAppearance {
    state: Mutex<AppearanceState>,
    applying: Mutex<()>,
}

#[derive(Default)]
struct AppearanceState {
    path: Option<PathBuf>,
    applied: Option<Appearance>,
    saved: Option<Appearance>,
    reports: u64,
    last_applied_report: u64,
    /// The open workspace webview, numbered each time one opens.
    workspaces: u64,
    workspace: Option<u64>,
    held: Option<HeldReport>,
}

/// One report from a workspace page, numbered in arrival order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Report {
    pub appearance: Appearance,
    number: u64,
}

#[derive(Clone, Copy)]
struct HeldReport {
    report: Report,
    workspace: u64,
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
                ..AppearanceState::default()
            };
        }
        saved
    }

    /// A workspace webview opened; reports held for an earlier one no longer
    /// apply.
    pub fn workspace_opened(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.workspaces += 1;
            state.workspace = Some(state.workspaces);
            state.held = None;
        }
    }

    /// The workspace webview closed, taking any report held for it.
    pub fn workspace_closed(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.workspace = None;
            state.held = None;
        }
    }

    /// Numbers a report as it arrives.
    pub fn report(&self, appearance: Appearance) -> Report {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.reports += 1;
        Report {
            appearance,
            number: state.reports,
        }
    }

    /// Keeps only the latest report from a covered page, for the workspace
    /// webview that is open now; nothing changes until it shows again.
    pub fn hold(&self, report: Report) {
        if let Ok(mut state) = self.state.lock() {
            state.held = state
                .workspace
                .map(|workspace| HeldReport { report, workspace });
        }
    }

    /// The report held while the page was covered, if its workspace webview
    /// is still the one open.
    pub fn take_held(&self) -> Option<Report> {
        let mut state = self.state.lock().ok()?;
        let held = state.held.take()?;
        (state.workspace == Some(held.workspace)).then_some(held.report)
    }

    /// Shows the report's appearance through `set_theme` unless the window
    /// already shows it, then saves it unless it is already saved. Reports
    /// apply one at a time; one older than the last applied is ignored.
    pub fn apply(
        &self,
        report: Report,
        set_theme: impl FnOnce(Option<Theme>) -> Result<(), String>,
    ) -> Result<(), String> {
        let _applying = self
            .applying
            .lock()
            .map_err(|_| "desktop appearance lock is poisoned".to_string())?;
        let appearance = report.appearance;
        let (needs_theme, save_to) = {
            let mut state = self.lock()?;
            if report.number < state.last_applied_report {
                return Ok(());
            }
            state.last_applied_report = report.number;
            if state
                .held
                .is_some_and(|held| held.report.number < report.number)
            {
                state.held = None;
            }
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
            let saved = save(&path, appearance);
            // After a failure the file's contents aren't known, so the next
            // report saves whatever it is.
            self.lock()?.saved = saved.is_ok().then_some(appearance);
            saved?;
        }
        Ok(())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, AppearanceState>, String> {
        self.state
            .lock()
            .map_err(|_| "desktop appearance lock is poisoned".to_string())
    }
}

/// Writes beside the file and renames over it, so a failed write (a full
/// disk) leaves the previous appearance in place.
fn save(path: &Path, appearance: Appearance) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("failed to save the Desktop appearance: {error}");
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }
    let bytes = serde_json::to_vec(&SavedAppearance { appearance })
        .map_err(|error| format!("failed to encode the Desktop appearance: {error}"))?;
    let temporary = path.with_extension("json.tmp");
    let written = fs::write(&temporary, bytes).and_then(|()| fs::rename(&temporary, path));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written.map_err(failed)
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

    fn shown(appearance: &DesktopAppearance, value: Appearance) -> Result<(), String> {
        appearance.apply(appearance.report(value), |_| Ok(()))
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
            .apply(first.report(Appearance::Light), |theme| {
                themes.push(theme);
                Ok(())
            })
            .unwrap();
        // The same appearance again changes nothing.
        first
            .apply(first.report(Appearance::Light), |_| panic!("already shown"))
            .unwrap();
        assert_eq!(themes, vec![Some(Theme::Light)]);

        let relaunched = DesktopAppearance::default();
        assert_eq!(relaunched.initialize(&root), Some(Appearance::Light));
        relaunched
            .apply(relaunched.report(Appearance::Light), |_| {
                panic!("opened with it")
            })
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
            .apply(appearance.report(Appearance::Dark), |_| {
                Err("window gone".into())
            })
            .is_err());
        assert!(shown(&appearance, Appearance::Dark).is_err());

        // Once saving can succeed, the same appearance saves without
        // changing the window again.
        fs::remove_file(&root).unwrap();
        appearance
            .apply(appearance.report(Appearance::Dark), |_| {
                panic!("already shown")
            })
            .unwrap();
        assert_eq!(
            DesktopAppearance::default().initialize(&root),
            Some(Appearance::Dark)
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_failed_save_keeps_the_previous_one_and_saves_again() {
        let root = temporary_root("atomic");
        let _ = fs::remove_dir_all(&root);
        let appearance = DesktopAppearance::default();
        appearance.initialize(&root);
        shown(&appearance, Appearance::Light).unwrap();

        // Writing the replacement fails, as on a full disk.
        let temporary = root.join(APPEARANCE_FILE).with_extension("json.tmp");
        fs::create_dir_all(&temporary).unwrap();
        assert!(shown(&appearance, Appearance::Dark).is_err());
        assert_eq!(
            DesktopAppearance::default().initialize(&root),
            Some(Appearance::Light)
        );

        // Light was on disk all along, but after a failure Desktop no longer
        // assumes so: switching back saves it again.
        fs::remove_dir_all(&temporary).unwrap();
        fs::remove_file(root.join(APPEARANCE_FILE)).unwrap();
        shown(&appearance, Appearance::Light).unwrap();
        assert_eq!(
            DesktopAppearance::default().initialize(&root),
            Some(Appearance::Light)
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_covered_page_keeps_only_its_latest_report() {
        let appearance = DesktopAppearance::default();
        appearance.workspace_opened();
        appearance.hold(appearance.report(Appearance::Light));
        let latest = appearance.report(Appearance::Dark);
        appearance.hold(latest);
        assert_eq!(appearance.take_held(), Some(latest));
        assert_eq!(appearance.take_held(), None);
    }

    #[test]
    fn a_held_report_goes_with_its_workspace() {
        let appearance = DesktopAppearance::default();
        appearance.workspace_opened();
        appearance.hold(appearance.report(Appearance::Light));
        // Change Connection or sign-out closes the covered workspace.
        appearance.workspace_closed();
        assert_eq!(appearance.take_held(), None);

        appearance.workspace_opened();
        appearance.hold(appearance.report(Appearance::Light));
        appearance.workspace_opened();
        assert_eq!(appearance.take_held(), None);

        // With no workspace open there is nothing to hold for.
        appearance.workspace_closed();
        appearance.hold(appearance.report(Appearance::Light));
        appearance.workspace_opened();
        assert_eq!(appearance.take_held(), None);
    }

    #[test]
    fn an_older_report_never_replaces_a_newer_one() {
        let root = temporary_root("order");
        let _ = fs::remove_dir_all(&root);
        let appearance = DesktopAppearance::default();
        appearance.initialize(&root);
        appearance.workspace_opened();
        appearance.hold(appearance.report(Appearance::Dark));
        // The update screen closes; one path takes the held report...
        let late = appearance.take_held().unwrap();
        // ...while the revealed page reports again and applies first.
        shown(&appearance, Appearance::Light).unwrap();
        appearance
            .apply(late, |_| panic!("an older report"))
            .unwrap();
        assert_eq!(
            DesktopAppearance::default().initialize(&root),
            Some(Appearance::Light)
        );
        fs::remove_dir_all(&root).unwrap();
    }
}

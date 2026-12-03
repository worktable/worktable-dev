#![cfg_attr(any(not(target_os = "macos"), feature = "staging"), allow(dead_code))]

use crate::release_channel::{release_tag, UpdateChannel};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    ops::{Deref, DerefMut},
    path::{Path, PathBuf},
    process,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex, MutexGuard, OnceLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

const UPDATE_STATE_SCHEMA_VERSION: u8 = 1;
/// How long a successful check stays current, matching the server's checker.
const AUTOMATIC_CHECK_INTERVAL_SECS: u64 = 6 * 60 * 60;
/// Retry cadence after consecutive failed automatic checks or downloads.
const AUTOMATIC_RETRY_DELAYS_SECS: [u64; 4] = [15 * 60, 60 * 60, 3 * 60 * 60, 6 * 60 * 60];
const UPDATE_STATE_FILE: &str = "desktop-updater-state.json";
const UPDATE_RECOVERY_FILE: &str = "desktop-update-recovery.json";
/// Verified archives waiting for a restart or quit. Owned by one process, so a
/// new launch clears whatever an earlier one left behind.
const UPDATE_DOWNLOAD_DIR: &str = "desktop-update-download";
const RELEASE_BASE_URL: &str = "https://worktable.dev/releases";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAttempt {
    pub from_version: String,
    pub to_version: String,
    pub previous_dmg_url: String,
    pub attempted_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PersistedUpdaterState {
    schema_version: u8,
    /// The last check that reached the release feed. Failed checks are not
    /// recorded, so an offline launch never postpones the next attempt.
    last_checked_at: Option<u64>,
    /// The release channel this Desktop follows. Older state has none: stable.
    #[serde(default)]
    channel: UpdateChannel,
}

impl Default for PersistedUpdaterState {
    fn default() -> Self {
        Self {
            schema_version: UPDATE_STATE_SCHEMA_VERSION,
            last_checked_at: None,
            channel: UpdateChannel::Stable,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct AutomaticFailures {
    count: usize,
    last_at: Option<u64>,
}

/// A downloaded, signature-verified update archive on disk. The digest is
/// taken from the verified bytes and checked again before installation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreparedUpdate {
    pub version: String,
    /// Whether quitting can install it without asking for an administrator.
    pub installs_on_quit: bool,
    archive_path: PathBuf,
    sha256: [u8; 32],
}

/// The outcome of the most recent check, whatever started it. Background
/// checks never surface their result in the shell, so this is how the app
/// reports "up to date" or a failure for a check it asked for.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LastUpdateCheck {
    /// The check this came from, as `begin_check_operation` numbered it, so a
    /// caller can tell its own check's result from a later one's.
    pub id: u64,
    pub checked_at: u64,
    /// `current`, `available` or `failed`.
    pub outcome: &'static str,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdaterStatus {
    pub state: &'static str,
    pub surface_visible: bool,
    pub current_version: String,
    pub available_version: Option<String>,
    pub notes: Option<String>,
    pub published_at: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub message: String,
    pub manual_download_url: String,
    pub can_check: bool,
    pub can_install: bool,
    pub can_dismiss: bool,
    pub recovery: Option<UpdateAttempt>,
}

impl DesktopUpdaterStatus {
    fn idle(current_version: impl Into<String>) -> Self {
        let current_version = current_version.into();
        Self {
            state: "idle",
            surface_visible: false,
            manual_download_url: versioned_dmg_url(&current_version),
            current_version,
            available_version: None,
            notes: None,
            published_at: None,
            downloaded_bytes: 0,
            total_bytes: None,
            message: String::new(),
            can_check: true,
            can_install: false,
            can_dismiss: false,
            recovery: None,
        }
    }
}

type StatusListener = Box<dyn Fn() + Send + Sync>;

/// The updater status, which announces each change that the trusted shell
/// would show, so the shell re-reads it instead of polling. Every write goes
/// through `lock`; reading never announces anything.
struct ObservedStatus {
    status: Mutex<DesktopUpdaterStatus>,
    listener: OnceLock<StatusListener>,
}

impl ObservedStatus {
    fn new(status: DesktopUpdaterStatus) -> Self {
        Self {
            status: Mutex::new(status),
            listener: OnceLock::new(),
        }
    }

    fn lock(&self) -> Result<StatusGuard<'_>, ()> {
        let guard = self.status.lock().map_err(|_| ())?;
        Ok(StatusGuard {
            guard: Some(guard),
            before: None,
            listener: self.listener.get(),
        })
    }
}

struct StatusGuard<'a> {
    guard: Option<MutexGuard<'a, DesktopUpdaterStatus>>,
    /// The status as it was before the first write through this guard.
    before: Option<DesktopUpdaterStatus>,
    listener: Option<&'a StatusListener>,
}

impl Deref for StatusGuard<'_> {
    type Target = DesktopUpdaterStatus;

    fn deref(&self) -> &Self::Target {
        self.guard
            .as_ref()
            .expect("status guard is held until drop")
    }
}

impl DerefMut for StatusGuard<'_> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        let status = self
            .guard
            .as_mut()
            .expect("status guard is held until drop");
        if self.before.is_none() && self.listener.is_some() {
            self.before = Some(status.clone());
        }
        status
    }
}

impl Drop for StatusGuard<'_> {
    fn drop(&mut self) {
        let guard = self.guard.take();
        let (Some(before), Some(listener)) = (self.before.take(), self.listener) else {
            return;
        };
        let Some(after) = guard.as_deref().cloned() else {
            return;
        };
        // Announce after the lock is released, so the listener may read.
        drop(guard);
        if status_change_is_visible(&before, &after) {
            listener();
        }
    }
}

/// Whether the shell could show the difference: it shows the status only on
/// the update surface, and download progress in whole percent (or megabytes
/// when the size is unknown).
fn status_change_is_visible(before: &DesktopUpdaterStatus, after: &DesktopUpdaterStatus) -> bool {
    if before == after || !(before.surface_visible || after.surface_visible) {
        return false;
    }
    let progress = |status: &DesktopUpdaterStatus| match status.total_bytes {
        Some(total) if total > 0 => status.downloaded_bytes.saturating_mul(100) / total,
        _ => status.downloaded_bytes / (1024 * 1024),
    };
    let mut same_apart_from_bytes = before.clone();
    same_apart_from_bytes.downloaded_bytes = after.downloaded_bytes;
    same_apart_from_bytes != *after || progress(before) != progress(after)
}

pub struct DesktopUpdaterState {
    status: ObservedStatus,
    persisted: Mutex<PersistedUpdaterState>,
    state_path: Mutex<Option<PathBuf>>,
    recovery_path: Mutex<Option<PathBuf>>,
    download_root: Mutex<Option<PathBuf>>,
    prepared: Mutex<Option<PreparedUpdate>>,
    automatic_failures: Mutex<AutomaticFailures>,
    last_check: Mutex<Option<LastUpdateCheck>>,
    /// Whether a check, download, install or channel change holds the
    /// updater. The one source of truth: taken and released under the
    /// channel's lock, so a waiter never sees an operation end that is
    /// still running.
    operation_running: watch::Sender<bool>,
    /// The number of the last check started, and of the one running now.
    last_check_id: AtomicU64,
    running_check_id: AtomicU64,
    automatic_checks_scheduled: AtomicBool,
    workspace_hidden_by_update: AtomicBool,
    workspace_visibility_transition: Mutex<()>,
}

impl Default for DesktopUpdaterState {
    fn default() -> Self {
        Self {
            status: ObservedStatus::new(DesktopUpdaterStatus::idle(env!("CARGO_PKG_VERSION"))),
            persisted: Mutex::new(PersistedUpdaterState::default()),
            state_path: Mutex::new(None),
            recovery_path: Mutex::new(None),
            download_root: Mutex::new(None),
            prepared: Mutex::new(None),
            automatic_failures: Mutex::new(AutomaticFailures::default()),
            last_check: Mutex::new(None),
            operation_running: watch::channel(false).0,
            last_check_id: AtomicU64::new(0),
            running_check_id: AtomicU64::new(0),
            automatic_checks_scheduled: AtomicBool::new(false),
            workspace_hidden_by_update: AtomicBool::new(false),
            workspace_visibility_transition: Mutex::new(()),
        }
    }
}

impl DesktopUpdaterState {
    /// Calls `listener` after each change the trusted shell would show. Only
    /// the first listener is kept.
    pub fn on_change(&self, listener: impl Fn() + Send + Sync + 'static) {
        let _ = self.status.listener.set(Box::new(listener));
    }

    pub fn initialize(&self, app_data_root: &Path, current_version: &str) -> Result<(), String> {
        let path = app_data_root.join(UPDATE_STATE_FILE);
        let recovery_path = app_data_root.join(UPDATE_RECOVERY_FILE);
        let download_root = app_data_root.join(UPDATE_DOWNLOAD_DIR);
        if let Err(error) = remove_download_root(&download_root) {
            eprintln!("[Worktable Desktop] {error}");
        }
        let persisted = match read_persisted_state(&path) {
            Ok(persisted) => persisted,
            Err(error) => {
                eprintln!("[Worktable Desktop] {error}");
                quarantine_invalid_state(&path);
                PersistedUpdaterState::default()
            }
        };
        let mut status = DesktopUpdaterStatus::idle(current_version);
        let recovery = match read_update_attempt(&recovery_path) {
            Ok(recovery) => recovery,
            Err(error) => {
                eprintln!("[Worktable Desktop] {error}");
                quarantine_invalid_state(&recovery_path);
                None
            }
        };
        if let Some(attempt) = recovery {
            if version_reaches_or_exceeds(current_version, &attempt.to_version) {
                // Keep the recovery marker until the trusted shell proves that
                // the new version reached a healthy boot. Process creation
                // alone is not enough evidence to retire manual recovery.
            } else {
                status.manual_download_url = attempt.previous_dmg_url.clone();
                status.state = "recovery";
                status.surface_visible = true;
                status.message = format!(
                    "Could not finish updating from {} to {}.",
                    attempt.from_version, attempt.to_version
                );
                status.can_dismiss = true;
                status.recovery = Some(attempt);
            }
        }
        *self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())? = status;
        *self
            .persisted
            .lock()
            .map_err(|_| "desktop updater persistence lock is poisoned".to_string())? = persisted;
        *self
            .state_path
            .lock()
            .map_err(|_| "desktop updater path lock is poisoned".to_string())? = Some(path);
        *self
            .recovery_path
            .lock()
            .map_err(|_| "desktop updater recovery path lock is poisoned".to_string())? =
            Some(recovery_path);
        *self
            .download_root
            .lock()
            .map_err(|_| "desktop updater download path lock is poisoned".to_string())? =
            Some(download_root);
        Ok(())
    }

    pub fn mark_healthy_boot(&self) -> Result<(), String> {
        let recovery_path = self.recovery_path()?;
        let Some(attempt) = read_update_attempt(&recovery_path)? else {
            return Ok(());
        };
        let current_version = self.snapshot()?.current_version;
        if version_reaches_or_exceeds(&current_version, &attempt.to_version) {
            remove_update_attempt(&recovery_path)?;
        }
        Ok(())
    }

    pub fn snapshot(&self) -> Result<DesktopUpdaterStatus, String> {
        self.status
            .lock()
            .map(|status| status.clone())
            .map_err(|_| "desktop updater status lock is poisoned".to_string())
    }

    /// Takes the updater if it is free; false when an operation holds it.
    fn try_take_operation(&self) -> bool {
        self.operation_running.send_if_modified(|running| {
            if *running {
                return false;
            }
            *running = true;
            true
        })
    }

    pub fn begin_operation(&self) -> Result<UpdaterOperationGuard<'_>, String> {
        if !self.try_take_operation() {
            return Err("another Desktop update operation is already running".to_string());
        }
        Ok(UpdaterOperationGuard { state: self })
    }

    /// Starts a check, or says why none starts. Decided under the status
    /// lock, so a download finishing at the same moment can't have its ready
    /// update replaced by a new check.
    pub fn begin_check_operation(&self, manual: bool) -> Result<CheckStart<'_>, String> {
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        // An update waiting for restart needs no check.
        if status.state == "ready" {
            return Ok(CheckStart::Ready);
        }
        if self.try_take_operation() {
            let id = self.last_check_id.fetch_add(1, Ordering::SeqCst) + 1;
            self.running_check_id.store(id, Ordering::SeqCst);
            Self::set_checking_status(&mut status);
            return Ok(CheckStart::Started {
                id,
                operation: UpdaterOperationGuard { state: self },
            });
        }
        // A check someone asked for joins one already under way, or the
        // download it started, and gets that check's result.
        if manual && matches!(status.state, "checking" | "downloading") {
            return Ok(CheckStart::Joined(
                self.running_check_id.load(Ordering::SeqCst),
            ));
        }
        // An install or a channel change holds the updater.
        Ok(CheckStart::Busy)
    }

    /// Resolves once no check, download or install is running.
    pub async fn operation_finished(&self) {
        let mut running = self.operation_running.subscribe();
        // The sender lives as long as this state, so this only ends when idle.
        let _ = running.wait_for(|running| !*running).await;
    }

    pub fn schedule_automatic_checks_once(&self) -> bool {
        self.automatic_checks_scheduled
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub fn mark_workspace_hidden_by_update(&self) {
        self.workspace_hidden_by_update
            .store(true, Ordering::SeqCst);
    }

    pub fn take_workspace_hidden_by_update(&self) -> bool {
        self.workspace_hidden_by_update
            .swap(false, Ordering::SeqCst)
    }

    pub fn lock_workspace_visibility_transition(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.workspace_visibility_transition
            .lock()
            .map_err(|_| "desktop workspace visibility lock is poisoned".to_string())
    }

    pub fn should_automatically_check(&self, now: u64) -> Result<bool, String> {
        // A failed install waits for the person to choose recovery. A marker
        // left by a version that did start no longer blocks updates.
        let current_version = self.snapshot()?.current_version;
        if read_update_attempt(&self.recovery_path()?)?.is_some_and(|attempt| {
            !version_reaches_or_exceeds(&current_version, &attempt.to_version)
        }) {
            return Ok(false);
        }
        if self.prepared_version()?.is_some() {
            return Ok(false);
        }
        let last_checked_at = self
            .persisted
            .lock()
            .map_err(|_| "desktop updater persistence lock is poisoned".to_string())?
            .last_checked_at;
        if last_checked_at
            .is_some_and(|checked| timestamp_is_within(now, checked, AUTOMATIC_CHECK_INTERVAL_SECS))
        {
            return Ok(false);
        }
        let failures = *self
            .automatic_failures
            .lock()
            .map_err(|_| "desktop updater failure lock is poisoned".to_string())?;
        Ok(match (failures.count, failures.last_at) {
            (0, _) | (_, None) => true,
            (count, Some(failed_at)) => {
                let delay = AUTOMATIC_RETRY_DELAYS_SECS
                    [(count - 1).min(AUTOMATIC_RETRY_DELAYS_SECS.len() - 1)];
                !timestamp_is_within(now, failed_at, delay)
            }
        })
    }

    #[cfg(test)]
    pub fn begin_check(&self) -> Result<(), String> {
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        let id = self.last_check_id.fetch_add(1, Ordering::SeqCst) + 1;
        self.running_check_id.store(id, Ordering::SeqCst);
        Self::set_checking_status(&mut status);
        Ok(())
    }

    /// A check never shows the update screen: the app's own update control,
    /// or a native dialog, reports it. The screen stays only while it is up
    /// for recovery from a failed install.
    fn set_checking_status(status: &mut DesktopUpdaterStatus) {
        status.state = "checking";
        status.message = String::new();
        status.available_version = None;
        status.notes = None;
        status.published_at = None;
        status.downloaded_bytes = 0;
        status.total_bytes = None;
        status.can_check = false;
        status.can_install = false;
        status.can_dismiss = false;
    }

    pub fn record_no_update(&self, checked_at: u64) -> Result<(), String> {
        self.record_check_success(checked_at)?;
        self.note_check(checked_at, "current", None)?;
        let current_version = self.snapshot()?.current_version;
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        let surface_visible = status.surface_visible;
        let recovery = status.recovery.clone();
        *status = DesktopUpdaterStatus::idle(current_version);
        if let Some(recovery) = recovery {
            status.state = "recovery";
            status.surface_visible = surface_visible;
            status.message = format!(
                "Could not finish updating from {} to {}.",
                recovery.from_version, recovery.to_version
            );
            status.can_dismiss = true;
            Self::apply_recovery_context(&mut status, recovery);
        }
        Ok(())
    }

    /// Records a newer release from the feed. Returns whether it still needs
    /// downloading; a release already prepared goes straight to `ready`.
    pub fn record_update_found(
        &self,
        version: String,
        notes: Option<String>,
        published_at: Option<String>,
        checked_at: u64,
    ) -> Result<bool, String> {
        // The feed answered, but a failed download run continues until the
        // archive is verified, so repeated failures keep backing off.
        self.record_check_time(checked_at);
        self.note_check(checked_at, "available", None)?;
        let prepared = self
            .prepared
            .lock()
            .map_err(|_| "desktop updater prepared lock is poisoned".to_string())?
            .clone()
            .filter(|prepared| prepared.version == version);
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        let surface_visible = status.surface_visible;
        let recovery = status.recovery.clone();
        status.available_version = Some(version.clone());
        status.notes = notes.filter(|value| !value.trim().is_empty());
        status.published_at = published_at;
        status.can_check = false;
        if let Some(prepared) = &prepared {
            Self::set_ready_status(&mut status, prepared);
        } else {
            status.state = "downloading";
            status.message = format!("Downloading Worktable {version}…");
            status.downloaded_bytes = 0;
            status.total_bytes = None;
            status.can_install = false;
            // Downloads continue in the background once the surface closes.
            status.can_dismiss = surface_visible;
        }
        if let Some(recovery) = recovery {
            Self::apply_recovery_context(&mut status, recovery);
        }
        Ok(prepared.is_none())
    }

    fn set_ready_status(status: &mut DesktopUpdaterStatus, prepared: &PreparedUpdate) {
        let version = &prepared.version;
        status.state = "ready";
        status.message = if prepared.installs_on_quit {
            format!(
                "Restart now to finish updating to {version}, or Worktable will update the next time you quit."
            )
        } else {
            format!("Restart now to finish updating to {version}.")
        };
        status.can_check = false;
        status.can_install = true;
        status.can_dismiss = true;
    }

    pub fn record_check_failure(&self, failed_at: u64, message: String) -> Result<(), String> {
        self.record_automatic_failure(failed_at)?;
        self.note_check(failed_at, "failed", Some(message.clone()))?;
        let current_version = self.snapshot()?.current_version;
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        let surface_visible = status.surface_visible;
        let recovery = status.recovery.clone();
        *status = DesktopUpdaterStatus::idle(current_version);
        // The recovery screen shows what its own check found. Anywhere else
        // the result is the last check, which the app reports when asked.
        if let Some(recovery) = recovery {
            status.state = "error";
            status.surface_visible = surface_visible;
            status.message = message;
            status.can_dismiss = true;
            Self::apply_recovery_context(&mut status, recovery);
        }
        Ok(())
    }

    #[cfg(all(target_os = "macos", not(feature = "staging")))]
    pub fn record_download_progress(
        &self,
        chunk_bytes: usize,
        total_bytes: Option<u64>,
    ) -> Result<(), String> {
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        status.downloaded_bytes = status.downloaded_bytes.saturating_add(chunk_bytes as u64);
        status.total_bytes = total_bytes.or(status.total_bytes);
        Ok(())
    }

    /// Stores verified update bytes privately and marks the update ready.
    pub fn record_prepared(
        &self,
        version: &str,
        bytes: &[u8],
        installs_on_quit: bool,
    ) -> Result<PreparedUpdate, String> {
        Version::parse(version)
            .map_err(|_| "the prepared Desktop update version is not valid".to_string())?;
        self.reset_automatic_failures()?;
        let download_root = self
            .download_root
            .lock()
            .map_err(|_| "desktop updater download path lock is poisoned".to_string())?
            .clone()
            .ok_or_else(|| "desktop updater is not initialized".to_string())?;
        // Only one prepared archive is kept; a newer download replaces it.
        self.take_prepared()?;
        remove_download_root(&download_root)?;
        let archive_name = format!("worktable-{version}.app.tar.gz");
        let archive_path = download_root.join(&archive_name);
        write_private_bytes(
            &archive_path,
            bytes,
            &archive_name,
            "Desktop update archive",
        )?;
        let prepared = PreparedUpdate {
            version: version.to_string(),
            installs_on_quit,
            archive_path,
            sha256: Sha256::digest(bytes).into(),
        };
        *self
            .prepared
            .lock()
            .map_err(|_| "desktop updater prepared lock is poisoned".to_string())? =
            Some(prepared.clone());
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        Self::set_ready_status(&mut status, &prepared);
        Ok(prepared)
    }

    pub fn prepared_version(&self) -> Result<Option<String>, String> {
        Ok(self
            .prepared
            .lock()
            .map_err(|_| "desktop updater prepared lock is poisoned".to_string())?
            .as_ref()
            .map(|prepared| prepared.version.clone()))
    }

    /// Whether quitting can install the prepared update.
    pub fn prepared_installs_on_quit(&self) -> Result<bool, String> {
        Ok(self
            .prepared
            .lock()
            .map_err(|_| "desktop updater prepared lock is poisoned".to_string())?
            .as_ref()
            .is_some_and(|prepared| prepared.installs_on_quit))
    }

    /// Hands the prepared update to exactly one installer.
    pub fn take_prepared(&self) -> Result<Option<PreparedUpdate>, String> {
        Ok(self
            .prepared
            .lock()
            .map_err(|_| "desktop updater prepared lock is poisoned".to_string())?
            .take())
    }

    pub fn begin_install(&self, version: &str, attempted_at: String) -> Result<(), String> {
        let current_version = self.snapshot()?.current_version;
        let attempt = UpdateAttempt {
            from_version: current_version.clone(),
            to_version: version.to_string(),
            previous_dmg_url: versioned_dmg_url(&current_version),
            attempted_at,
        };
        if let Err(error) = write_update_attempt(&self.recovery_path()?, &attempt) {
            eprintln!("[Worktable Desktop] could not prepare update recovery: {error}");
            let message = "Could not finish preparing the update. Try again.".to_string();
            self.record_recoverable_error(message.clone(), None)?;
            return Err(message);
        }
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        status.state = "installing";
        status.message = format!("Installing Worktable {version}…");
        status.can_check = false;
        status.can_install = false;
        status.can_dismiss = false;
        Ok(())
    }

    pub fn record_install_failure(&self, message: String) -> Result<(), String> {
        let recovery = match read_update_attempt(&self.recovery_path()?) {
            Ok(recovery) => recovery,
            Err(error) => {
                eprintln!(
                    "[Worktable Desktop] could not read update recovery marker while recording a recoverable failure: {error}"
                );
                None
            }
        };
        self.record_recoverable_error(message, recovery)
    }

    /// An install that failed after its recovery marker was written may have
    /// replaced part of the app, so the recovery screen, with the signed disk
    /// image, reports it. Returns whether that screen should show.
    pub fn record_partial_install_failure(&self, message: String) -> Result<bool, String> {
        let recovery = read_update_attempt(&self.recovery_path()?).unwrap_or_else(|error| {
            eprintln!("[Worktable Desktop] could not read the update recovery marker: {error}");
            None
        });
        let partial = recovery.is_some();
        self.record_recoverable_error(message, recovery)?;
        if partial {
            self.status
                .lock()
                .map_err(|_| "desktop updater status lock is poisoned".to_string())?
                .surface_visible = true;
        }
        Ok(partial)
    }

    /// A failed download is reported as the last check; automatic attempts
    /// retry on the backoff schedule. On the recovery screen it stays there.
    pub fn record_download_failure(&self, failed_at: u64, message: String) -> Result<(), String> {
        self.note_check(failed_at, "failed", Some(message.clone()))?;
        // The feed answered but the archive did not arrive; retry on the
        // failure schedule rather than waiting out a successful check.
        if let Err(error) = self.update_persisted(|persisted| {
            persisted.last_checked_at = None;
        }) {
            eprintln!(
                "[Worktable Desktop] could not reset the update check after a failed download: {error}"
            );
        }
        let surface_visible = self.snapshot()?.surface_visible;
        if surface_visible {
            self.record_automatic_failure(failed_at)?;
            return self.record_install_failure(message);
        }
        self.record_check_failure(failed_at, message)
    }

    fn record_recoverable_error(
        &self,
        message: String,
        recovery: Option<UpdateAttempt>,
    ) -> Result<(), String> {
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        // A failed install is reported where it was started: the app's update
        // control, a native dialog, or the recovery screen already showing.
        status.state = "error";
        status.message = message;
        status.can_check = true;
        status.can_install = false;
        status.can_dismiss = true;
        if let Some(recovery) = recovery {
            Self::apply_recovery_context(&mut status, recovery);
        } else {
            status.recovery = None;
        }
        Ok(())
    }

    fn apply_recovery_context(status: &mut DesktopUpdaterStatus, recovery: UpdateAttempt) {
        status.manual_download_url = recovery.previous_dmg_url.clone();
        status.recovery = Some(recovery);
    }

    /// Closes the update surface. A download in progress or an update waiting
    /// for restart carries on behind it.
    pub fn dismiss(&self) -> Result<(), String> {
        let mut status = self
            .status
            .lock()
            .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
        if !status.can_dismiss {
            return Err(
                "the Desktop update cannot be dismissed while an operation is in progress"
                    .to_string(),
            );
        }
        if matches!(status.state, "downloading" | "ready") {
            status.surface_visible = false;
            return Ok(());
        }
        let current_version = status.current_version.clone();
        *status = DesktopUpdaterStatus::idle(current_version);
        Ok(())
    }

    /// The release channel this Desktop follows.
    pub fn channel(&self) -> Result<UpdateChannel, String> {
        Ok(self
            .persisted
            .lock()
            .map_err(|_| "desktop updater persistence lock is poisoned".to_string())?
            .channel)
    }

    /// Follows `channel` from now on. A different channel offers different
    /// versions, so an update prepared for the old one is dropped and the next
    /// check is due at once. Returns whether the channel changed.
    pub fn set_channel(&self, channel: UpdateChannel) -> Result<bool, String> {
        if self.channel()? == channel {
            return Ok(false);
        }
        // Hold the updater operation, so no check reads the old channel and
        // prepares its update after the switch.
        let _operation = self
            .begin_operation()
            .map_err(|_| "Wait for the current update to finish, then try again.".to_string())?;
        let path = self
            .state_path
            .lock()
            .map_err(|_| "desktop updater path lock is poisoned".to_string())?
            .clone()
            .ok_or_else(|| "desktop updater is not initialized".to_string())?;
        {
            let mut persisted = self
                .persisted
                .lock()
                .map_err(|_| "desktop updater persistence lock is poisoned".to_string())?;
            // Persist first: a failed write leaves the old channel everywhere.
            let next = PersistedUpdaterState {
                channel,
                last_checked_at: None,
                ..persisted.clone()
            };
            write_persisted_state(&path, &next)?;
            *persisted = next;
        }
        self.reset_automatic_failures()?;
        if self.take_prepared()?.is_some() {
            let mut status = self
                .status
                .lock()
                .map_err(|_| "desktop updater status lock is poisoned".to_string())?;
            if status.state == "ready" {
                let current_version = status.current_version.clone();
                let recovery = status.recovery.clone();
                *status = DesktopUpdaterStatus::idle(current_version);
                if let Some(recovery) = recovery {
                    Self::apply_recovery_context(&mut status, recovery);
                }
            }
        }
        *self
            .last_check
            .lock()
            .map_err(|_| "desktop updater last-check lock is poisoned".to_string())? = None;
        Ok(true)
    }

    /// A check that found no update, or a verified download, ends a failure run.
    fn record_check_success(&self, checked_at: u64) -> Result<(), String> {
        self.reset_automatic_failures()?;
        self.record_check_time(checked_at);
        Ok(())
    }

    fn reset_automatic_failures(&self) -> Result<(), String> {
        *self
            .automatic_failures
            .lock()
            .map_err(|_| "desktop updater failure lock is poisoned".to_string())? =
            AutomaticFailures::default();
        Ok(())
    }

    fn record_check_time(&self, checked_at: u64) {
        if let Err(error) = self.update_persisted(|persisted| {
            persisted.last_checked_at = Some(checked_at);
        }) {
            eprintln!(
                "[Worktable Desktop] completed the update check in memory but could not persist its timestamp: {error}"
            );
        }
    }

    fn note_check(
        &self,
        checked_at: u64,
        outcome: &'static str,
        message: Option<String>,
    ) -> Result<(), String> {
        *self
            .last_check
            .lock()
            .map_err(|_| "desktop updater last-check lock is poisoned".to_string())? =
            Some(LastUpdateCheck {
                id: self.running_check_id.load(Ordering::SeqCst),
                checked_at,
                outcome,
                message,
            });
        Ok(())
    }

    pub fn last_check(&self) -> Result<Option<LastUpdateCheck>, String> {
        Ok(self
            .last_check
            .lock()
            .map_err(|_| "desktop updater last-check lock is poisoned".to_string())?
            .clone())
    }

    fn record_automatic_failure(&self, failed_at: u64) -> Result<(), String> {
        let mut failures = self
            .automatic_failures
            .lock()
            .map_err(|_| "desktop updater failure lock is poisoned".to_string())?;
        failures.count = failures.count.saturating_add(1);
        failures.last_at = Some(failed_at);
        Ok(())
    }

    fn update_persisted(
        &self,
        update: impl FnOnce(&mut PersistedUpdaterState),
    ) -> Result<(), String> {
        let path = self
            .state_path
            .lock()
            .map_err(|_| "desktop updater path lock is poisoned".to_string())?
            .clone()
            .ok_or_else(|| "desktop updater is not initialized".to_string())?;
        let mut persisted = self
            .persisted
            .lock()
            .map_err(|_| "desktop updater persistence lock is poisoned".to_string())?;
        update(&mut persisted);
        write_persisted_state(&path, &persisted)
    }

    fn recovery_path(&self) -> Result<PathBuf, String> {
        self.recovery_path
            .lock()
            .map_err(|_| "desktop updater recovery path lock is poisoned".to_string())?
            .clone()
            .ok_or_else(|| "desktop updater is not initialized".to_string())
    }
}

pub struct UpdaterOperationGuard<'a> {
    state: &'a DesktopUpdaterState,
}

impl Drop for UpdaterOperationGuard<'_> {
    fn drop(&mut self) {
        self.state.operation_running.send_replace(false);
    }
}

/// What asking for a check did.
pub enum CheckStart<'a> {
    /// A new check, numbered `id`; it runs while `operation` is held.
    Started {
        id: u64,
        operation: UpdaterOperationGuard<'a>,
    },
    /// The check `id` was already running, or downloading what it found.
    Joined(u64),
    /// An update is ready to install; no check is needed.
    Ready,
    /// An install or a channel change is running.
    Busy,
}

/// `CheckStart` without the operation, for whoever asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckTicket {
    Started(u64),
    Joined(u64),
    Ready,
    Busy,
}

impl CheckTicket {
    /// The check whose result answers this request.
    pub fn check_id(self) -> Option<u64> {
        match self {
            Self::Started(id) | Self::Joined(id) => Some(id),
            Self::Ready | Self::Busy => None,
        }
    }
}

impl CheckStart<'_> {
    pub fn ticket(&self) -> CheckTicket {
        match self {
            Self::Started { id, .. } => CheckTicket::Started(*id),
            Self::Joined(id) => CheckTicket::Joined(*id),
            Self::Ready => CheckTicket::Ready,
            Self::Busy => CheckTicket::Busy,
        }
    }
}

/// Reads a prepared archive back, refusing bytes that changed after download.
pub fn read_prepared_archive(prepared: &PreparedUpdate) -> Result<Vec<u8>, String> {
    let bytes = fs::read(&prepared.archive_path).map_err(|error| {
        format!(
            "failed to read the prepared Desktop update {}: {error}",
            prepared.archive_path.display()
        )
    })?;
    let digest: [u8; 32] = Sha256::digest(&bytes).into();
    if digest != prepared.sha256 {
        return Err("the prepared Desktop update changed after verification".into());
    }
    Ok(bytes)
}

pub fn now_epoch_seconds() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|error| format!("system clock cannot timestamp Desktop update state: {error}"))
}

pub fn now_rfc3339() -> Result<String, String> {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(|error| format!("system clock cannot format Desktop update time: {error}"))
}

/// The signed disk image of `version`, under its release tag (a beta's tag
/// carries no build metadata).
pub fn versioned_dmg_url(version: &str) -> String {
    let tag = Version::parse(version)
        .map(|version| release_tag(&version))
        .unwrap_or_else(|_| format!("v{version}"));
    format!("{RELEASE_BASE_URL}/{tag}/worktable-desktop-darwin-arm64.dmg")
}

fn version_reaches_or_exceeds(current_version: &str, target_version: &str) -> bool {
    Version::parse(current_version)
        .and_then(|current| Version::parse(target_version).map(|target| current >= target))
        .unwrap_or(false)
}

fn timestamp_is_within(now: u64, recorded_at: u64, window_secs: u64) -> bool {
    recorded_at <= now && now - recorded_at < window_secs
}

fn read_persisted_state(path: &Path) -> Result<PersistedUpdaterState, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(PersistedUpdaterState::default())
        }
        Err(error) => {
            return Err(format!(
                "failed to read Desktop update state {}: {error}",
                path.display()
            ))
        }
    };
    let parsed: PersistedUpdaterState = serde_json::from_str(&raw).map_err(|error| {
        format!(
            "failed to parse Desktop update state {}: {error}",
            path.display()
        )
    })?;
    if parsed.schema_version != UPDATE_STATE_SCHEMA_VERSION {
        return Err(format!(
            "unsupported Desktop update state schema version {}",
            parsed.schema_version
        ));
    }
    Ok(parsed)
}

fn write_persisted_state(path: &Path, state: &PersistedUpdaterState) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state)
        .map_err(|error| format!("failed to serialize Desktop update state: {error}"))?;
    write_private_json(path, &bytes, UPDATE_STATE_FILE, "Desktop update state")
}

fn read_update_attempt(path: &Path) -> Result<Option<UpdateAttempt>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "failed to read Desktop update recovery marker {}: {error}",
                path.display()
            ))
        }
    };
    let attempt: UpdateAttempt = serde_json::from_str(&raw).map_err(|error| {
        format!(
            "failed to parse Desktop update recovery marker {}: {error}",
            path.display()
        )
    })?;
    validate_update_attempt(&attempt)
        .map_err(|error| {
            format!(
                "invalid Desktop update recovery marker {}: {error}",
                path.display()
            )
        })
        .map(|()| Some(attempt))
}

fn validate_update_attempt(attempt: &UpdateAttempt) -> Result<(), String> {
    Version::parse(&attempt.from_version)
        .map_err(|_| "the previous version is not valid semantic versioning".to_string())?;
    Version::parse(&attempt.to_version)
        .map_err(|_| "the target version is not valid semantic versioning".to_string())?;
    let expected_url = versioned_dmg_url(&attempt.from_version);
    if attempt.previous_dmg_url != expected_url {
        return Err("the previous signed disk-image URL does not match its version".to_string());
    }
    Ok(())
}

fn write_update_attempt(path: &Path, attempt: &UpdateAttempt) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(attempt)
        .map_err(|error| format!("failed to serialize Desktop update recovery marker: {error}"))?;
    write_private_json(
        path,
        &bytes,
        UPDATE_RECOVERY_FILE,
        "Desktop update recovery marker",
    )
}

fn remove_update_attempt(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "failed to remove Desktop update recovery marker {}: {error}",
            path.display()
        )),
    }
}

fn remove_download_root(path: &Path) -> Result<(), String> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "failed to clear prepared Desktop updates {}: {error}",
            path.display()
        )),
    }
}

fn quarantine_invalid_state(path: &Path) {
    if !path.exists() {
        return;
    }
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("desktop-updater");
    let quarantined = path.with_file_name(format!(
        "{stem}.corrupt-{}-{}.json",
        process::id(),
        now_epoch_seconds().unwrap_or(0)
    ));
    if let Err(error) = fs::rename(path, &quarantined) {
        eprintln!(
            "[Worktable Desktop] failed to preserve invalid updater state {}: {error}",
            path.display()
        );
    }
}

fn write_private_json(
    path: &Path,
    bytes: &[u8],
    file_name: &str,
    description: &str,
) -> Result<(), String> {
    let mut contents = bytes.to_vec();
    contents.push(b'\n');
    write_private_bytes(path, &contents, file_name, description)
}

fn write_private_bytes(
    path: &Path,
    bytes: &[u8],
    file_name: &str,
    description: &str,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Desktop update state path has no parent".to_string())?;
    fs::create_dir_all(parent).map_err(|error| {
        format!(
            "failed to create Desktop app data {}: {error}",
            parent.display()
        )
    })?;
    let temporary = parent.join(format!(
        ".{file_name}.{}.{}.tmp",
        process::id(),
        now_epoch_seconds()?
    ));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        Ok::<(), std::io::Error>(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        return Err(format!(
            "failed to persist {description} {}: {error}",
            path.display()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shell_hears_only_about_changes_it_would_show() {
        let state = DesktopUpdaterState::default();
        let heard = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = heard.clone();
        state.on_change(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        let heard = || heard.load(Ordering::SeqCst);

        // Reading, and work behind a hidden surface, stay quiet.
        let _ = state.snapshot().unwrap();
        state.status.lock().unwrap().downloaded_bytes = 10;
        assert_eq!(heard(), 0);

        {
            let mut status = state.status.lock().unwrap();
            status.surface_visible = true;
            status.state = "downloading";
            status.total_bytes = Some(1_000);
        }
        assert_eq!(heard(), 1);

        // Progress is announced once per whole percent.
        state.status.lock().unwrap().downloaded_bytes = 14;
        assert_eq!(heard(), 1);
        state.status.lock().unwrap().downloaded_bytes = 20;
        assert_eq!(heard(), 2);
    }

    fn temporary_root(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "worktable-desktop-updater-{name}-{}-{}",
            process::id(),
            now_epoch_seconds().unwrap()
        ))
    }

    fn prepare(state: &DesktopUpdaterState, version: &str, checked_at: u64) -> PreparedUpdate {
        assert!(state
            .record_update_found(version.into(), None, None, checked_at)
            .unwrap());
        state
            .record_prepared(version, b"signed archive", true)
            .unwrap()
    }

    #[test]
    fn automatic_checks_repeat_every_six_hours_while_running() {
        let root = temporary_root("throttle");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        assert!(state.schedule_automatic_checks_once());
        assert!(!state.schedule_automatic_checks_once());
        assert!(state.should_automatically_check(100_000).unwrap());
        state.record_no_update(100_000).unwrap();
        assert!(!state.should_automatically_check(121_599).unwrap());
        assert!(state.should_automatically_check(121_600).unwrap());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn backward_clock_corrections_expire_checks() {
        let root = temporary_root("backward-clock");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        state.record_no_update(200_000).unwrap();
        assert!(state.should_automatically_check(100_000).unwrap());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn failed_checks_back_off_without_postponing_the_next_launch() {
        let root = temporary_root("backoff");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        state
            .record_check_failure(100_000, "offline".into())
            .unwrap();
        assert!(!state.should_automatically_check(100_899).unwrap());
        assert!(state.should_automatically_check(100_900).unwrap());
        state
            .record_check_failure(100_900, "offline".into())
            .unwrap();
        assert!(!state.should_automatically_check(104_499).unwrap());
        assert!(state.should_automatically_check(104_500).unwrap());

        let relaunch = DesktopUpdaterState::default();
        relaunch.initialize(&root, "0.0.45").unwrap();
        assert!(relaunch.should_automatically_check(104_501).unwrap());

        state.record_no_update(104_500).unwrap();
        assert!(!state.should_automatically_check(104_501).unwrap());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn update_checks_never_take_over_the_window() {
        let root = temporary_root("silent-surface");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();

        // A check someone asked for reports through the app's own update
        // control or a native dialog, never the full update screen.
        let CheckStart::Started {
            operation: manual, ..
        } = state.begin_check_operation(true).unwrap()
        else {
            panic!("a check should start");
        };
        assert!(!state.snapshot().unwrap().surface_visible);
        state.record_no_update(140_000).unwrap();
        let current = state.snapshot().unwrap();
        assert_eq!(current.state, "idle");
        assert!(!current.surface_visible);
        assert_eq!(state.last_check().unwrap().unwrap().outcome, "current");
        drop(manual);

        state.begin_check().unwrap();
        let checking = state.snapshot().unwrap();
        assert_eq!(checking.state, "checking");
        assert!(!checking.surface_visible);
        state
            .record_check_failure(150_000, "Network unavailable".into())
            .unwrap();
        assert_eq!(state.snapshot().unwrap().state, "idle");
        assert!(!state.snapshot().unwrap().surface_visible);
        // The shell stays quiet, but the app can still report what happened.
        assert_eq!(
            state.last_check().unwrap(),
            Some(LastUpdateCheck {
                id: 2,
                checked_at: 150_000,
                outcome: "failed",
                message: Some("Network unavailable".into()),
            })
        );

        state.begin_check().unwrap();
        assert!(state
            .record_update_found("0.0.46".into(), None, None, 200_000)
            .unwrap());
        let downloading = state.snapshot().unwrap();
        assert_eq!(downloading.state, "downloading");
        assert!(!downloading.surface_visible);
        assert_eq!(state.last_check().unwrap().unwrap().outcome, "available");

        state
            .record_prepared("0.0.46", b"signed archive", true)
            .unwrap();
        let ready = state.snapshot().unwrap();
        assert_eq!(ready.state, "ready");
        assert!(!ready.surface_visible);
        assert!(ready.can_install);
        assert!(ready.message.contains("next time you quit"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn the_chosen_channel_persists_and_drops_an_update_prepared_for_the_other() {
        let root = temporary_root("channel");
        // State written before channels existed follows stable.
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join(UPDATE_STATE_FILE),
            br#"{"schemaVersion":1,"lastCheckedAt":100000}"#,
        )
        .unwrap();
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        assert_eq!(state.channel().unwrap(), UpdateChannel::Stable);
        assert!(!state.should_automatically_check(100_001).unwrap());

        prepare(&state, "0.0.46", 100_000);
        assert!(state.set_channel(UpdateChannel::Beta).unwrap());
        assert!(!state.set_channel(UpdateChannel::Beta).unwrap());
        assert_eq!(state.prepared_version().unwrap(), None);
        assert_eq!(state.snapshot().unwrap().state, "idle");
        assert_eq!(state.last_check().unwrap(), None);
        // The new channel is checked straight away.
        assert!(state.should_automatically_check(100_001).unwrap());

        let relaunch = DesktopUpdaterState::default();
        relaunch.initialize(&root, "0.0.45").unwrap();
        assert_eq!(relaunch.channel().unwrap(), UpdateChannel::Beta);

        // Switching waits for a check or download already under way.
        {
            let _check = relaunch.begin_check_operation(false).unwrap();
            assert!(relaunch.set_channel(UpdateChannel::Stable).is_err());
        }
        assert_eq!(relaunch.channel().unwrap(), UpdateChannel::Beta);

        // A switch that can't be saved changes nothing.
        let unwritable = root.join("unwritable");
        fs::create_dir_all(&unwritable).unwrap();
        *relaunch.state_path.lock().unwrap() = Some(unwritable.clone());
        assert!(relaunch.set_channel(UpdateChannel::Stable).is_err());
        assert_eq!(relaunch.channel().unwrap(), UpdateChannel::Beta);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn beta_disk_images_live_under_their_release_tag() {
        assert_eq!(
            versioned_dmg_url("0.1.24-dev.5+abc1234"),
            "https://worktable.dev/releases/v0.1.24-dev.5/worktable-desktop-darwin-arm64.dmg"
        );
        assert_eq!(
            versioned_dmg_url("0.1.24"),
            "https://worktable.dev/releases/v0.1.24/worktable-desktop-darwin-arm64.dmg"
        );
    }

    #[test]
    fn prepared_update_installs_only_its_verified_bytes_once() {
        let root = temporary_root("prepared");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        let prepared = prepare(&state, "0.0.46", 100_000);
        assert!(!state.should_automatically_check(200_000).unwrap());
        assert_eq!(read_prepared_archive(&prepared).unwrap(), b"signed archive");

        fs::write(&prepared.archive_path, b"tampered archive").unwrap();
        assert!(read_prepared_archive(&prepared).is_err());

        assert_eq!(state.take_prepared().unwrap(), Some(prepared));
        assert_eq!(state.take_prepared().unwrap(), None);

        let relaunch = DesktopUpdaterState::default();
        relaunch.initialize(&root, "0.0.45").unwrap();
        assert!(!root.join(UPDATE_DOWNLOAD_DIR).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn ready_message_promises_quit_install_only_when_it_can_happen() {
        let root = temporary_root("quit-install");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        state
            .record_update_found("0.0.46".into(), None, None, 100_000)
            .unwrap();
        state
            .record_prepared("0.0.46", b"signed archive", false)
            .unwrap();
        assert_eq!(
            state.snapshot().unwrap().message,
            "Restart now to finish updating to 0.0.46."
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn closing_the_recovery_screen_keeps_downloads_and_ready_updates() {
        let root = temporary_root("dismiss-ready");
        let first = DesktopUpdaterState::default();
        first.initialize(&root, "0.0.46").unwrap();
        prepare(&first, "0.0.47", 100_000);
        first
            .begin_install("0.0.47", "2026-07-29T12:34:56Z".into())
            .unwrap();

        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.46").unwrap();
        assert!(state.snapshot().unwrap().surface_visible);
        state.begin_check().unwrap();
        assert!(state.dismiss().is_err());
        assert!(state
            .record_update_found("0.0.47".into(), None, None, 100_000)
            .unwrap());
        let shown = state.snapshot().unwrap();
        assert_eq!(shown.state, "downloading");
        assert!(shown.surface_visible);
        state.dismiss().unwrap();
        let downloading = state.snapshot().unwrap();
        assert_eq!(downloading.state, "downloading");
        assert!(!downloading.surface_visible);

        state
            .record_prepared("0.0.47", b"signed archive", true)
            .unwrap();
        let ready = state.snapshot().unwrap();
        assert_eq!(ready.state, "ready");
        assert!(!ready.surface_visible);

        // A ready update needs no check, and a check never resets it.
        assert_eq!(
            state.begin_check_operation(true).unwrap().ticket(),
            CheckTicket::Ready
        );
        assert_eq!(state.snapshot().unwrap().state, "ready");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn already_prepared_release_is_ready_without_downloading_again() {
        let root = temporary_root("already-prepared");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        prepare(&state, "0.0.46", 100_000);
        assert!(!state
            .record_update_found("0.0.46".into(), None, None, 200_000)
            .unwrap());
        let ready = state.snapshot().unwrap();
        assert_eq!(ready.state, "ready");
        assert!(!ready.surface_visible);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn manual_check_joins_a_background_download() {
        let root = temporary_root("manual-joins-download");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        let CheckStart::Started {
            id,
            operation: automatic,
        } = state.begin_check_operation(false).unwrap()
        else {
            panic!("a check should start");
        };
        state
            .record_update_found("0.0.46".into(), None, None, 100_000)
            .unwrap();

        // The request gets the running check's number, so the download's
        // outcome answers it.
        assert_eq!(
            state.begin_check_operation(true).unwrap().ticket(),
            CheckTicket::Joined(id)
        );
        let joined = state.snapshot().unwrap();
        assert_eq!(joined.state, "downloading");
        assert!(!joined.surface_visible);
        // Only a check someone asked for joins; another automatic one waits.
        assert_eq!(
            state.begin_check_operation(false).unwrap().ticket(),
            CheckTicket::Busy
        );
        state
            .record_download_failure(100_100, "Could not download".into())
            .unwrap();
        assert_eq!(state.last_check().unwrap().unwrap().id, id);
        drop(automatic);
        assert!(!*state.operation_running.borrow());
        tauri::async_runtime::block_on(state.operation_finished());

        // The next check is a different one: its result answers no earlier
        // request.
        assert_eq!(
            state.begin_check_operation(false).unwrap().ticket(),
            CheckTicket::Started(id + 1)
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn background_download_failure_stays_silent_and_retries() {
        let root = temporary_root("download-failure");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        state
            .record_update_found("0.0.46".into(), None, None, 100_000)
            .unwrap();
        state
            .record_download_failure(100_100, "Could not download".into())
            .unwrap();
        assert_eq!(state.snapshot().unwrap().state, "idle");
        assert!(!state.snapshot().unwrap().surface_visible);
        assert!(!state.should_automatically_check(100_999).unwrap());
        assert!(state.should_automatically_check(101_000).unwrap());

        state
            .record_update_found("0.0.46".into(), None, None, 101_000)
            .unwrap();
        state
            .record_download_failure(101_100, "Could not download".into())
            .unwrap();
        let failed = state.snapshot().unwrap();
        assert_eq!(failed.state, "idle");
        assert!(!failed.surface_visible);
        assert!(failed.can_check);
        assert_eq!(
            state.last_check().unwrap().unwrap().message.as_deref(),
            Some("Could not download")
        );

        // A second failed download backs off further instead of restarting
        // the 15-minute delay.
        assert!(!state.should_automatically_check(102_000).unwrap());
        assert!(!state.should_automatically_check(104_699).unwrap());
        assert!(state.should_automatically_check(104_700).unwrap());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn waiting_for_the_updater_follows_back_to_back_operations() {
        let root = temporary_root("back-to-back");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        let first = state.begin_check_operation(true).unwrap();
        drop(first);
        // The next operation starts the moment the first ends: a waiter
        // still sees it running.
        let second = state.begin_operation().unwrap();
        assert!(state.begin_operation().is_err());
        tauri::async_runtime::block_on(async {
            let early = tokio::time::timeout(
                std::time::Duration::from_millis(20),
                state.operation_finished(),
            )
            .await;
            assert!(early.is_err(), "the second operation is still running");
            drop(second);
            state.operation_finished().await;
        });
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn manual_check_joins_an_active_check() {
        let root = temporary_root("manual-joins-check");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();

        let automatic = state.begin_check_operation(false).unwrap();
        let CheckTicket::Started(id) = automatic.ticket() else {
            panic!("a check should start");
        };
        assert_eq!(
            state.begin_check_operation(true).unwrap().ticket(),
            CheckTicket::Joined(id)
        );
        let joined = state.snapshot().unwrap();
        assert_eq!(joined.state, "checking");
        assert!(!joined.surface_visible);
        assert!(!joined.can_dismiss);

        state.record_no_update(100_000).unwrap();
        let completed = state.snapshot().unwrap();
        assert_eq!(completed.state, "idle");
        assert!(!completed.surface_visible);
        let result = state.last_check().unwrap().unwrap();
        assert_eq!((result.id, result.outcome), (id, "current"));
        drop(automatic);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn updater_restores_only_a_workspace_it_hid() {
        let state = DesktopUpdaterState::default();
        assert!(!state.take_workspace_hidden_by_update());
        state.mark_workspace_hidden_by_update();
        assert!(state.take_workspace_hidden_by_update());
        assert!(!state.take_workspace_hidden_by_update());
    }

    #[test]
    fn workspace_visibility_transition_closes_dismissal_overlap() {
        let root = temporary_root("workspace-visibility-overlap");
        let first = DesktopUpdaterState::default();
        first.initialize(&root, "0.0.45").unwrap();
        prepare(&first, "0.0.46", 100_000);
        first
            .begin_install("0.0.46", "2026-07-29T12:34:56Z".into())
            .unwrap();

        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        {
            let _transition = state.lock_workspace_visibility_transition().unwrap();
            assert!(state.snapshot().unwrap().surface_visible);
            state.mark_workspace_hidden_by_update();
        }
        state.dismiss().unwrap();
        {
            let _transition = state.lock_workspace_visibility_transition().unwrap();
            assert!(!state.snapshot().unwrap().surface_visible);
            assert!(state.take_workspace_hidden_by_update());
        }

        // Once closed, a later check does not bring the screen back.
        state.begin_check().unwrap();
        state.record_no_update(200_000).unwrap();
        {
            let _transition = state.lock_workspace_visibility_transition().unwrap();
            assert!(!state.snapshot().unwrap().surface_visible);
            assert!(!state.take_workspace_hidden_by_update());
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn check_completion_remains_authoritative_when_timestamp_persistence_fails() {
        let root = temporary_root("check-time-persistence");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        state.begin_check().unwrap();
        let state_path = root.join(UPDATE_STATE_FILE);
        fs::create_dir_all(&state_path).unwrap();

        state
            .record_check_failure(100_000, "Network unavailable".into())
            .unwrap();
        let status = state.snapshot().unwrap();
        assert_eq!(status.state, "idle");
        assert!(status.can_check);
        assert_eq!(
            state.last_check().unwrap(),
            Some(LastUpdateCheck {
                id: 1,
                checked_at: 100_000,
                outcome: "failed",
                message: Some("Network unavailable".into()),
            })
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn feed_recheck_failure_becomes_a_persistent_recoverable_state() {
        let root = temporary_root("feed-recheck-failure");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        assert!(state
            .record_update_found("0.0.46".into(), None, None, 100_000)
            .unwrap());

        state
            .record_install_failure("Could not confirm the signed update".into())
            .unwrap();
        let status = state.snapshot().unwrap();
        assert_eq!(status.state, "error");
        assert!(!status.surface_visible);
        assert!(status.can_check);
        assert!(status.can_dismiss);
        assert!(!status.can_install);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn install_marker_failure_does_not_strand_the_downloading_state() {
        let root = temporary_root("install-marker-failure");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        prepare(&state, "0.0.46", 100_000);
        fs::create_dir(root.join(UPDATE_RECOVERY_FILE)).unwrap();

        assert!(state
            .begin_install("0.0.46", "2026-07-29T12:34:56Z".into())
            .is_err());
        let status = state.snapshot().unwrap();
        assert_eq!(status.state, "error");
        assert!(!status.surface_visible);
        assert!(status.can_check);
        assert!(status.can_dismiss);
        assert!(!status.can_install);
        assert_eq!(
            status.message,
            "Could not finish preparing the update. Try again."
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn pending_attempt_becomes_recovery_until_the_new_version_boots() {
        let root = temporary_root("recovery");
        let first = DesktopUpdaterState::default();
        first.initialize(&root, "0.0.45").unwrap();
        prepare(&first, "0.0.46", 100_000);
        first
            .begin_install("0.0.46", "2026-07-29T12:34:56Z".into())
            .unwrap();

        let old_boot = DesktopUpdaterState::default();
        old_boot.initialize(&root, "0.0.45").unwrap();
        let recovery = old_boot.snapshot().unwrap();
        assert_eq!(recovery.state, "recovery");
        assert_eq!(recovery.recovery.unwrap().to_version, "0.0.46");
        assert!(!old_boot.should_automatically_check(200_000).unwrap());
        old_boot.dismiss().unwrap();
        assert!(!old_boot.should_automatically_check(200_001).unwrap());
        assert!(read_update_attempt(&root.join(UPDATE_RECOVERY_FILE))
            .unwrap()
            .is_some());

        let new_boot = DesktopUpdaterState::default();
        new_boot.initialize(&root, "0.0.46").unwrap();
        assert_eq!(new_boot.snapshot().unwrap().state, "idle");
        // The new version started, so its pending marker no longer holds
        // back automatic updates while the boot proves itself healthy.
        assert!(new_boot.should_automatically_check(200_000).unwrap());
        assert!(read_update_attempt(&root.join(UPDATE_RECOVERY_FILE))
            .unwrap()
            .is_some());
        new_boot.mark_healthy_boot().unwrap();
        assert!(read_update_attempt(&root.join(UPDATE_RECOVERY_FILE))
            .unwrap()
            .is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn install_failure_after_the_marker_shows_recovery() {
        let root = temporary_root("partial-install");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.46").unwrap();

        // Before the marker is written, the app's own update control reports it.
        assert!(!state
            .record_partial_install_failure("Could not install the update. Try again.".into())
            .unwrap());
        let ordinary = state.snapshot().unwrap();
        assert_eq!(ordinary.state, "error");
        assert!(!ordinary.surface_visible);

        // After it, part of the app may be replaced: recover with the disk image.
        prepare(&state, "0.0.47", 100_000);
        state
            .begin_install("0.0.47", "2026-07-29T12:34:56Z".into())
            .unwrap();
        assert!(state
            .record_partial_install_failure("Could not install the update. Try again.".into())
            .unwrap());
        let partial = state.snapshot().unwrap();
        assert_eq!(partial.state, "error");
        assert!(partial.surface_visible);
        assert_eq!(partial.manual_download_url, versioned_dmg_url("0.0.46"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn older_launch_recovers_the_version_recorded_before_the_attempt() {
        let root = temporary_root("recorded-recovery");
        let first = DesktopUpdaterState::default();
        first.initialize(&root, "0.0.46").unwrap();
        prepare(&first, "0.0.47", 100_000);
        first
            .begin_install("0.0.47", "2026-07-29T12:34:56Z".into())
            .unwrap();

        let older_boot = DesktopUpdaterState::default();
        older_boot.initialize(&root, "0.0.45").unwrap();
        let recovery = older_boot.snapshot().unwrap();
        assert_eq!(recovery.state, "recovery");
        assert_eq!(recovery.manual_download_url, versioned_dmg_url("0.0.46"));
        assert_eq!(recovery.recovery.unwrap().from_version, "0.0.46");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn recovery_context_survives_every_check_again_result() {
        let root = temporary_root("recovery-recheck");
        let first = DesktopUpdaterState::default();
        first.initialize(&root, "0.0.46").unwrap();
        prepare(&first, "0.0.47", 100_000);
        first
            .begin_install("0.0.47", "2026-07-29T12:34:56Z".into())
            .unwrap();

        let old_boot = DesktopUpdaterState::default();
        old_boot.initialize(&root, "0.0.45").unwrap();
        old_boot.begin_check().unwrap();
        assert_eq!(
            old_boot.snapshot().unwrap().recovery.unwrap().from_version,
            "0.0.46"
        );
        old_boot.record_no_update(200_000).unwrap();
        let no_update = old_boot.snapshot().unwrap();
        assert_eq!(no_update.state, "recovery");
        assert!(no_update.surface_visible);
        assert_eq!(no_update.manual_download_url, versioned_dmg_url("0.0.46"));
        assert_eq!(no_update.recovery.unwrap().to_version, "0.0.47");

        old_boot.begin_check().unwrap();
        old_boot
            .record_check_failure(200_100, "Network unavailable".into())
            .unwrap();
        let failed = old_boot.snapshot().unwrap();
        assert_eq!(failed.state, "error");
        assert!(failed.surface_visible);
        assert_eq!(failed.manual_download_url, versioned_dmg_url("0.0.46"));
        assert_eq!(failed.recovery.unwrap().to_version, "0.0.47");

        old_boot.begin_check().unwrap();
        assert!(old_boot
            .record_update_found("0.0.47".into(), None, None, 200_200)
            .unwrap());
        let found = old_boot.snapshot().unwrap();
        assert_eq!(found.state, "downloading");
        assert_eq!(found.manual_download_url, versioned_dmg_url("0.0.46"));
        assert_eq!(found.recovery.unwrap().to_version, "0.0.47");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn recovery_marker_cannot_redirect_the_manual_download() {
        let root = temporary_root("recovery-url-validation");
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join(UPDATE_RECOVERY_FILE),
            br#"{
  "fromVersion": "0.0.46",
  "toVersion": "0.0.47",
  "previousDmgUrl": "https://example.com/worktable.dmg",
  "attemptedAt": "2026-07-29T12:34:56Z"
}"#,
        )
        .unwrap();

        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        let status = state.snapshot().unwrap();
        assert_eq!(status.state, "idle");
        assert_eq!(status.manual_download_url, versioned_dmg_url("0.0.45"));
        assert!(fs::read_dir(&root).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("desktop-update-recovery.corrupt-")
        }));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn newer_manual_install_completes_an_older_recovery_target() {
        let root = temporary_root("newer-recovery");
        let first = DesktopUpdaterState::default();
        first.initialize(&root, "0.0.45").unwrap();
        prepare(&first, "0.0.46", 100_000);
        first
            .begin_install("0.0.46", "2026-07-29T12:34:56Z".into())
            .unwrap();

        let newer_boot = DesktopUpdaterState::default();
        newer_boot.initialize(&root, "0.0.47").unwrap();
        assert_eq!(newer_boot.snapshot().unwrap().state, "idle");
        newer_boot.mark_healthy_boot().unwrap();
        assert!(read_update_attempt(&root.join(UPDATE_RECOVERY_FILE))
            .unwrap()
            .is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn updater_state_never_contains_workspace_or_connection_material() {
        let root = temporary_root("scope");
        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        state
            .record_update_found(
                "0.0.46".into(),
                Some("Signed Desktop update".into()),
                Some("2026-07-29T00:00:00Z".into()),
                100_000,
            )
            .unwrap();
        state
            .record_prepared("0.0.46", b"signed archive", true)
            .unwrap();
        state
            .begin_install("0.0.46", "2026-07-29T12:34:56Z".into())
            .unwrap();
        let raw = fs::read_to_string(root.join(UPDATE_RECOVERY_FILE)).unwrap();
        assert!(!raw.contains("workspace"));
        assert!(!raw.contains("connection"));
        assert!(!raw.contains("token"));
        assert!(raw.contains("worktable-desktop-darwin-arm64.dmg"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn manual_dmg_recovery_url_is_immutable_and_versioned() {
        assert_eq!(
            versioned_dmg_url("0.0.45"),
            "https://worktable.dev/releases/v0.0.45/worktable-desktop-darwin-arm64.dmg"
        );
    }

    #[test]
    fn malformed_machine_state_is_preserved_without_blocking_startup() {
        let root = temporary_root("malformed");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(UPDATE_STATE_FILE), b"{not-json").unwrap();
        fs::write(root.join(UPDATE_RECOVERY_FILE), b"{not-json").unwrap();

        let state = DesktopUpdaterState::default();
        state.initialize(&root, "0.0.45").unwrap();
        assert_eq!(state.snapshot().unwrap().state, "idle");
        assert!(state.should_automatically_check(100_000).unwrap());
        let quarantined = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(quarantined.len(), 2);
        assert!(quarantined
            .iter()
            .any(|name| name.starts_with("desktop-updater-state.corrupt-")));
        assert!(quarantined
            .iter()
            .any(|name| name.starts_with("desktop-update-recovery.corrupt-")));
        let _ = fs::remove_dir_all(root);
    }
}

export {
  ensureInstallIdentity,
  getInstallIdentityPath,
  type InstallIdentity,
} from "./local-identity.ts"
export {
  classifyWorkspaceTarget,
  ensureWorkspaceManifest,
  getSpacesDir,
  getVersionsDir,
  getWorkspaceManifestPath,
  getWorkspaceRoot,
  isWorkspaceManifest,
  inspectWorkspaceTarget,
  prepareWorkspaceTarget,
  WorkspaceAdoptionError,
  WorkspacePreparationError,
  type MigrationHandoffResult,
  type PreparedWorkspace,
  validateStagingHandoff,
  type WorkspaceClassification,
  type WorkspaceInspection,
  type WorkspaceManifest,
  type WorkspaceMode,
  type WorkspacePreparationErrorCode,
  type WorkspacePreparationIntent,
  type WorkspaceProvenance,
  type WorkspaceRejectReason,
  workspaceProvenanceMode,
} from "./workspace.ts"
export { ensureAppDir, getAppDir } from "./app-storage.ts"
export {
  LOCAL_HOST_SCHEMA_VERSION,
  LEGACY_LOCAL_RUNTIME_FILE,
  LOCAL_PROOF_HEADER,
  LOCAL_RUNTIME_DIRECTORY,
  LOCAL_WORKSPACES_FILE,
  UnsupportedLocalRuntimeSchemaError,
  UnsupportedLocalWorkspaceRegistrySchemaError,
  assertLocalWorkspaceReservationAvailable,
  clearLocalRuntime,
  createLocalRuntimeRecord,
  findLocalWorkspace,
  findLocalWorkspaceByPath,
  getLegacyLocalRuntimePath,
  getLocalRuntimeDirectory,
  getLocalRuntimePath,
  getLocalWorkspaceRegistryPath,
  inspectLocalRuntime,
  inspectLocalRuntimeDetailed,
  inspectLocalRuntimeLease,
  inspectLocalRuntimes,
  localClientHost,
  localHostsSharePortSpace,
  localHttpOrigin,
  localProcessAlive,
  localProcessIdentity,
  localRuntimeProcessAlive,
  localWorkspaceLinked,
  mirrorLocalRuntimeToLegacy,
  readLocalRuntime,
  readLocalRuntimeFiles,
  readLocalRuntimes,
  readLocalWorkspaceRegistry,
  rememberLocalWorkspace,
  writeLocalRuntime,
  writeLocalWorkspaceRegistry,
  type LocalRuntimeOwner,
  type LocalRuntimeEndpointState,
  type LocalRuntimeFile,
  type LocalRuntimeFileError,
  type LocalRuntimeInspection,
  type LocalRuntimeInspections,
  type LocalRuntimePublic,
  type LocalRuntimeRecord,
  type LocalWorkspaceEntry,
  type LocalWorkspaceRegistry,
} from "./local-host.ts"
export {
  VERSION,
  getExecutablePath,
  getReleaseDir,
  getReleaseInfo,
  type ReleaseInfo,
} from "./release-info.ts"
export {
  getUpdateStatusPath,
  readUpdateStatus,
  getEffectiveUpdateStatus,
  writeUpdateStatus,
  reconcileUpdateStatus,
  type UpdateState,
  type UpdateStatus,
} from "./update-runner.ts"
export {
  checkForUpdate,
  compareVersions,
  getCachedUpdateCheck,
  getUpdateChannel,
  isNewerVersion,
  isUpdateChannel,
  normalizeVersion,
  releaseTagForVersion,
  resolveUpdateTarget,
  setUpdateChannel,
  UPDATE_CHANNELS,
  updateCheckDisabled,
  updateCheckSupported,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateCheckStatus,
  type UpdateTarget,
} from "./update-check.ts"
export {
  REACHABLE_NETWORK_NOTICE,
  tlsTerminatedUpstream,
} from "./exposure-notice.ts"
export { starterWorkspaceReady } from "./seed.ts"
export {
  getStaticAssetsInfo,
  type StaticAssetsInfo,
  type StaticAssetsSource,
} from "./static-assets.ts"
export {
  createToken,
  finalizeAgentTokenRotation,
  finalizeAgentTokenRotations,
  hasActiveTokens,
  listTokens,
  revokeToken,
  type TokenMetadata,
} from "./token-store.ts"
export {
  currentAgentScopes,
  rotateAgentCredential,
} from "./agent-connection-store.ts"
export {
  hasOwnerPassword,
  setOwnerPassword,
  verifyOwnerPassword,
} from "./session-store.ts"
export {
  createPairingSession,
  formatPairingCode,
  PAIRING_TTL_MS,
  remoteMcpUrl,
  type PairingSessionView,
} from "./pairing-store.ts"
export { getServerSettings } from "./settings-store.ts"
export { configuredMcpSurface } from "./mcp/surface.ts"
export { currentWorktable } from "./worktable-handle.ts"
export { asHttpOrigin } from "./public-origin.ts"
export {
  createWorkspaceExport,
  importWorkspaceExport,
  writeWorkspaceExport,
  WORKSPACE_EXPORT_TYPE,
  WORKSPACE_EXPORT_VERSION,
  type WorkspaceExportBundle,
  type WorkspaceExportFile,
} from "./workspace-transfer.ts"
export {
  importWorkspaceExportV2,
  inspectWorkspaceExportV2,
  isWorkspaceExportV2,
  writeWorkspaceExportV2,
  WORKSPACE_EXPORT_V2_EXTENSION,
  WORKSPACE_EXPORT_V2_MEDIA_TYPE,
  WORKSPACE_EXPORT_V2_TYPE,
  WORKSPACE_EXPORT_V2_VERSION,
  type WorkspaceExportHistoryPolicy,
  type WorkspaceExportV2Inspection,
  type WorkspaceExportV2Manifest,
  type WorkspaceExportV2Result,
} from "./workspace-transfer-v2.ts"

export { teamsEnabled } from "./team-database.ts"
export { issueTeamPasswordReset, setTeamOperator } from "./team-recovery.ts"
export type { PreviewSandboxFailure } from "./preview-sandbox.ts"
export { runVisitorCommentCaptureCommand } from "./visitor-comment-backup.ts"
export { runShareLinksCaptureCommand } from "./worktable-store-backup.ts"
export { noteAgentRulesForSetup, OWNER_SETUP_KEY } from "./personal-setup.ts"

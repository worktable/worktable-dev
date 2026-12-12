import { countedByGateway, requestAnalyticsContext, withAnalyticsContext, shutdownAnalytics, type SaveAnalyticsContext } from "./analytics.ts";
import { finalizeRestoredSharingPolicy } from "./share-links-store.ts";
import { recoverTeamInitialization } from "./team-initialization.ts";
import { adoptInitialName } from "./team-cloud.ts";
import { resetTeamSpacePoliciesAfterContentReplacement, finalizePendingTeamSpacePolicyReset } from "./team-policy.ts";
import { serveTeamDirectory, TEAM_DIRECTORY_PATH } from "./team-directory.ts"
import { finalizeCommittedTeamSnapshotRestore } from "./workspace-snapshot-restore.ts"
import { apiErrorResponse } from "./api-error-response.ts"
import { verifyTeamSession } from "./team-session.ts"
import {
  canAccessSpace,
  canAccessWorktableThreads,
  assertCurrentTeamIdentity,
  teamMemberForIdentity,
  resolveTeamAgentCredential,
} from "./team-policy.ts"
import { teamsEnabled, currentTeamWorktable, runWithTeamRequestScope, teamSessionEpoch } from "./team-database.ts"
import { teamRouter } from "./routes/team.ts"
import { memberAccess } from "./team-access.ts"
import { teamAuthRouter } from "./routes/team-auth.ts"
import { closePreviewBrowsers } from "./document-preview-browser.ts"
import {
  fulfillPreviewFont,
  previewFontVersion,
  previewFontCss,
} from "./preview-fonts.ts"
import { requireWorkspaceContentEpoch } from "./workspace-content-epoch.ts"
import { retireWorkspaceDerivedFiles } from "./workspace-reset-files.ts"
import { removeLeftoverStagedFiles } from "./staged-file.ts"
import { finalizeWorkspaceClearJob } from "./workspace-clear-jobs.ts"
import { Hono } from "hono"
import {
  appChoicesRouter,
  cloudCallbackRouter,
  linkedRouter,
} from "./routes/linked.ts"
import { startLinkedRuntime } from "./linked-runtime.ts"
import { startGrokBotRuntime } from "./grok-bot-runtime.ts"
import { startMcpEventsRuntime } from "./mcp-events.ts"
import { startDerivedSweeps } from "./derived-sweep.ts"
import { startContentsBackground } from "./contents-background.ts"
import { startCloudTaskRuntime } from "./cloud-task-runtime.ts"
import { startAutoReplyNotices } from "./auto-reply.ts"
import { pendingList, savePendingList } from "./pending-list.ts"
import { saveThreadPlaces } from "./thread-places.ts"
import { saveSkillSeenMarks } from "./skill-notices.ts"
import { grokBotRouter } from "./routes/grok-bot.ts"
import { startWorkspaceBackupNotifier } from "./workspace-backup-notifier.ts"
import { startWorktableProfileReporter } from "./cloud-routed.ts"
import { startStorageAccounting } from "./storage-usage.ts"
import { startStorageLimits } from "./storage-limit.ts"
import {
  markBootMilestone,
  startBootPhase,
  timeBootTask,
} from "./boot-timing.ts"
import { cors } from "hono/cors"
import { compressApiResponse } from "./http-compression.ts"
import {
  serverTiming,
  timedMiddleware,
} from "./request-timing.ts"
import {
  noteServerActivity,
  startEventLoopLagSampler,
} from "./perf-diagnostics.ts"
import { debugLogging, logDocument, logError } from "./debug-log.ts"
import { advanceGenerationOnWrite, shareInFlightReads } from "./shared-reads.ts"
import {
  acceptsGzip,
  gzipAsync,
  isLocalBrowserRequest,
} from "./http-compression.ts"
import { injectDocumentOpening } from "./document-opening.ts"
import { readBootFacts, withBootFacts } from "./boot-facts.ts"
import { APP_SHELL_SECURITY_HEADERS, createAppShell } from "./app-shell.ts"
import { productFontAssets } from "./product-fonts.ts"
import { gzipSync } from "node:zlib"
import { existsSync, lstatSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { healthRouter } from "./routes/health.ts"
import { spacesRouter } from "./routes/spaces.ts"
import { sidebarRouter } from "./routes/sidebar.ts"
import { viewersRouter } from "./routes/viewers.ts";
import { docsRouter } from "./routes/docs.ts"
import { documentsRouter } from "./routes/documents.ts"
import { widgetsRouter } from "./routes/widgets.ts"
import { recordsRouter } from "./routes/records.ts"
import { visitorCommentsRouter } from "./routes/visitor-comments.ts"
import { annotationsRouter } from "./routes/annotations.ts"
import { threadsRouter } from "./routes/threads.ts"
import { searchRouter } from "./routes/search.ts"
import { recentRouter } from "./routes/recent.ts"
import { activityRouter, pendingRouter } from "./routes/activity.ts"
import { homeRouter } from "./routes/home.ts";
import { libraryRouter } from "./routes/library.ts"
import { tokensRouter } from "./routes/tokens.ts"
import { wellKnownRouter } from "./routes/well-known.ts"
import { mcpRouter } from "./routes/mcp.ts"
import { routeLocateRouter } from "./routes/route-locate.ts"
import { routeAutoReplyRouter } from "./routes/route-auto-reply.ts"
import { pairingRouter } from "./routes/pairing.ts"
import { agentConnectionsRouter } from "./routes/agent-connections.ts"
import { sharesRouter } from "./routes/shares.ts"
import { publicSharesRouter } from "./routes/public-shares.ts"
import { flushShareLinkUse, refreshShareLinkGrantProofs, sweepRevokedShareLinks } from "./share-links-store.ts"
import { sweepShareViews } from "./share-views.ts"
import { sweepVisitorComments, closeVisitorCommentStores, prepareVisitorCommentStore } from "./visitor-comment-store.ts"
import { notifyRetainedVisitorComments } from "./visitor-comment-access.ts"
import { settleShareLinkReconciles } from "./share-links-lifecycle.ts"
import { startV1ShareLinkDrain } from "./share-links-drain.ts"
import { publicInvitationsRouter } from "./routes/public-invitations.ts"
import { connectRouter } from "./routes/connect.ts"
import { workspaceRouter } from "./routes/workspace.ts"
import { operatorRouter } from "./routes/operator.ts"
import { systemRouter } from "./routes/system.ts"
import { integrationsRouter } from "./routes/integrations.ts"
import { authSessionRouter } from "./routes/auth-session.ts"
import { profileRouter } from "./routes/profile.ts"
import { diagnosticsRouter } from "./routes/diagnostics.ts"
import {
  authRequired,
  implicitLoopbackRequestAllowed,
  sameOriginRequestAllowed,
  ownerIdentity,
  publicOriginConfigured,
  publicSurfaceAuthRequired,
  trustedLocalIdentity,
  verifyRealtimeCredential,
  wsAuthRequired,
} from "./auth.ts"
import { gatewayAdmits, hostedAgentBase, isHosted } from "./hosted.ts"
import { notePlanStorage } from "./hosted-billing.ts"
import { rememberPeer } from "./request-source.ts"
import { warmAuthServerCaches } from "./oauth-jwt.ts"
import { verifyRawCookieHeader, hasOwnerPasswordSync } from "./session-store.ts"
import {
  hasScope,
  listTokens,
  tokenIdFromToken,
  tokenStorePath,
  type TokenIdentity,
} from "./token-store.ts"
import {
  REACHABLE_NETWORK_NOTICE,
  tlsTerminatedUpstream,
} from "./exposure-notice.ts";
import { WorkspaceWatcher, type WatcherEvent } from "./watcher.ts";
import { startSearchWarmup } from "./search-index.ts";
import { keepSearchIndexOnDisk } from "./search-store.ts";
import {
  resetSourceKindRecords,
  scheduleSourceKindRecords,
  workspaceSpaceIds,
} from "./source-kind-records.ts";
import { DocumentFilesystemCoordinator } from "./document-filesystem-coordinator.ts";
import { docAliasesRouter } from "./routes/doc-aliases.ts";
import { docAliasReservationError } from "./doc-aliases.ts";
import { retireLintAnnotations } from "./lint-retirement.ts";
import { runLifetimeSweep } from "./document-lifetime.ts";
import { recordIndex, recordIndexEnabled } from "./record-index.ts";
import { THREADS_SCOPE, wsManager } from "./ws.ts";
import { yjsManager } from "./yjs-manager.ts";
import {
  assignMissingSpaceColors,
  docStat,
  getDocCollaborationCacheEpoch,
  listSpaces } from "./store.ts";
import { syncExternalDocChange } from "./external-doc-sync.ts"
import { recordExternalWidgetChange } from "./widget-version-store.ts";
import { getWidgetPath, withWidgetWriteLock } from "./widget-store.ts";
import { withVersionKeyLock } from "./version-store.ts";
import {
  htmlDocumentSourceExistsV2,
  usesHtmlDocumentStorageV2,
} from "./html-document-storage-v2.ts";
import { seedStarterWorkspace } from "./seed.ts";
import { observeActivityForSetup } from "./personal-setup.ts";
import { ensureInstallIdentity } from "./local-identity.ts";
import { reconcileUpdateStatus } from "./update-runner.ts";
import {
  startBackgroundUpdateCheckScheduler,
  updateCheckDisabled,
  updateCheckSupported,
} from "./update-check.ts"
import { VERSION } from "./release-info.ts"
import {
  createStaticFileResponse,
  getStaticAssetsInfo,
  indexStaticAssets,
  servedBuildId,
} from "./static-assets.ts"
import {
  ensureWorkspaceManifest,
  getWorkspaceRoot,
  WorkspaceAdoptionError,
} from "./workspace.ts"
import {
  setWorkspaceStorageUpgradeState,
  upgradeWorkspaceBeforeStartup,
} from "./workspace-storage-upgrade.ts"
import {
  runRetentionSweep,
  workspaceHasVersionHistory,
} from "./version-retention.ts"
import { runDeletedItemsInBackground } from "./deleted-items.ts"
import { setDeletedItemsRunner } from "./deleted-item-events.ts"
import { settleRetentionPolicy } from "./settings-store.ts"
import { readLocalWorkspaceRegistry } from "./local-host.ts"
import {
  drainWorkspaceChanges,
  notifyWorkspaceChangeAndWait,
  notifyWorkspaceChangeAndWaitOrThrow,
  onWorkspaceChange,
} from "./workspace-events.ts";
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts";
import { runServerMaintenance } from "./server-maintenance.ts";
import { declareServerStart } from "./thread-delivery-store.ts";
import {
  discardExternalFileChanges,
  flushExternalFileChanges,
  noteExternalFileChange,
  setExternalFileChangeTracker,
} from "./file-change-recorder.ts";
import { setLinkRewriteTracker } from "./link-rewrite.ts";
import { beginPreparedWorkspaceReplacement } from "./workspace-replacement.ts";
import {
  calculateLocalWorkspaceContentCheckpoints,
  calculateWorkspaceContentCheckpoint,
} from "./workspace-transfer-v2.ts";
import {
  setWorkspaceReplacementExecutor,
  isWorkspaceReplacementScheduled,
  waitForActiveWorkspaceExports,
} from "./workspace-replacement-coordinator.ts";
import {
  setWorkspaceExportFlush,
  setWorkspaceExportSnapshot,
} from "./workspace-export-coordinator.ts";
import {
  acknowledgeWorkspaceReplacementResets,
  recoverInterruptedWorkspaceReplacements,
} from "./workspace-replacement-recovery.ts";
import {
  reconcileRecoveredDocumentLifecycles,
  recoverInterruptedDocumentLifecycles,
} from "./document-lifecycle-journal.ts"
import {
  discoverDocumentDataV2LifecycleRecovery,
  reconcileDocumentDataV2LifecycleRecovery,
} from "./document-data-lifecycle-v2.ts"
import {
  discoverDocumentCreateRecoveryV2,
  reconcileDocumentCreateRecoveryV2,
} from "./document-create-recovery-v2.ts"
import {
  admitWorkspaceRequest,
  classifyWorkspaceRequest,
  waitForWorkspaceAdmission,
  WRITE_ADMISSION_WAIT_MS,
  stopWorkspaceMutationsAndDrain,
  isWorkspaceRequestAdmissionOpen,

  resumeWorkspaceRequestAdmission,
  runWorkspaceRequestAdmissionHookForTests,
  stopWorkspaceRequestAdmissionAndDrain,
} from "./workspace-request-lifecycle.ts";
import {
  beginWorkspaceStartup,
  runWorkspaceStartupRecovery,
  clearWorkspaceRecoveryRequirement,
  onWorkspaceRecoveryRequired,
  requireWorkspaceRecovery,
  workspaceRecoveryRequired,
} from "./workspace-safety.ts"
import { startWorkspaceTransferMaintenance } from "./workspace-transfer-jobs.ts";
import {
  disableAuthorizedOperatorRequestTimeout,
  initializeLocalOperatorToken,
  isAuthorizedLocalOperatorRequest,
} from "./operator-export.ts";
import { runAsActivityActor, setActivityObserver } from "./activity-log.ts";
import { fileLinksRouter } from "./routes/file-links.ts";

// ============================================================
// App setup
// ============================================================

// Each person's Getting Started list completes from activity as it happens.
setActivityObserver(observeActivityForSetup);

const app = new Hono();

// Every request sees one view of team state, resolved on first use.
app.use("*", (c, next) => runWithTeamRequestScope(next));

// CORS split.
//
// Default: a wildcard, no-credentials CORS for everything — byte-for-byte
// today's behavior. The /mcp router mounts its own origin:"*" no-creds CORS
// (untouched here; browsers never speak MCP).
//
// When exposed (non-loopback bind or configured public origin), the browser's
// REST/auth calls must send the session cookie, which requires
// `credentials:true` and a REFLECTED origin (the wildcard "*" is illegal with
// credentials). The reflector is a strict SAME-ORIGIN allowlist, NOT an open
// identity reflector: the request Origin is reflected only when its host equals
// the public request host, else denied. Because the real client is same-origin,
// denying cross-origin is correct.
const sameOriginCredentialedCors = cors({
  origin: (origin, c) => {
    return origin && sameOriginRequestAllowed(c.req.raw) ? origin : undefined;
  },
  credentials: true,
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization", "X-Worktable-Content-Epoch"],
});

const wildcardCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: [
    "Content-Type",
    "Authorization",
    "mcp-session-id",
    "Last-Event-ID",
    "mcp-protocol-version",
    "mcp-method",
    "mcp-name",
  ],
  exposeHeaders: ["mcp-session-id", "mcp-protocol-version"],
});

// One CORS per request, never two (a second would overwrite the first's
// Access-Control-Allow-Origin). For the cookie surfaces (/api/*, /auth/*) use
// same-origin CORS for ambient local / cookie access; explicit bearer clients
// retain cross-origin access, subject to credential and scope verification. The /mcp router's own CORS
// is mounted on the router and is unaffected.
function isCookieSurface(pathname: string): boolean {
  // /api/mcp is the hosted MCP mount — a bearer surface with no cookie
  // path. It must keep the wildcard MCP CORS (exact /mcp parity): the
  // credentialed same-origin policy would deny cross-origin MCP clients
  // and drop the mcp-* headers.
  if (pathname === "/api/mcp" || pathname.startsWith("/api/mcp/")) {
    return false;
  }
  return pathname.startsWith("/api/") || pathname.startsWith("/auth/");
}

// Server-Timing, route latency and slow-request logging. Registered first so
// CORS preflights are counted, and before compression so the header and total
// include it.
app.use("*", serverTiming);

app.use("*", async (c, next) => {
  const bearerPreflight = c.req.method === "OPTIONS" &&
    c.req.header("Access-Control-Request-Headers")?.toLowerCase().split(",").some((header) => header.trim() === "authorization");
  if (isCookieSurface(new URL(c.req.url).pathname) &&
      (publicSurfaceAuthRequired() || (!c.req.header("Authorization") && !bearerPreflight))) {
    return sameOriginCredentialedCors(c, next);
  }
  return wildcardCors(c, next);
});
app.use("/api/*", compressApiResponse);
app.use("*", advanceGenerationOnWrite);

// Report the web build this server serves, so a tab still running an older
// build loads the new one at its next navigation (apps/web build-version.ts).
app.use("/api/*", async (c, next) => {
  await next();
  const build = servedBuildId();
  if (!build) return;
  try {
    c.res.headers.set("X-Worktable-Build", build);
  } catch {
    // A response with immutable headers keeps its own.
  }
});

// A replacement closes this gate before stopping the listener. Every admitted
// workspace mutation is held until its complete route lifecycle settles, so a
// handler that already passed authorization cannot write into the new root.
app.use("*", async (c, next) => {
  const pathname = new URL(c.req.url).pathname;
  const kind = classifyWorkspaceRequest(c.req.method, pathname, teamsEnabled);
  if (!kind) return next();
  let release = admitWorkspaceRequest(kind);
  // A backup capture pauses writes briefly; wait it out instead of failing.
  if (!release && (await waitForWorkspaceAdmission(kind, WRITE_ADMISSION_WAIT_MS)))
    release = admitWorkspaceRequest(kind);
  if (!release) {
    return c.json(
      {
        error: "Workspace replacement is in progress",
        code: "WORKSPACE_REPLACING",
      },
      503,
      { "Retry-After": "1" }
    );
  }
  try {
    await runWorkspaceRequestAdmissionHookForTests({
      method: c.req.method,
      pathname,
    });
    return await next();
  } finally {
    release();
  }
});

// Gateway admission (hosted only). A tenant's sprite URL is public, so without
// this a valid bearer could reach the instance DIRECTLY and skip the cloud
// gateway — which is also how a past-due tenant would evade billing
// enforcement. Runs BEFORE any route: admission first, identity second (both
// must hold). No-op for local/self-hosted installs. See hosted.ts.
app.use("*", async (c, next) => {
  if (isAuthorizedLocalOperatorRequest(c.req.raw)) return next();
  if (!gatewayAdmits(c.req.raw)) {
    return c.json({ error: "Forbidden", code: "GATEWAY_REQUIRED" }, 403);
  }
  notePlanStorage(c.req.raw);
  return next();
});

// Error handler. Routes answer expected errors themselves; anything that
// reaches here gets a generic message and an id that is also logged.
app.onError(apiErrorResponse);

// Every REST request resolves to an identity (implicit owner for bare
// local requests; presented bearers must verify). Handlers can read it
// via c.get("identity"); browser sessions tighten this later.
//
// /api/mcp is mounted BEFORE this middleware so it keeps exact parity
// with /mcp (bearer-only via requireIdentity, no cookie path). It exists
// because the hosted proxy (Fly Sprites) reserves the literal /mcp path
// for its own MCP feature and swallows every non-POST method on it —
// hosted deployments point WORKTABLE_RESOURCE_URL here instead.
app.route("/api/mcp", mcpRouter);
// Cloud keeping an agent's Auto-reply subscribed: the gateway's secret alone
// (routes/route-auto-reply.ts). Mounted first, so locate's credential check,
// which covers all of /api/route, never sees it.
app.route("/api/route", routeAutoReplyRouter);
// Locating ids for a router takes the credentials /api/mcp takes, so it
// mounts beside it (routes/route-locate.ts).
app.route("/api/route", routeLocateRouter);
// Pairing also mounts BEFORE the /api/* identity middleware: its redeem and
// progress routes are authenticated by the pairing code alone (the remote
// agent machine has no cookie or bearer yet), while its owner routes mount
// their own tokens-style gate stack internally.
// Pairing connects an agent with a credential this Worktable issues. On Cloud
// the gateway routes that credential to this workspace through its agent
// address (/w/<id>/…), and this workspace's agent list inventories and revokes
// it. A gateway that does not send the agent address cannot route it, so
// pairing stays closed behind such a gateway.
app.use("/api/pairing/*", async (c, next) => {
  if (isHosted() && !hostedAgentBase(c.req.raw)) {
    return c.json(
      {
        error: "Pairing is not available on this Worktable Cloud yet. Connect your agent with a sign-in.",
        code: "HOSTED_DISABLED",
      },
      403
    );
  }
  return next();
});
app.route("/api/pairing", pairingRouter);
// Token management owns its complete gate stack, including the hosted-mode
// prohibition. Mount it before the general REST identity middleware so a bare
// hosted request receives the same truthful HOSTED_DISABLED response as an
// already-authenticated one. Local/self-hosted requests still resolve through
// the router's trustedLocalIdentity → mint-auth → scope chain.
app.route("/api/tokens", tokensRouter);
app.route("/api/agent-connections", agentConnectionsRouter);
app.route("/api/linked", cloudCallbackRouter);
// File links for agents carry their own credential, a one-time or
// short-lived token, so they mount before the general REST identity
// middleware; each runs as whoever made the link.
app.route("/api/file-links", fileLinksRouter);
// Public immutable application assets only; this map cannot read workspace files.
let previewFontStyles:
  | { version: string; css: string; gzip: Buffer }
  | undefined
app.get("/worktable-preview/fonts.css", (c) => {
  const version = previewFontVersion();
  const etag = `W/"${version}"`;
  const headers = {
    "Content-Type": "text/css; charset=utf-8",
    "Cache-Control": "public, max-age=0, must-revalidate",
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (c.req.header("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  if (previewFontStyles?.version !== version) {
    const css = previewFontCss("/worktable-preview");
    previewFontStyles = { version, css, gzip: gzipSync(css) };
  }
  const compressed = acceptsGzip(c.req.header("Accept-Encoding") ?? "")
  return new Response(
    compressed ? new Uint8Array(previewFontStyles.gzip) : previewFontStyles.css,
    {
      headers: {
        ...headers,
        ...(compressed ? { "Content-Encoding": "gzip" } : {}),
      },
    }
  )
})
app.get("/worktable-preview/fonts/*", async (c) => {
  const version = c.req.query("v");
  const currentVersion = previewFontVersion();
  if (version && version !== currentVersion) return c.notFound();
  const bytes = await fulfillPreviewFont(
    c.req.path.replace("/worktable-preview", "")
  )
  if (!bytes) return c.notFound()
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": c.req.path.endsWith(".woff") ? "font/woff" : "font/woff2",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": version
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600",
      ETag: `"${currentVersion}"`,
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
});

app.use("/api/*", timedMiddleware("auth", trustedLocalIdentity()));
app.use("/api/*", async (c, next) => withAnalyticsContext(requestAnalyticsContext(c.req.raw, c.get("identity")), next));
app.use("/api/*", (c, next) =>
  runAsActivityActor(c.get("identity")?.principal, next)
);
app.use("/api/*", async (c, next) => {
  await next()
  const identity = c.get("identity")
  const member = identity?.team ? teamMemberForIdentity(identity) : null
  const team = member ? currentTeamWorktable() : null
  // A stored response would replay an old header later, so only responses
  // that are never reused carry the member's current access.
  const cacheControl = c.res.headers.get("Cache-Control") ?? ""
  const storable =
    /\bimmutable\b/.test(cacheControl) ||
    /\bmax-age=(?!0\b)\d+/.test(cacheControl)
  const access = member && team && !storable ? memberAccess(member.id) : null
  if (member && team && access) {
    c.header(
      "X-Worktable-Team",
      JSON.stringify({
        worktableId: team.id,
        memberId: member.id,
        policyRevision: team.policyRevision,
        access: access.fingerprint,
      })
    )
    const vary = new Set(
      (c.res.headers.get("Vary") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
    )
    for (const header of ["Cookie", "Authorization", "X-Worktable-Member"])
      vary.add(header)
    c.header("Vary", [...vary].join(", "))
  }
})
app.use("/api/*", requireWorkspaceContentEpoch)
app.use("/api/*", shareInFlightReads)

// Auth/session routes are mounted OUTSIDE the /api/* identity middleware so
// login and status work unauthenticated (the login page must be reachable with
// no cookie). The SPA fallback already serves /login.
app.route("/auth/team", teamAuthRouter);
app.route("/auth", authSessionRouter);

// Routes
app.route("/health", healthRouter);
app.route("/internal/operator", operatorRouter);
app.route("/public/share", publicSharesRouter);
app.route("/public/invitation", publicInvitationsRouter);
app.route("/api/workspace", workspaceRouter);
app.route("/api/grok-bot", grokBotRouter);
app.route("/api/profile", profileRouter);
app.route("/api/team", teamRouter);
app.route("/api/diagnostics", diagnosticsRouter);
app.route("/api/system", systemRouter);
app.route("/api/shares", sharesRouter);
app.route("/api/linked", linkedRouter);
app.route("/api/app-choices", appChoicesRouter);
app.route("/api/sidebar", sidebarRouter);
app.route("/api/viewers", viewersRouter);
app.route("/api/spaces", spacesRouter);
app.route("/api/spaces/:spaceId/documents", documentsRouter);
app.route("/api/spaces/:spaceId/docs", docsRouter);
app.route("/api/spaces/:spaceId/doc-aliases", docAliasesRouter);
app.route("/api/spaces/:spaceId/widgets", widgetsRouter);
app.route("/api/spaces/:spaceId/records", recordsRouter);
app.route("/api/spaces/:spaceId/annotations", annotationsRouter);
app.route("/api/spaces/:spaceId/visitor-comments", visitorCommentsRouter);
app.route("/api/spaces/:spaceId/threads", threadsRouter);
app.route("/api/threads", threadsRouter);
app.route("/api/search", searchRouter);
app.route("/api/recent", recentRouter);
app.route("/api/activity", activityRouter);
app.route("/api/pending", pendingRouter);
app.route("/api/home", homeRouter);
app.route("/api/library", libraryRouter);
app.route("/.well-known", wellKnownRouter);
app.route("/mcp", mcpRouter);
// Version-matched, secret-free provider integration packages. Mounted before
// the SPA fallback and intentionally outside owner authentication so a client
// can download its connection runtime before it has a credential.
app.route("/", integrationsRouter);
// Remote-agent connector assets. Root-mounted (not /api) so the Settings
// one-liner stays short; registered before the static/SPA fallback so the
// paths always resolve to the connector, never the web shell.
// The connector script (/connect.sh, /connect.mjs) belongs to the same
// local/self-hosted pairing flow closed above — a hosted user connects an
// agent with OAuth, not by piping a script that redeems a pairing code.
app.use("/connect.*", async (c, next) => {
  if (isHosted()) {
    return c.json(
      {
        error: "The connector script is not available on Worktable Cloud; connect your agent with OAuth.",
        code: "HOSTED_DISABLED",
      },
      403
    );
  }
  return next();
});
app.route("/", connectRouter);

// Keep removed or unknown API endpoints from falling through to the SPA shell.
app.all("/api/*", (c) => c.json({ error: "Not found", code: "NOT_FOUND" }, 404));

// ============================================================
// Static file serving (production)
// ============================================================

const STATIC_ASSETS = getStaticAssetsInfo();
const HAS_STATIC = Boolean(STATIC_ASSETS.staticDir && STATIC_ASSETS.shellPath);

const SERVICE_WORKER_CLEANUP = `self.addEventListener("install",(event)=>{self.skipWaiting();});
self.addEventListener("activate",(event)=>{event.waitUntil((async()=>{try{const keys=await caches.keys();await Promise.all(keys.map((key)=>caches.delete(key)));}catch{}try{await self.registration.unregister();}catch{}try{const clients=await self.clients.matchAll({type:"window",includeUncontrolled:true});for(const client of clients){client.navigate(client.url);}}catch{}})());});`;

const REGISTER_SW_CLEANUP = `if("serviceWorker" in navigator){window.addEventListener("load",()=>{navigator.serviceWorker.register("/sw.js",{scope:"/"}).catch(()=>{});navigator.serviceWorker.getRegistrations().then((registrations)=>registrations.forEach((registration)=>registration.unregister())).catch(()=>{});if(window.caches){caches.keys().then((keys)=>Promise.all(keys.map((key)=>caches.delete(key)))).catch(()=>{});}});}`;

if (HAS_STATIC) {
  const staticDir = STATIC_ASSETS.staticDir!;
  const staticFile = (requestPath: string, request: Request, headers?: HeadersInit) =>
    createStaticFileResponse(staticDir, requestPath, headers, request) ??
    new Response("Not found", { status: 404 });

  // Serve static assets (js, css, images, fonts) with their build-time compression
  indexStaticAssets(staticDir);
  app.get("/assets/*", (c) => staticFile(c.req.path, c.req.raw));

  // Worktable no longer ships a service worker. Browsers that installed one
  // keep checking /sw.js; this one clears its caches and unregisters. Keep it
  // through the second release without the worker, then delete these routes.
  // Never let /sw.js fall through to the HTML shell: browsers reject it as a
  // service worker, and stale clients can keep serving broken cached bundles.
  app.get("/sw.js", (c) =>
    c.text(SERVICE_WORKER_CLEANUP, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    })
  )
  app.get("/workbox-*.js", (c) => c.text("", 404))
  app.get("/registerSW.js", (c) =>
    c.text(REGISTER_SW_CLEANUP, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    })
  )
  app.get("/manifest.webmanifest", (c) =>
    staticFile(c.req.path, c.req.raw, {
      "Content-Type": "application/manifest+json",
    })
  )
  app.get("/favicon.ico", (c) => staticFile(c.req.path, c.req.raw))
  app.get("/favicon.svg", (c) => staticFile(c.req.path, c.req.raw))
  app.get("/apple-touch-icon-180x180.png", (c) =>
    staticFile(c.req.path, c.req.raw)
  )
  app.get("/pwa-64x64.png", (c) => staticFile(c.req.path, c.req.raw))
  app.get("/pwa-192x192.png", (c) => staticFile(c.req.path, c.req.raw))
  app.get("/pwa-512x512.png", (c) => staticFile(c.req.path, c.req.raw))
  app.get("/maskable-icon-512x512.png", (c) =>
    staticFile(c.req.path, c.req.raw)
  )
  app.get("/robots.txt", (c) => staticFile(c.req.path, c.req.raw))
  // Agent platform logos shown in Settings and onboarding.
  app.get("/agent-logos/*", (c) => staticFile(c.req.path, c.req.raw));

  // SPA fallback: any non-API, non-WS route serves the shell HTML, with that
  // route's preloads. TanStack Start uses _shell.html; older builds index.html.
  // A signed-in navigation's shell also carries the facts the first render
  // needs, and an opening document's preview; such a page is per request and
  // never stored. Anyone else gets the shared, revalidated shell.
  const shell = createAppShell(staticDir, STATIC_ASSETS.shellPath!, () =>
    productFontAssets().length ? previewFontVersion() : null
  );

  app.get("*", async (c) => {
    const pathname = new URL(c.req.url).pathname;
    const html = shell.html(pathname);
    // Workspace facts in the page are reads: a replacement serves the plain
    // shell, and the app loads them once the new workspace is open.
    const release = admitWorkspaceRequest("read");
    let opening: string | null = null;
    let facts: Awaited<ReturnType<typeof readBootFacts>> = null;
    if (release) {
      try {
        [opening, facts] = await Promise.all([
          injectDocumentOpening(c.req.raw, html, shell.documentPreloads()),
          readBootFacts(c.req.raw, html, servedBuildId()),
        ]);
      } finally {
        release();
      }
    }
    const page = facts ? withBootFacts(opening ?? html, facts) : opening;
    if (page) {
      const compressed =
        acceptsGzip(c.req.header("Accept-Encoding") ?? "") &&
        !isLocalBrowserRequest(c.req.raw);
      return countedByGateway(new Response(compressed ? await gzipAsync(page) : page, {
        headers: {
          ...APP_SHELL_SECURITY_HEADERS,
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          Vary: "Cookie, Authorization, Accept-Encoding",
          ...(compressed ? { "Content-Encoding": "gzip" } : {}),
        },
      }));
    }
    return countedByGateway(shell.response(pathname, c.req.raw));
  });

}

// ============================================================
// WS data type
// ============================================================

interface WsData {
  identity?: TokenIdentity;
  canAccess?: (spaceId?: string, edit?: boolean) => boolean;
  canAccessWorktableThreads?: () => boolean;
  actorId?: string;
  actorName?: string;
  localTokenId?: string;
  /** The token's scopes at the handshake, which fixed this socket's reads. */
  localTokenScopes?: string;
  credentialRevoked?: boolean;
  /** The socket's access, decided once at open; the credential sweep revokes it after a policy change. */
  frameAccessDenied?: boolean;
  sessionStillValid?: () => Promise<boolean>;
  /** The member's access fingerprint last reported on this socket. */
  teamAccess?: string;
  teamPolicyRevision?: number;
  type: "space" | "yjs";
  spaceId: string;
  threadScope?: boolean;
  canReadDocs: boolean;
  canReadWidgets: boolean;
  canReadRecords: boolean;
  canReadAnnotations: boolean;
  canReadThreads: boolean;
  canReadAny: boolean;
  docPath?: string; // Only for yjs
  baseVersionId?: string;
  baseContentHash?: string;
  analyticsContext?: SaveAnalyticsContext | null;
}

// ============================================================
// Server start
// ============================================================

function isLoopbackBindHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

/**
 * WebSocket upgrade gate for /ws and /yjs. Local implicit access requires a trusted
 * local app or non-browser request. Presented tokens never gain implicit owner
 * authority. When exposed (non-loopback bind or configured public origin):
 *
 *   - Cookie path (browsers): the Origin header MUST be present AND its host must
 *     equal the public request host. An absent/"null"/unparseable Origin is REJECTED —
 *     this closes the absent-Origin bypass and means widgets (opaque "null"
 *     origin sandbox) cannot open a socket. Then the raw Cookie header must carry
 *     a valid owner session.
 *   - Token path (non-browser Yjs tooling): `?token=<bearer>` may omit Origin and
 *     is accepted when the bearer verifies — a workspace-bound wt_ token or,
 *     on hosted instances, an AS-issued JWT (same credential set as the HTTP
 *     surfaces; see verifyRealtimeCredential).
 */
async function wsGateIdentity(
  req: Request,
  url: URL
): Promise<TokenIdentity | null> {
  // Gateway admission first. A WS upgrade never passes through the Hono
  // middleware stack (Bun handles it before app.fetch), so the guard applied
  // to the HTTP surface would not cover /ws and /yjs — which carry the same
  // document traffic. The gateway injects the header on its upstream WS
  // connect, which browsers cannot do themselves. No-op unless hosted with a
  // secret configured.
  if (!gatewayAdmits(req)) return null;

  // A bearer in the Authorization header. A browser cannot set this on a WS
  // handshake, but the gateway can on its upstream connect — and that is the
  // only credential a proxied browser socket carries, because the gateway
  // strips the cookie (it is the gateway's session, meaningless here) and does
  // not put the token in the query string, where it would leak into logs.
  // Checked before the Origin gate: like ?token below, this path may
  // legitimately omit Origin.
  const header = req.headers.get("Authorization");
  if (header !== null) {
    if (!header.startsWith("Bearer ")) return null;
    const bearer = header.slice("Bearer ".length).trim();
    if (!bearer) return null;
    try {
      return await verifyRealtimeCredential(req, bearer);
    } catch {
      return null;
    }
  }

  // Non-browser tooling: a bearer in the query string. This path may
  // legitimately omit Origin, so it is checked before the Origin gate.
  const token = url.searchParams.get("token");
  if (token !== null) {
    if (!token) return null;
    try {
      return await verifyRealtimeCredential(req, token);
    } catch {
      return null;
    }
  }

  // Presented credentials are always checked before ambient local trust.
  if (!wsAuthRequired()) {
    return implicitLoopbackRequestAllowed(req) ? ownerIdentity() : null;
  }

  // Browser cookie path: Origin must be present and same-host.
  const origin = req.headers.get("Origin");
  if (!origin || !sameOriginRequestAllowed(req)) return null;

  if (teamsEnabled()) return verifyTeamSession(req);
  return (await verifyRawCookieHeader(req.headers.get("Cookie")))
    ? ownerIdentity()
    : null;
}

// Retain only the public token handle, never the bearer, for session revocation.
function scopeKey(scopes: readonly string[]): string {
  return [...scopes].sort().join(" ");
}

function localRealtimeTokenId(req: Request, url: URL, identity: TokenIdentity): string | undefined {
  if (identity.credentialClass !== "local") return undefined;
  const raw = req.headers.get("Authorization")?.slice("Bearer ".length).trim() ?? url.searchParams.get("token");
  if (!raw || raw === process.env["WORKTABLE_MCP_TOKEN"]) return undefined;
  return tokenIdFromToken(raw) ?? undefined;
}

function realtimeCookieCheck(req: Request, url: URL): (() => Promise<boolean>) | undefined {
  if (isHosted() || !wsAuthRequired() || req.headers.has("Authorization") || url.searchParams.has("token")) return undefined;
  const cookie = req.headers.get("Cookie");
  // Keep the cookie in a private verifier closure, never in a serializable field.
  return cookie ? teamsEnabled() ? async () => Boolean(await verifyTeamSession(req)) : () => verifyRawCookieHeader(cookie) : undefined;
}

function realtimeWorktableThreads(identity: TokenIdentity): () => boolean {
  return () => {
    try {
      assertCurrentTeamIdentity(identity)
      return canAccessWorktableThreads("read", identity)
    } catch {
      return false
    }
  }
}

function realtimePolicy(identity: TokenIdentity): (spaceId?: string, edit?: boolean) => boolean {
  return (spaceId, edit = false) => {
    try {
      assertCurrentTeamIdentity(identity)
      return (
        !spaceId || canAccessSpace(spaceId, edit ? "edit" : "read", identity)
      )
    } catch {
      return false
    }
  }
}

async function realtimeAccess(identity: TokenIdentity): Promise<{
  canReadDocs: boolean;
  canReadWidgets: boolean;
  canReadRecords: boolean;
  canReadAnnotations: boolean;
  canReadThreads: boolean;
  canReadAny: boolean;
}> {
  const canReadDocs = hasScope(identity.scopes, "docs:read");
  const canReadWidgets = hasScope(identity.scopes, "widgets:read");
  const canReadRecords = hasScope(identity.scopes, "records:read");
  const canReadAnnotations = hasScope(identity.scopes, "annotations:read");
  const canReadThreads = hasScope(identity.scopes, "threads:read");
  return {
    canReadDocs,
    canReadWidgets,
    canReadRecords,
    canReadAnnotations,
    canReadThreads,
    canReadAny:
      canReadDocs ||
      canReadWidgets ||
      canReadRecords ||
      canReadAnnotations ||
      canReadThreads,
  };
}

// One deferred pass that resolves findings left by the retired wiki lint.
// Replaced (not stacked) on each boot; stop awaits an in-flight pass.
let lintRetirementTimer: ReturnType<typeof setTimeout> | null = null;
let lintRetirementRun: Promise<void> | null = null;
let lintRetirementStopping = false;
const LINT_RETIREMENT_DELAY_MS = 30_000;

async function runLintRetirement(): Promise<void> {
  try {
    const receipts = await retireLintAnnotations({
      shouldStop: () => lintRetirementStopping,
    });
    for (const receipt of receipts) {
      // Kept findings stay open on every boot; only report actual changes.
      if (receipt.resolved.length === 0 && receipt.failed.length === 0) continue;
      console.log(
        `[lint-retirement] space ${receipt.spaceId}: resolved ${receipt.resolved.length}, kept ${receipt.keptWithFeedback.length}, failed ${receipt.failed.length}`
      );
    }
  } catch (err) {
    console.error("[lint-retirement] failed:", logError(err));
  }
}

// Temporary-document archive sweep for the most recent startServer: one
// deferred boot pass, then hourly. Replaced (not stacked) on each boot; stop
// interrupts an in-flight pass at its next document.
let lifetimeBootTimer: ReturnType<typeof setTimeout> | null = null;
let lifetimeSweepTimer: ReturnType<typeof setInterval> | null = null;
let lifetimeSweepRun: Promise<void> | null = null;
let lifetimeSweepStopping = false;
const LIFETIME_BOOT_DELAY_MS = 60_000;
const LIFETIME_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

function startLifetimeSweep(): void {
  if (lifetimeSweepRun) return
  lifetimeSweepRun = runLifetimeSweep({
    shouldStop: () => lifetimeSweepStopping,
  })
    .then((receipts) => {
      for (const receipt of receipts) {
        console.log(
          `[document-lifetime] space ${receipt.spaceId}: archived ${receipt.archived.length}, failed ${receipt.failed.length}`
        );
      }
    })
    .catch((err) => console.error("[document-lifetime] sweep failed:", logError(err)))
    .finally(() => {
      lifetimeSweepRun = null;
    });
}

// Teardown for the completion-anchored update scheduler registered by the most
// recent startServer. Module scope prevents repeated boots in tests from
// stacking parallel check loops.
let stopUpdateCheckScheduler: (() => Promise<void>) | null = null;
let stopWorkspaceTransferMaintenance: (() => Promise<void>) | null = null;

/**
 * Whether this install already kept version history before retention limits:
 * in the open workspace or in any other workspace it has opened. Settings are
 * per install, so a later-opened older workspace must not get the new-install
 * default. Errs toward true when the registry can't be read.
 */
function installHasVersionHistory(): boolean {
  if (workspaceHasVersionHistory()) return true;
  try {
    return readLocalWorkspaceRegistry().workspaces.some((entry) =>
      workspaceHasVersionHistory(entry.path)
    )
  } catch {
    return true;
  }
}

// Version-retention timers for the most recent startServer. Module-scoped and
// replaced (not stacked) on each boot, same rationale as the update scheduler: one
// deferred boot sweep + one 24h steady-state sweep per running server.
let retentionBootTimer: ReturnType<typeof setTimeout> | null = null;
let retentionSweepTimer: ReturnType<typeof setInterval> | null = null;
const RETENTION_BOOT_DELAY_MS = 30_000;
const RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

// Watchers are the responsive path, but filesystem event delivery is not a
// durable queue. A low-frequency file-truth sweep heals wholly dropped events.
let recordReconcileSweepTimer: ReturnType<typeof setInterval> | null = null
const RECORD_RECONCILE_SWEEP_INTERVAL_MS = 5 * 60 * 1000
let activeServer: ReturnType<typeof Bun.serve<WsData>> | null = null
let replacementRestartInProgress = false
let starterSeedScheduleHookForTests: (() => void | Promise<void>) | null = null
let workspaceWatcherTestOptions: {
  debounceMs: number
  onPendingChange: (event: WatcherEvent | null) => void
} | null = null
let starterSeedRequestWaitHookForTests:
  | ((method: string, path: string) => void)
  | null = null;
let workspaceReplacementRecoveryHookForTests: (() => void) | null = null;
let workspaceReplacementRestartHookForTests:
  | ((phase: "replacement" | "rollback") => void)
  | null = null;
let workspaceReplacementAfterCheckpointHookForTests:
  | (() => void | Promise<void>)
  | null = null;
let terminateAfterWorkspaceReplacementRecoveryFailure = (
  error: unknown
): void => {
  console.error(
    "[Worktable] workspace replacement recovery could not restart the server; terminating for supervisor recovery:",
    logError(error)
  );
  process.exit(1);
};

export function setStarterSeedScheduleHookForTests(
  hook: (() => void | Promise<void>) | null
): void {
  starterSeedScheduleHookForTests = hook;
}

export function setWorkspaceWatcherTestOptions(
  options: {
    debounceMs: number
    onPendingChange: (event: WatcherEvent | null) => void
  } | null
): void {
  workspaceWatcherTestOptions = options;
}

export function setStarterSeedRequestWaitHookForTests(
  hook: ((method: string, path: string) => void) | null
): void {
  starterSeedRequestWaitHookForTests = hook;
}

export function setWorkspaceReplacementRecoveryHookForTests(
  hook: (() => void) | null
): void {
  workspaceReplacementRecoveryHookForTests = hook;
}

export function setWorkspaceReplacementRestartHookForTests(
  hook: ((phase: "replacement" | "rollback") => void) | null
): void {
  workspaceReplacementRestartHookForTests = hook;
}

export function setWorkspaceReplacementAfterCheckpointHookForTests(
  hook: (() => void | Promise<void>) | null
): void {
  workspaceReplacementAfterCheckpointHookForTests = hook;
}

export function setWorkspaceReplacementFatalExitHookForTests(
  hook: ((error: unknown) => void) | null
): void {
  terminateAfterWorkspaceReplacementRecoveryFailure =
    hook ??
    ((error: unknown): void => {
      console.error(
        "[Worktable] workspace replacement recovery could not restart the server; terminating for supervisor recovery:",
        logError(error)
      );
      process.exit(1);
    });
}

function workspaceRootIsRealDirectory(): boolean {
  try {
    const info = lstatSync(getWorkspaceRoot());
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * A failed second swap rename can throw before a transaction object exists.
 * Retry the durable journal recovery before any suppressed restart gets a
 * chance to adopt the temporarily absent root as a new empty workspace.
 */
function recoverWorkspaceRootBeforeReplacementRestart(): void {
  if (workspaceRootIsRealDirectory()) return;
  recoverInterruptedWorkspaceReplacements();
  if (!workspaceRootIsRealDirectory()) {
    throw new Error(
      "workspace replacement recovery did not restore a real workspace root"
    );
  }
}

function enableWorkspaceTransferMaintenance(): void {
  if (!activeServer || stopWorkspaceTransferMaintenance) return;
  stopWorkspaceTransferMaintenance = startWorkspaceTransferMaintenance();
}

/** Stop the active server, if any, and wait for all shutdown work to finish. */
export async function stopActiveServer(): Promise<void> {
  await activeServer?.stop();
}

export async function runRecordReconcileSweep(): Promise<void> {
  const before = recordIndex.collectionRevisionSnapshot();
  // The rebuild re-reads only files whose fingerprint changed.
  await recordIndex.rebuild();
  // A sweep can repair drift without a corresponding watcher event. Tell
  // browsers about every collection it changed, including removed ones.
  for (const { spaceId, collectionId } of recordIndex.collectionsChangedSince(
    before
  )) {
    wsManager.broadcast(spaceId, {
      type: "record_collection_update",
      spaceId,
      collectionId,
    })
  }
}

// Spaces as seen by the last space sweep, or null before the first one.
let sweptSpaces: Map<string, string> | null = null;

/**
 * Watcher space events announce created, removed and edited Spaces as they
 * happen. Filesystem events are not a durable queue, so the periodic sweep
 * also compares the Spaces and announces a change the watcher missed.
 */
export async function runSpaceListSweep(): Promise<void> {
  const spaces = new Map((await listSpaces()).map((space) => [space.id, JSON.stringify(space)]));
  const previous = sweptSpaces;
  sweptSpaces = spaces;
  if (previous && (previous.size !== spaces.size || [...spaces].some(([id, space]) => previous.get(id) !== space))) {
    wsManager.broadcastAll({ type: "spaces_changed" });
  }
}

function startStorageUpgradeServer(
  port: number,
  hostname: string | undefined,
  options: { resumeWorkspaceRequests?: boolean; replacementRestart?: boolean },
  recovery: Promise<void> | null
): ReturnType<typeof Bun.serve<WsData>> {
  let stopped = false;
  let running: Promise<void> | null = null;
  let replacement: ReturnType<typeof Bun.serve<WsData>> | null = null;
  const maintenance: Bun.Serve.Options<WsData, string> = {
    port, hostname,
    websocket: { message() {} },
    fetch(req) {
      const url = new URL(req.url);
      if (
        url.pathname === "/health" ||
        url.pathname.startsWith("/auth/") ||
        url.pathname === "/api/workspace/storage-upgrade" ||
        url.pathname === "/api/workspace/storage-upgrade/retry" ||
        (req.method === "GET" &&
          (url.pathname.startsWith("/assets/") ||
            url.pathname === "/favicon.svg" ||
            url.pathname === "/favicon.ico"))
      )
        return app.fetch(req)
      if (
        req.method === "GET" &&
        req.headers.get("accept")?.includes("text/html") &&
        !["/api/", "/internal/", "/mcp", "/yjs/", "/ws"].some((prefix) =>
          url.pathname.startsWith(prefix)
        )
      ) {
        // Always serve the neutral shell: document-opening injection must not
        // inspect content while the workspace is being converted or swapped.
        url.pathname = "/";
        url.search = "";
        return app.fetch(new Request(url, req));
      }
      return Response.json(
        {
          code: "WORKSPACE_UPGRADING",
          error: "Worktable is upgrading this workspace.",
        },
        { status: 503, headers: { "Retry-After": "2" } }
      )
    },
  };
  const server = Bun.serve<WsData>(maintenance);
  activeServer = server;
  const stopListener = server.stop.bind(server);
  const run = () => {
    if (running || stopped) return;
    setWorkspaceStorageUpgradeState("upgrading");
    running = (async () => {
      await recovery;
      if (stopped) return;
      const upgrade = upgradeWorkspaceBeforeStartup();
      timeBootTask("storage upgrade", upgrade);
      await upgrade;
      if (stopped) return;
      const selectedPort = server.port!;
      if (activeServer === server) activeServer = null;
      // Keep the same listener through cutover so clients never race a rebind.
      // The normal runtime installs its own stop boundary around the raw socket.
      server.stop = stopListener
      replacement = startServer(selectedPort, hostname, {
        ...options,
        upgradeListener: server,
      })
      setWorkspaceStorageUpgradeState("ready")
    })()
      .catch((error) => {
        server.reload(maintenance)
        server.stop = stop
        activeServer = server
        console.error("[workspace] storage upgrade needs attention:", logError(error))
        setWorkspaceStorageUpgradeState("blocked", run)
      })
      .finally(() => {
        running = null
      })
  }
  const stop = async (closeActiveConnections?: boolean) => {
    stopped = true;
    await running;
    if (replacement) await replacement.stop(closeActiveConnections);
    else await stopListener(closeActiveConnections);
    if (activeServer === server) activeServer = null;
    setWorkspaceStorageUpgradeState("ready");
  };
  server.stop = stop;
  run();
  return server;
}

export function startServer(
  port = 7480,
  hostname = process.env["HOST"],
  options: {
    resumeWorkspaceRequests?: boolean;
    replacementRestart?: boolean;
    /** Internal: retain the maintenance listener while startup finishes. */
    upgradeListener?: ReturnType<typeof Bun.serve<WsData>>;
  } = {}
): ReturnType<typeof Bun.serve<WsData>> {
  if (activeServer) {
    throw new Error(
      "A Worktable server is already running or stopping in this process. Await server.stop() before starting its replacement."
    )
  }
  markBootMilestone("server start");
  // Before the listener binds, so no claim can settle a turn held across the
  // downtime ahead of its grace.
  declareServerStart();
  const endConfigPhase = startBootPhase("config");
  initializeLocalOperatorToken();
  // Importing the server also powers deployment-neutral maintenance commands.
  // Keep startup diagnostics inside the actual startup path so command stdout
  // remains a strict machine-readable channel.
  if (HAS_STATIC) {
    console.log("[server] static serving enabled from", STATIC_ASSETS.staticDir);
  } else {
    console.warn(
      "[server] static serving disabled; checked",
      STATIC_ASSETS.checked.join(", ")
    );
  }
  // SERVER REFUSES TO SERVE exposed-without-password. A non-loopback bind, or a
  // configured public origin that exposes a loopback bind through a tunnel/proxy,
  // MUST have an owner password before any listener exists.
  //
  // Hosted tenant instances (WORKTABLE_HOSTED=1) are the one exception: they
  // never have an owner password — identity arrives as AS-issued bearers via
  // the cloud gateway — and the hosted posture already 401s every bare surface
  // (publicSurfaceAuthRequired/mcpBearerRequired are forced on), so booting
  // without a password exposes nothing.
  recoverTeamInitialization();
  finalizePendingTeamSpacePolicyReset();
  finalizeRestoredSharingPolicy();
  const bindIsLoopback =
    hostname === undefined || isLoopbackBindHost(hostname);
  const exposedBind = authRequired() || !bindIsLoopback;
  const publicOrigin = publicOriginConfigured();
  if (!isHosted() && ((exposedBind && !bindIsLoopback) || publicOrigin)) {
    if (!teamsEnabled() && !hasOwnerPasswordSync()) {
      const message = publicOrigin
        ? "[Worktable] refusing to serve with a configured public URL and no owner password set. " +
          "Set an owner password before configuring WORKTABLE_PUBLIC_URL or Settings > General > Public URL."
        : "[Worktable] refusing to serve on a non-loopback bind with no owner password set. " +
          "Run `worktable setup --reachable` to set an owner password, or bind to loopback.";
      console.error(message);
      throw new Error(message);
    }
  }

  let workspaceRejected = false;
  const workspaceStartup = beginWorkspaceStartup();
  let recoveredWorkspaceReset: Promise<void> | null = null;
  let recoveredDocuments: ReturnType<
    typeof recoverInterruptedDocumentLifecycles
  > = [];
  let recoveredDocumentData: ReturnType<
    typeof discoverDocumentDataV2LifecycleRecovery
  > = [];
  let recoveredDocumentCreates: ReturnType<
    typeof discoverDocumentCreateRecoveryV2
  > = [];
  // Warm the AS discovery/JWKS caches in the background when an
  // authorization server is configured. Fire-and-forget: the first bearer
  // after a process start must not pay (or hang on) the AS round-trips —
  // observed live as parallel 13s 401s that MCP clients read as the whole
  // server being down.
  void warmAuthServerCaches();
  // Machine-local install identity is independent of workspace adoption, so it
  // runs in its own try/catch and is never skipped by a workspace rejection.
  try {
    ensureInstallIdentity();
  } catch (err) {
    console.error("[Worktable] install identity setup error:", logError(err));
  }
  // Finalize any in-flight self-update: if this boot is the post-update restart,
  // the running version is the verdict. Machine-local, so it runs regardless of
  // workspace adoption and never blocks startup.
  try {
    const update = reconcileUpdateStatus();
    // A `noop` success installed nothing (already current) — announcing
    // "update complete" for it would be false.
    if (update.state === "succeeded" && update.to && !update.noop)
      console.log(`[Worktable] update complete — now running ${VERSION}`);
    else if (update.state === "failed")
      console.warn(`[Worktable] update did not complete: ${update.error ?? "unknown error"}`);
  } catch (err) {
    console.error("[Worktable] update reconcile error:", logError(err));
  }
  endConfigPhase();
  try {
    const endRecoveryPhase = startBootPhase("journal recovery");
    if (!replacementRestartInProgress) {
      workspaceReplacementRecoveryHookForTests?.()
      const recovered = recoverInterruptedWorkspaceReplacements({
        details: true,
      }).filter((job) => job.resetRequired)
      if (recovered.length > 0) {
        retireWorkspaceDerivedFiles();
        // Requests wait for this reset, so the Worktable is not ready until
        // it settles.
        recoveredWorkspaceReset = workspaceStartup.track(notifyWorkspaceChangeAndWaitOrThrow({
          type: "workspaceReset",
        })
          .then(async () => {
            // A committed clear must revoke old downloads before boot serves requests.
            for (const job of recovered) {
              if (job.state === "complete" && (job.kind === "import" || job.kind === "clear"))
                resetTeamSpacePoliciesAfterContentReplacement()
              if (job.id.startsWith("wss_") && job.state === "complete")
                await finalizeCommittedTeamSnapshotRestore(job.id)
              if (job.kind === "clear" && job.state === "complete")
                await finalizeWorkspaceClearJob(job.id)
            }
            acknowledgeWorkspaceReplacementResets(
              recovered.map((job) => job.id)
            )
          })
          .catch((error) => {
            workspaceRejected = true
            workspaceStartup.closed("recovery-failed")
            console.error(
              "[workspace] recovered state could not be initialized",
              logError(error)
            )
          }))
        console.warn(
          `[Worktable] recovered ${recovered.length} interrupted workspace replacement${recovered.length === 1 ? "" : "s"}`
        );
      }
    }
    recoveredDocuments = recoverInterruptedDocumentLifecycles()
    if (recoveredDocuments.length > 0) {
      console.warn(
        `[Worktable] recovered ${recoveredDocuments.length} interrupted document lifecycle operation${recoveredDocuments.length === 1 ? "" : "s"}`
      )
    }
    recoveredDocumentData = discoverDocumentDataV2LifecycleRecovery()
    recoveredDocumentCreates = discoverDocumentCreateRecoveryV2()
    // Uploads a stopped server was still receiving never became versions.
    void removeLeftoverStagedFiles().then((removed) => {
      if (removed > 0) {
        console.warn(
          `[Worktable] removed ${removed} unfinished upload${removed === 1 ? "" : "s"}`
        )
      }
    })
    if (
      recoveredDocumentData.length > 0 ||
      recoveredDocumentCreates.length > 0
    ) {
      requireWorkspaceRecovery(
        "document V2 data is waiting for recovery"
      )
    } else {
      clearWorkspaceRecoveryRequirement()
    }
    endRecoveryPhase();
    const endAdoptionPhase = startBootPhase("workspace adoption");
    const manifest = ensureWorkspaceManifest();
    endAdoptionPhase();
    // The workspace is this process's now, even one made fresh after a
    // recovery that never published: what that recovery left is no longer
    // replaceable, so an owner's later saves and links stay authoritative.
    finalizeRestoredSharingPolicy();
    if (manifest.version === 1) {
      return startStorageUpgradeServer(port, hostname, options, recoveredWorkspaceReset);
    }
    setWorkspaceStorageUpgradeState("ready");
    workspaceStartup.opened();
  } catch (err) {
    workspaceRejected = true;
    workspaceStartup.closed(
      err instanceof WorkspaceAdoptionError ? "not-adopted" : "setup-failed"
    );
    if (err instanceof WorkspaceAdoptionError) {
      console.error(`[Worktable] refusing to start workspace: ${err.message}`);
    } else {
      console.error(
        "[Worktable] refusing to start workspace after setup failed:",
        err
      );
    }
  }

  // Recover existing private SQLite state before any request can read it.
  if (!workspaceRejected) {
    try { prepareVisitorCommentStore(); }
    catch { console.error("[visitor-comments] storage unavailable"); }
  }

  // Resolve findings left open by the retired wiki lint, ~30s after boot so it
  // never delays startup. WORKTABLE_SKIP_LINT_RETIREMENT=1 exists for the test
  // runner (same rationale as the starter-seed guard above).
  if (lintRetirementTimer) clearTimeout(lintRetirementTimer);
  lintRetirementTimer = null;
  lintRetirementStopping = false;
  if (!workspaceRejected && process.env["WORKTABLE_SKIP_LINT_RETIREMENT"] !== "1") {
    lintRetirementTimer = setTimeout(() => {
      lintRetirementTimer = null;
      lintRetirementRun = runLintRetirement().finally(() => {
        lintRetirementRun = null;
      });
    }, LINT_RETIREMENT_DELAY_MS);
    lintRetirementTimer.unref?.();
  }

  // Archive temporary documents whose date has passed. The boot pass waits a
  // minute so startup reconciliation of external edits lands first.
  // WORKTABLE_SKIP_LIFETIME_SWEEP=1 exists for the test runner.
  if (lifetimeBootTimer) clearTimeout(lifetimeBootTimer);
  if (lifetimeSweepTimer) clearInterval(lifetimeSweepTimer);
  lifetimeBootTimer = null;
  lifetimeSweepTimer = null;
  lifetimeSweepStopping = false;
  if (!workspaceRejected && process.env["WORKTABLE_SKIP_LIFETIME_SWEEP"] !== "1") {
    lifetimeBootTimer = setTimeout(startLifetimeSweep, LIFETIME_BOOT_DELAY_MS);
    lifetimeBootTimer.unref?.();
    lifetimeSweepTimer = setInterval(startLifetimeSweep, LIFETIME_SWEEP_INTERVAL_MS);
    lifetimeSweepTimer.unref?.();
  }

  // Doc version-history retention: one deferred sweep ~30s after boot (so it
  // never delays startup) plus a 24h steady-state sweep. Each pass also moves
  // deleted Docs, files and Spaces out of the workspace folder (a delete asks
  // for that moments after it settles) and removes those past the window. At boot, before any
  // sweep, the install's policy is settled: new installs start at 30 days;
  // installs whose stored policy is no longer offered move to 180. The same
  // pass forgets share links revoked more than 90 days ago.
  // Replace-not-stack across reboots, and both timers are unref'd so they
  // never keep a test process (or a briefly idle server) alive.
  // WORKTABLE_SKIP_RETENTION_SWEEP=1 disables them for the test runner,
  // mirroring the lint/seed guards.
  if (retentionBootTimer) clearTimeout(retentionBootTimer);
  if (retentionSweepTimer) clearInterval(retentionSweepTimer);
  retentionBootTimer = null;
  retentionSweepTimer = null;
  setDeletedItemsRunner(null);
  if (!workspaceRejected && process.env["WORKTABLE_SKIP_RETENTION_SWEEP"] !== "1") {
    const settled = settleRetentionPolicy({
      hasVersionHistory: installHasVersionHistory,
    }).catch((err) =>
      console.error("[version-retention] could not settle the policy:", logError(err))
    )
    const sweep = () => {
      void settled
        .then(() => runRetentionSweep())
        .catch((err) => console.error("[version-retention] sweep error:", logError(err)))
        // Then move deleted items out of the workspace folder, and remove
        // those past the window.
        .then(() => runDeletedItemsInBackground());
      try {
        sweepRevokedShareLinks();
      } catch (err) {
        console.error("[share-links] revoked link sweep error:", logError(err));
      }
      try {
        sweepShareViews();
      } catch (err) {
        console.error("[share-views] sweep error:", logError(err));
      }
      // Retention still erases prior data after the preview is disabled.
      try {
        void notifyRetainedVisitorComments(sweepVisitorComments()).catch(() =>
          console.error("[visitor-comments] retention notice unavailable")
        );
      } catch {
        console.error("[visitor-comments] retention unavailable");
      }
    };
    setDeletedItemsRunner(() => void runDeletedItemsInBackground());
    retentionBootTimer = setTimeout(sweep, RETENTION_BOOT_DELAY_MS);
    retentionBootTimer.unref?.();
    retentionSweepTimer = setInterval(sweep, RETENTION_SWEEP_INTERVAL_MS);
    retentionSweepTimer.unref?.();
  }

  // Record index: derived SQLite projection of record YAML, fed by internal
  // record events plus the watcher (below). WORKTABLE_RECORDS_INDEX=0 is the
  // kill switch. Replace, never stack, same as the retention timers. The stop is
  // unconditional: a boot with the kill switch on (or a rejected workspace)
  // must also tear down an index left by a caller that skipped graceful stop.
  // It starts after the listener binds (below).
  recordIndex.stop();
  if (recordReconcileSweepTimer) clearInterval(recordReconcileSweepTimer);
  recordReconcileSweepTimer = null;
  sweptSpaces = null;
  if (!workspaceRejected && process.env["WORKTABLE_SKIP_RECORD_RECONCILE_SWEEP"] !== "1") {
    recordReconcileSweepTimer = setInterval(() => {
      void runSpaceListSweep().catch((err) => console.error("[Worktable] periodic space sweep failed:", logError(err)));
      if (recordIndexEnabled()) {
        void runRecordReconcileSweep().catch((err) => console.error("[record-index] periodic reconciliation failed:", logError(err)));
      }
    }, RECORD_RECONCILE_SWEEP_INTERVAL_MS);
    recordReconcileSweepTimer.unref?.();
  }

  // When the workspace folder was rejected, do not start the watcher (which
  // would create spaces/ inside a foreign folder).
  // The server still serves /health so the operator can see it is alive and
  // read the refusal reason in the logs.
  const documentFilesystemCoordinator = new DocumentFilesystemCoordinator({
    emit: notifyWorkspaceChangeAndWait,
    onError: (error) => {
      console.error("[document-filesystem] coordination error:", logError(error));
    },
  });
  const watcher = new WorkspaceWatcher({
    onDocumentChange: (event) => documentFilesystemCoordinator.note(event),
    ...(workspaceWatcherTestOptions ?? {}),
  });
  const pendingServerTasks = new Set<Promise<unknown>>();
  let starterSeedTask: Promise<void> | null = null;
  let recoveredDocumentTask: Promise<void> | null = null;
  let startupDiscarded = false;
  let sourceKindsScheduled = false;
  let stopWorkspaceChangeHandler: (() => void) | null = null;

  const trackServerTask = (task: Promise<unknown>): void => {
    pendingServerTasks.add(task);
    void task.finally(() => pendingServerTasks.delete(task)).catch(() => {});
  };

  const drainServerTasks = async (): Promise<void> => {
    while (pendingServerTasks.size > 0) {
      await Promise.allSettled([...pendingServerTasks]);
    }
  };

  // First run on an empty workspace: seed the welcome space so the first
  // open isn't an empty void (not after a replacement). No-op on any
  // workspace with content. Then give Spaces without a saved color theirs.
  // Skipped when the workspace folder was rejected so we never write into a
  // foreign or unreadable folder. Track it as server-owned work so
  // replacement waits for the last write before swapping workspace roots.
  //
  // WORKTABLE_SKIP_STARTER_SEED=1 disables both for the test runner; they
  // are covered directly by seed.test.ts and recognition-color.test.ts.
  // Never set in production.
  if (
    !workspaceRejected &&
    process.env["WORKTABLE_SKIP_STARTER_SEED"] !== "1"
  ) {
    const task = (async () => {
      // Make cancellation after any synchronous startup failure an explicit
      // production boundary rather than an incidental await of a test hook.
      await Promise.resolve();
      if (startupDiscarded) return;
      if (!options.replacementRestart) {
        await starterSeedScheduleHookForTests?.();
        if (startupDiscarded) return;
        try {
          const seeded = await seedStarterWorkspace();
          if (seeded) {
            console.log("[Worktable] seeded starter workspace (welcome space)");
          }
        } catch (err) {
          console.error("[Worktable] starter seed error:", logError(err));
        }
      }
      if (startupDiscarded) return;
      // Spaces from before colors were saved, or from a replaced or imported
      // workspace, get theirs once, spread apart; after the seed, so the
      // starter Space takes part.
      const colored = await assignMissingSpaceColors();
      if (colored > 0) {
        console.log(`[Worktable] gave ${colored} Spaces a color`);
      }
    })().catch((err) =>
      console.error("[Worktable] Space color error:", logError(err))
    );
    starterSeedTask = task;
    // Requests wait for the seed, so the Worktable is not ready until it lands.
    workspaceStartup.track(task);
    timeBootTask("starter seed", task);
    trackServerTask(task);
    void task.finally(() => {
      if (starterSeedTask === task) starterSeedTask = null;
    });
  }
  // A widget save touches two files (widget.yaml + index.html) and so fires
  // two watcher events; coalesce per widget before versioning external edits.
  const widgetChangeCoalescer = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; flush: () => void }
  >();
  const flushWidgetChangeCoalescer = (): void => {
    const pending = [...widgetChangeCoalescer.values()];
    for (const { timer } of pending) clearTimeout(timer);
    for (const { flush } of pending) flush();
    // Files changed on disk settle the same way; their versions are server
    // tasks, so the drains that follow wait for them.
    flushExternalFileChanges();
  };
  setExternalFileChangeTracker(trackServerTask);
  setLinkRewriteTracker(trackServerTask);
  const discardFailedStart = (): void => {
    startupDiscarded = true;
    watcher.stop();
    stopWorkspaceChangeHandler?.();
    stopWorkspaceChangeHandler = null;
    void documentFilesystemCoordinator
      .stop({ flushPending: false })
      .catch((stopErr) =>
        console.error(
          "[document-filesystem] failed-start cleanup error:",
          logError(stopErr)
        )
      );
    for (const { timer } of widgetChangeCoalescer.values()) clearTimeout(timer);
    widgetChangeCoalescer.clear();
    discardExternalFileChanges();
    if (retentionBootTimer) clearTimeout(retentionBootTimer);
    retentionBootTimer = null;
    if (retentionSweepTimer) clearInterval(retentionSweepTimer);
    retentionSweepTimer = null;
    setDeletedItemsRunner(null);
    if (recordReconcileSweepTimer) clearInterval(recordReconcileSweepTimer);
    recordReconcileSweepTimer = null;
    if (lintRetirementTimer) clearTimeout(lintRetirementTimer);
    lintRetirementTimer = null;
    lintRetirementStopping = true;
    if (lifetimeBootTimer) clearTimeout(lifetimeBootTimer);
    if (lifetimeSweepTimer) clearInterval(lifetimeSweepTimer);
    lifetimeBootTimer = null;
    lifetimeSweepTimer = null;
    lifetimeSweepStopping = true;
    recordIndex.stop();
    keepSearchIndexOnDisk(false);
  };
  const WIDGET_CHANGE_COALESCE_MS = 250;
  if (!workspaceRejected) {
    stopWorkspaceChangeHandler = onWorkspaceChange(async (event) => {
      // A Space that appears records which of its files are HTML Docs, as
      // the Spaces present at boot do. Recorded Spaces cost nothing here.
      if (event.type === "space" && sourceKindsScheduled) {
        trackServerTask(scheduleSourceKindRecords([event.spaceId]));
      }
      if (event.type === "doc") {
        const aliasError = await docAliasReservationError(
          event.spaceId,
          event.docPath
        );
        if (aliasError) return;
      }

      // Keep the record index fresh on external edits (internal writes reach
      // it synchronously via record-events; these ingests are idempotent, so
      // the watcher echo of an internal write is harmless). Projection
      // maintenance is derived-cache work: a failure is logged, but must not
      // prevent the canonical-file change from reaching websocket clients.
      try {
        if (event.type === "record" && recordIndex.isStarted()) {
          await recordIndex.ingestFile(event.spaceId, event.collectionId, event.recordId);
        }
        if (event.type === "recordCollection" && recordIndex.isStarted()) {
          await recordIndex.refreshCollection(event.spaceId, event.collectionId);
        }
        if (event.type === "recordCollectionReconcile" && recordIndex.isStarted()) {
          const result = await recordIndex.reconcileCollection(event.spaceId, event.collectionId);
          console.info(`[record-index] ${JSON.stringify({
            event: "collection_reconciled",
            workspace: getWorkspaceRoot(),
            spaceId: event.spaceId,
            collectionId: event.collectionId,
            eventKind: event.type,
            ...result,
          })}`);
        }
      } catch (err) {
        console.error(`[record-index] watcher ${event.type} projection update failed:`, logError(err));
      }

      // Version external HTML-doc (widget) edits. One logical save touches
      // widget.yaml AND index.html — two watcher events — so coalesce per
      // widget id before recording, or the first event would snapshot a
      // half-written mix of new yaml + old html. Watcher echo of our own
      // REST/MCP writes dedups away inside recordExternalWidgetChange (the
      // content hash matches the provenance those writes already recorded).
      if (event.type === "widget") {
        const key = `${event.spaceId}:${event.widgetId}`;
        const pending = widgetChangeCoalescer.get(key);
        if (pending) clearTimeout(pending.timer);
        let flushed = false;
        const flush = () => {
          if (flushed) return;
          flushed = true;
          widgetChangeCoalescer.delete(key);
          const recordChange = async () => {
            try {
              await recordExternalWidgetChange(event.spaceId, event.widgetId, {
                updatedBy: "external",
                source: "filesystem",
              });
            } catch (err) {
              console.error("[server] widget version record error:", logError(err));
            }
            // Broadcast AFTER recording: clients refetch on widget_update, and a
            // broadcast before the provenance write would hand them a stale
            // contentHash/version list for the 250ms coalesce window. When the
            // widget was removed on disk, recordExternalWidgetChange has already
            // retired its history/provenance/annotations, but handleChange re-reads
            // the widget for a widget_update and silently returns when the files are
            // gone — so clients would never learn of the deletion. Emit
            // widget_deleted explicitly so widget AND annotation queries refetch.
            const exists = (await usesHtmlDocumentStorageV2())
              ? await htmlDocumentSourceExistsV2(event.spaceId, event.widgetId)
              : existsSync(
                  dirname(getWidgetPath(event.spaceId, event.widgetId))
                )
            if (!exists) {
              wsManager.broadcast(event.spaceId, {
                type: "widget_deleted",
                spaceId: event.spaceId,
                widgetId: event.widgetId,
              })
            } else {
              await wsManager.handleChange(event).catch((err) =>
                console.error("[server] ws broadcast error:", logError(err))
              );
            }
          };
          trackServerTask(usesHtmlDocumentStorageV2().then((storageV2) =>
            storageV2
              ? recordChange()
              : withVersionKeyLock(event.spaceId, "widgets", event.widgetId, () =>
                  withWidgetWriteLock(event.spaceId, event.widgetId, recordChange)
                )
          ));
        };
        const timer = setTimeout(flush, WIDGET_CHANGE_COALESCE_MS);
        widgetChangeCoalescer.set(key, { timer, flush });
        // The deferred callback owns this event's broadcast.
        return;
      }

      // Keep a version of each file an agent changed on disk.
      if (event.type === "documentCorpus") {
        for (const path of event.paths ?? []) {
          noteExternalFileChange(event.spaceId, path);
        }
      }

      // Sync external doc changes into Yjs in-memory state
      if (event.type === "doc") {
        if (debugLogging) console.debug(`[Worktable] watcher doc change event: spaceId=${event.spaceId}, docPath=${event.docPath}`);
        try {
          await syncExternalDocChange(event.spaceId, event.docPath);
        } catch (err) {
          console.error("[server] external doc sync error:", logError(err));
        }
      }

      trackServerTask(wsManager.handleChange(event).catch((err) =>
        console.error("[server] ws broadcast error:", logError(err))
      ));
    });
    try {
      const endWatcherPhase = startBootPhase("watcher start");
      watcher.start();
      endWatcherPhase();
    } catch (err) {
      discardFailedStart();
      throw err;
    }

    if (
      recoveredDocuments.length > 0 ||
      recoveredDocumentData.length > 0 ||
      recoveredDocumentCreates.length > 0
    ) {
      const task = runWorkspaceStartupRecovery(async () => {
        if (recoveredDocumentData.length > 0) {
          await reconcileDocumentDataV2LifecycleRecovery(recoveredDocumentData)
        }
        if (recoveredDocuments.length > 0) {
          await reconcileRecoveredDocumentLifecycles(recoveredDocuments);
        }
        if (recoveredDocumentCreates.length > 0) {
          await reconcileDocumentCreateRecoveryV2(recoveredDocumentCreates)
        }
        clearWorkspaceRecoveryRequirement()
      }).catch((error) => {
        requireWorkspaceRecovery(
          "recovered document content could not be reconciled"
        );
        console.error(
          "[document-lifecycle] recovered content reconciliation failed:",
          logError(error)
        );
      });
      recoveredDocumentTask = task;
      workspaceStartup.track(task);
      trackServerTask(task);
      void task.finally(() => {
        if (recoveredDocumentTask === task) recoveredDocumentTask = null;
      });
    }

    // Watcher space events announce new, removed and edited Spaces. Record the
    // Spaces present now so the periodic sweep can catch one it missed.
    if (recordReconcileSweepTimer) {
      trackServerTask(runSpaceListSweep().catch((err) =>
        console.error("[Worktable] initial space sweep failed:", logError(err))
      ));
    }

    // Links of the earlier version move into the links store, after recovery
    // has settled the documents they point at. Later boots move any an older
    // binary made since. Views keep serving the old links meanwhile.
    const recovery = recoveredDocumentTask;
    try {
      refreshShareLinkGrantProofs();
    } catch (err) {
      console.error("[share-links] grant proof refresh failed:", logError(err));
    }
    trackServerTask(
      Promise.resolve(recovery).then(() =>
        startupDiscarded ? undefined : startV1ShareLinkDrain()
      )
    );
    // Once recovery has settled the documents, record which files are HTML
    // Docs in every Space not yet recorded (source-kind-records.ts).
    trackServerTask(
      Promise.resolve(recovery).then(async () => {
        if (startupDiscarded) return;
        resetSourceKindRecords();
        sourceKindsScheduled = true;
        await scheduleSourceKindRecords(await workspaceSpaceIds());
      }).catch((err) =>
        console.error("[documents] recording HTML Docs failed:", logError(err))
      )
    );
  }

  const stopWorkspaceSafetyHandler = onWorkspaceRecoveryRequired(() => {
    wsManager.closeAll()
    yjsManager.quarantineForWorkspaceRecovery()
  })

  const credentialSockets = new Set<import("bun").ServerWebSocket<WsData>>();
  let credentialCheck: Promise<void> | null = null;
  // Bounded revocation latency for sockets on local bearer, owner-cookie and
  // team sessions. The timer runs only while such a socket is open, so an idle
  // server never wakes for it.
  let credentialTimer: ReturnType<typeof setInterval> | null = null;
  let credentialTimerStopped = false;
  const trackCredentialSocket = (socket: import("bun").ServerWebSocket<WsData>) => {
    credentialSockets.add(socket);
    if (credentialTimer || credentialTimerStopped) return;
    credentialTimer = setInterval(() => { void checkRealtimeCredentials(); }, 1000);
    credentialTimer.unref?.();
  };
  const untrackCredentialSocket = (socket: import("bun").ServerWebSocket<WsData>) => {
    credentialSockets.delete(socket);
    if (credentialSockets.size > 0 || !credentialTimer) return;
    clearInterval(credentialTimer);
    credentialTimer = null;
  };
  // Sockets are rechecked when something that could revoke them changed: the
  // token file, team policy, or an in-process sign-out. Expiry is checked
  // against the clock every tick; a full recheck also runs once a minute.
  let lastCredentialKey: string | null = null;
  let lastFullCredentialCheck = 0;
  const credentialChangeKey = (): string => {
    let tokens: ReturnType<typeof statSync> | undefined;
    try {
      tokens = statSync(tokenStorePath(), { bigint: true, throwIfNoEntry: false });
    } catch {
      // An unreadable token store forces a full check, which fails closed.
      return `unreadable:${Date.now()}`;
    }
    let team = "solo";
    try {
      const worktable = currentTeamWorktable();
      if (worktable) team = `${worktable.id}:${worktable.policyRevision}`;
    } catch {
      team = `unavailable:${Date.now()}`;
    }
    return `${tokens ? `${tokens.ino}:${tokens.size}:${tokens.mtimeNs}` : "none"}|${team}|${teamSessionEpoch()}`;
  };
  const revokeSocket = (socket: import("bun").ServerWebSocket<WsData>) => {
    socket.data.credentialRevoked = true;
    untrackCredentialSocket(socket);
    if (socket.data.type === "yjs") {
      yjsManager.handleDisconnect(socket, socket.data.spaceId, socket.data.docPath!);
    } else {
      wsManager.unsubscribe(socket);
    }
    if (socket.data.type === "space") {
      try {
        socket.send(JSON.stringify({ type: "error", error: "Credential revoked" }));
      } catch {
        // The peer may already have gone away; authorization is detached.
      }
    }
  };
  const checkRealtimeCredentials = (): Promise<void> => {
    if (credentialCheck) return credentialCheck;
    if (credentialSockets.size === 0) return Promise.resolve();
    const now = Date.now();
    for (const socket of credentialSockets) {
      const expiresAt = socket.data.identity?.credentialExpiresAt;
      if (expiresAt !== undefined && expiresAt <= now) revokeSocket(socket);
    }
    const key = credentialChangeKey();
    if (key === lastCredentialKey && now - lastFullCredentialCheck < 60_000)
      return Promise.resolve();
    lastCredentialKey = key;
    lastFullCredentialCheck = now;
    credentialCheck = (async () => {
      // Read canonical app-private state so CLI / other-process revocations also
      // take effect. No token secrets are copied into WebSocket state.
      // A token whose access changed also ends its sockets: their reads were
      // fixed at the handshake. The client reconnects with the new access.
      let activeScopes = new Map<string, string>();
      try {
        activeScopes = new Map(
          (await listTokens())
            .filter(
              (token) =>
                !token.revokedAt && token.workspace === getWorkspaceRoot()
            )
            .map((token) => [
              token.id,
              scopeKey((resolveTeamAgentCredential(token) ?? token).scopes),
            ])
        )
      } catch {
        // Losing the credential store cannot preserve authenticated sessions.
      }
      for (const socket of credentialSockets) {
        let revoked = Boolean(
          socket.data.localTokenId &&
          activeScopes.get(socket.data.localTokenId) !== socket.data.localTokenScopes
        );
        if (!revoked && socket.data.canAccess) revoked = !socket.data.canAccess(socket.data.spaceId === THREADS_SCOPE ? undefined : socket.data.spaceId, socket.data.type === "yjs");
        if (!revoked && socket.data.sessionStillValid) {
          try { revoked = !(await socket.data.sessionStillValid()); } catch { revoked = true; }
        }
        if (revoked) {
          // Bun 1.3.14 can retain its pending-WebSocket count after a server-
          // initiated close, hanging stop(). Detach authorization immediately;
          // let the peer / native idle timeout / shutdown finish the transport.
          // A revoked Yjs peer must not receive a JSON frame on its binary protocol.
          revokeSocket(socket);
          continue;
        }
        // Tell members about access and policy changes in place. Another
        // creator losing access can also change their cached link summaries.
        const memberId = socket.data.identity?.team?.memberId;
        if (socket.data.type === "space" && memberId && socket.data.identity?.principal.type === "human") {
          try {
            const access = memberAccess(memberId)?.fingerprint;
            const worktable = currentTeamWorktable();
            if (access && socket.data.teamAccess && (access !== socket.data.teamAccess || worktable?.policyRevision !== socket.data.teamPolicyRevision)) {
              socket.send(JSON.stringify({ type: "team_access", worktableId: worktable?.id, memberId, policyRevision: worktable?.policyRevision, access }));
            }
            if (access) socket.data.teamAccess = access;
            socket.data.teamPolicyRevision = worktable?.policyRevision;
          } catch {
            // Team state is unavailable; the next request reports it.
          }
        }
      }
    })().finally(() => { credentialCheck = null; });
    return credentialCheck;
  };

  const startListener = () => {
    const config: Bun.Serve.Options<WsData, string> = {
    port,
    ...(hostname ? { hostname } : {}),
    idleTimeout: 120, // seconds — sync MCP calls can poll up to 60s
    async fetch(req, server) {
      rememberPeer(req, server.requestIP(req)?.address);
      const url = new URL(req.url);
      if (isWorkspaceReplacementScheduled() && url.pathname !== "/health") {
        return Response.json({error: "Workspace replacement is in progress", code: "WORKSPACE_REPLACING"}, {status: 503, headers: {"Retry-After": "1"}})
      }

      // A full-workspace capture may be quiet for hours. This capability is
      // process-local and owner-only, so disable Bun's idle timer only for the
      // authenticated maintenance hop rather than for public requests.
      disableAuthorizedOperatorRequestTimeout(req, server);

        if (recoveredDocumentTask && url.pathname !== "/health") {
          await recoveredDocumentTask
        }

        // A rejected workspace must be left byte-for-byte untouched. Short-circuit
        // every workspace-touching surface (REST, MCP, Yjs/space WebSockets) with
        // 503 so no request can create spaces/ or other files under the foreign or
        // unreadable folder. /health stays up so the operator can see the server is
        // alive and read the refusal reason in the logs.
        if (
          (workspaceRejected || workspaceRecoveryRequired()) &&
          url.pathname !== "/health"
        ) {
          return new Response(
            JSON.stringify({
              error: workspaceRejected
                ? "Workspace unavailable: the configured folder was not adopted. See server logs."
                : "Workspace unavailable: restart Worktable to finish recovering a document move.",
            }),
            { status: 503, headers: { "Content-Type": "application/json" } }
          )
        }

        if (recoveredWorkspaceReset && url.pathname !== "/health") {
          await recoveredWorkspaceReset
          if (workspaceRejected) {
            return new Response(
              "Workspace recovery failed; restart Worktable.",
              {
                status: 503,
              }
            )
          }
        }

        // Health remains responsive while the first-run seed lands, but no
        // workspace-facing request may observe or mutate the empty workspace.
        // Transfer maintenance stays exempt so a requested replacement can
        // supersede a pending seed without deadlocking server shutdown.
        const pendingStarterSeed = starterSeedTask
        const readOnlyWorkspaceIdentityProbe =
          req.method === "GET" && url.pathname === "/api/workspace"
        if (
          pendingStarterSeed &&
          url.pathname !== "/health" &&
          !readOnlyWorkspaceIdentityProbe &&
          !url.pathname.startsWith("/api/workspace/transfers/")
        ) {
          starterSeedRequestWaitHookForTests?.(req.method, url.pathname)
          await pendingStarterSeed
        }

        // Handle Yjs WebSocket upgrade at /yjs/{spaceId}/{docPath...}
        if (url.pathname.startsWith("/yjs/")) {
          if (!isWorkspaceRequestAdmissionOpen()) {
            return new Response(
              "Workspace writes are temporarily paused for a consistent snapshot",
              { status: 503, headers: { "Retry-After": "1" } }
            )
          }
          // Decode each segment so the collab room path matches the REST path
          // (extractDocPath in routes/docs.ts also decodes). Without this, a doc
          // titled "Planning Onsite" opens a room for "Planning%20Onsite" and the
          // editor persists a duplicate "Planning%20Onsite.json" alongside it.
          let parts: string[]
          try {
            parts = url.pathname.slice(5).split("/").map(decodeURIComponent) // Remove '/yjs/'
          } catch {
            return new Response("Invalid Yjs room path", { status: 400 })
          }
          const spaceId = parts[0] ?? ""
          const docPath = parts.slice(1).join("/")

          if (!spaceId || !docPath) {
            return new Response("Missing spaceId or docPath", { status: 400 })
          }

          const identity = await wsGateIdentity(req, url)
          if (!identity || (identity.team?.memberId && identity.principal.type === "human" && url.searchParams.get("memberId") !== identity.team.memberId)) {
            return new Response("Forbidden", { status: 403 })
          }
          // Browser edit-intent frames become human provenance. Agent writes use
          // the REST/MCP paths, which attribute them to the verified principal.
          if (
            identity.principal.type !== "human" ||
            !hasScope(identity.scopes, "docs:write") ||
            !realtimePolicy(identity)(spaceId, true)
          ) {
            return new Response("Forbidden", { status: 403 })
          }
          const access = await realtimeAccess(identity)

          // Existence and format only: opening the room reads the content, and
          // a live room already holds it.
          const roomDoc = await docStat(spaceId, docPath)
          if (!roomDoc) {
            return new Response("Document not found", { status: 404 })
          }
          if (roomDoc.format === "md") {
            return new Response("Markdown documents are read-only", {
              status: 409,
            })
          }
          const collaborationEpoch = url.searchParams.get("collaborationEpoch")
          const collaborationCacheEpoch = url.searchParams.get(
            "collaborationCacheEpoch"
          )
          const expectedCacheEpoch = await getDocCollaborationCacheEpoch(
            spaceId,
            docPath
          )
          if (
            !collaborationEpoch ||
            collaborationEpoch !== (await getWorkspaceCollaborationEpoch()) ||
            (collaborationCacheEpoch
              ? collaborationCacheEpoch !== expectedCacheEpoch
              : expectedCacheEpoch !== "legacy")
          ) {
            return new Response(
              "Collaboration session expired; reload the document",
              { status: 409 }
            )
          }

          if (
            !realtimePolicy(identity)(
              spaceId === THREADS_SCOPE ? undefined : spaceId
            )
          )
            return new Response("Forbidden", { status: 403 })
          const success = server.upgrade(req, {
            data: {
              identity,
              canAccess: realtimePolicy(identity),
              canAccessWorktableThreads: realtimeWorktableThreads(identity),
              actorId: identity.principal.id,
              actorName: identity.principal.displayName,
              type: "yjs" as const,
              localTokenId: localRealtimeTokenId(req, url, identity),
              localTokenScopes: scopeKey(identity.scopes),
              sessionStillValid: realtimeCookieCheck(req, url),
              spaceId,
              ...access,
              docPath,
              baseVersionId: url.searchParams.get("baseVersionId") ?? undefined,
              baseContentHash:
                url.searchParams.get("baseContentHash") ?? undefined,
              analyticsContext: requestAnalyticsContext(req, identity),
            },
          })
          if (success) return undefined
          return new Response("WebSocket upgrade failed", { status: 400 })
        }

        // Handle existing space WebSocket upgrade at /ws?spaceId=xxx
        if (url.pathname === "/ws") {
          const identity = await wsGateIdentity(req, url)
          if (!identity || (identity.team?.memberId && identity.principal.type === "human" && url.searchParams.get("memberId") !== identity.team.memberId)) {
            return new Response("Forbidden", { status: 403 })
          }
          const access = await realtimeAccess(identity)
          if (!access.canReadAny) {
            return new Response("Forbidden", { status: 403 })
          }
          const threadScope = url.searchParams.get("scope") === "threads"
          const spaceId = threadScope
            ? THREADS_SCOPE
            : (url.searchParams.get("spaceId") ?? "")
          if (threadScope && !access.canReadThreads) {
            return new Response("Forbidden", { status: 403 })
          }
          if (
            !realtimePolicy(identity)(
              spaceId === THREADS_SCOPE ? undefined : spaceId
            )
          )
            return new Response("Forbidden", { status: 403 })
          const success = server.upgrade(req, {
            data: {
              identity,
              canAccess: realtimePolicy(identity),
              canAccessWorktableThreads: realtimeWorktableThreads(identity),
              actorId: identity.principal.id,
              actorName: identity.principal.displayName,
              type: "space" as const,
              localTokenId: localRealtimeTokenId(req, url, identity),
              localTokenScopes: scopeKey(identity.scopes),
              sessionStillValid: realtimeCookieCheck(req, url),
              spaceId,
              threadScope,
              ...access,
            },
          })
          if (success) return undefined
          return new Response("WebSocket upgrade failed", { status: 400 })
        }

        if (url.pathname === TEAM_DIRECTORY_PATH) return serveTeamDirectory(req)
        return app.fetch(req)
      },
      websocket: {
        async open(ws) {
          if (
            ws.data.identity?.team ||
            ws.data.localTokenId ||
            ws.data.sessionStillValid
          )
            trackCredentialSocket(ws)
          // A member's socket starts from their current access, so the first
          // change after it opens is reported.
          const memberId = ws.data.identity?.team?.memberId
          if (ws.data.type === "space" && memberId && ws.data.identity?.principal.type === "human") {
            try {
              ws.data.teamAccess = memberAccess(memberId)?.fingerprint
              ws.data.teamPolicyRevision = currentTeamWorktable()?.policyRevision
            } catch {
              // Team state is unavailable; the sweep reports it.
            }
          }
          if (ws.data.canAccess)
            ws.data.frameAccessDenied = !ws.data.canAccess(
              ws.data.spaceId === THREADS_SCOPE ? undefined : ws.data.spaceId,
              ws.data.type === "yjs"
            )
          if (workspaceRejected || workspaceRecoveryRequired()) {
            ws.close()
            return
          }
          if (ws.data.type === "yjs") {
            try {
              // Bun may deliver message events before this async handler settles.
              // YjsDocManager registers the socket synchronously and buffers those
              // early protocol frames until the room is ready.
              await yjsManager.handleConnection(
                ws,
                ws.data.spaceId,
                ws.data.docPath!,
                {
                  baseVersionId: ws.data.baseVersionId,
                  baseContentHash: ws.data.baseContentHash,
                },
                ws.data.analyticsContext ?? null
              )
            } catch (err) {
              console.warn(
                `[YjsManager] refusing room ${logDocument(ws.data.spaceId, ws.data.docPath ?? "")}: ${logError(err)}`
              )
              ws.close()
            }
          } else {
            const { spaceId } = ws.data
            if (spaceId) {
              wsManager.subscribe(ws, spaceId)
              ws.send(
                JSON.stringify(
                  ws.data.threadScope
                    ? { type: "subscribed", scope: "threads" }
                    : { type: "subscribed", spaceId }
                )
              )
            } else {
              ws.send(
                JSON.stringify({
                  type: "error",
                  error: "Missing spaceId query param",
                })
              )
              ws.close()
            }
          }
        },
        message(ws, message) {
          noteServerActivity()
          // Frames arrive at keystroke rate: they read the decision made at
          // open, which the credential sweep withdraws when access changes.
          if (ws.data.credentialRevoked || ws.data.frameAccessDenied) return
          if (ws.data.type === "yjs") {
            if (workspaceRecoveryRequired()) {
              ws.close()
              return
            }
            yjsManager.handleMessage(
              ws,
              ws.data.spaceId,
              ws.data.docPath!,
              message as ArrayBuffer | Uint8Array
            )
          }
          // Old space WS clients don't send messages; ignore
        },
        close(ws) {
          untrackCredentialSocket(ws)
          if (ws.data.type === "yjs") {
            yjsManager.handleDisconnect(ws, ws.data.spaceId, ws.data.docPath!)
          } else {
            wsManager.unsubscribe(ws)
          }
        },
      },
    }
    return options.upgradeListener?.reload(config) ?? Bun.serve<WsData>(config)
  }

  let server: ReturnType<typeof Bun.serve<WsData>>;
  try {
    const endListenPhase = startBootPhase("listener bind");
    server = startListener();
    endListenPhase();
  } catch (err) {
    stopWorkspaceSafetyHandler()
    // Bun can reject the bind after workspace services were initialized. Undo
    // every long-lived source synchronously before allowing a retry.
    discardFailedStart();
    throw err;
  }
  activeServer = server;
  markBootMilestone("listening");
  // Open the record index after the bind so its SQLite setup, the slowest
  // synchronous startup step, does not hold the listener back. Record reads
  // fall back to the files until its first build finishes.
  if (!workspaceRejected && recordIndexEnabled()) {
    const endRecordIndexOpen = startBootPhase("record index open");
    recordIndex.start();
    endRecordIndexOpen();
    timeBootTask("record index build", recordIndex.whenReady());
  }
  const endServicesPhase = startBootPhase("background services start");
  const stopLinked = startLinkedRuntime();
  const stopGrokBot = workspaceRejected ? () => Promise.resolve() : startGrokBotRuntime();
  const stopMcpEvents = workspaceRejected ? () => Promise.resolve() : startMcpEventsRuntime();
  const stopDerivedSweeps = workspaceRejected ? () => {} : startDerivedSweeps();
  const stopContentsBackground = workspaceRejected ? () => Promise.resolve() : startContentsBackground();
  const stopCloudTasks = workspaceRejected ? () => Promise.resolve() : startCloudTaskRuntime();
  const stopAutoReplyNotices = startAutoReplyNotices();
  // Index what waits on each person and agent before anyone asks.
  if (!workspaceRejected) timeBootTask("pending list build", pendingList());
  const stopBackupNotifier = startWorkspaceBackupNotifier();
  // Cloud's router learns this Worktable's handle and Spaces from it.
  // After replacement recovery, so it never creates a workspace recovery would restore.
  if (!workspaceRejected) {
    try {
      adoptInitialName();
    } catch (error) {
      console.error("[server] Couldn't take the Worktable's name from Cloud:", (error as Error).message);
    }
  }
  const stopProfileReporter = workspaceRejected ? () => Promise.resolve() : startWorktableProfileReporter();
  // What this Worktable takes on disk: counted in the background shortly
  // after start, then kept current from notes and a slow recount. Settings
  // read before the first count show it loading; the event tells open pages
  // to read them again. WORKTABLE_SKIP_STORAGE_ACCOUNTING=1 exists for the
  // test runner.
  const stopStorageAccounting =
    workspaceRejected || process.env["WORKTABLE_SKIP_STORAGE_ACCOUNTING"] === "1"
      ? () => Promise.resolve()
      : startStorageAccounting({
          onFirstCount: () => wsManager.broadcastAll({ type: "storage_counted" }),
        });
  // The limit on that count: writes that would pass it are refused, and at
  // it the oldest history is pruned (storage-limit.ts).
  const stopStorageLimits = workspaceRejected
    ? () => Promise.resolve()
    : startStorageLimits();
  if (options.resumeWorkspaceRequests !== false) {
    resumeWorkspaceRequestAdmission();
  }
  void stopWorkspaceTransferMaintenance?.();
  stopWorkspaceTransferMaintenance =
    workspaceRejected || options.resumeWorkspaceRequests === false
      ? null
      : startWorkspaceTransferMaintenance();

  // Keep the update-check cache warm while the service runs, so surfaces that
  // must never block on the network (the CLI's passive nudge, the Settings
  // drawer) read a recent answer. Start only after the listener binds: a failed
  // boot must not leave an update request racing a replacement server.
  //
  // Two opt-outs of DIFFERENT strengths, not duplicates:
  //   WORKTABLE_NO_UPDATE_CHECK (env) kills ALL checks, including the manual
  //     Settings/CLI paths — enforced inside checkForUpdate itself.
  //   settings.updates.autoCheck === false disables only these BACKGROUND
  //     checks; the manual path (GET /version, explicit CLI check) still runs.
  // autoCheck is re-read each tick so toggling it in Settings takes effect
  // without a restart.
  if (updateCheckSupported() && !updateCheckDisabled()) {
    stopUpdateCheckScheduler = startBackgroundUpdateCheckScheduler();
  }
  // Process-wide; samples while requests or socket frames arrive, idles otherwise.
  startEventLoopLagSampler();

  // Build the search index while the server is quiet, not on the first search.
  // It is kept on disk, so a start re-reads only what changed.
  if (!workspaceRejected) keepSearchIndexOnDisk(true);
  const stopSearchWarmup = workspaceRejected
    ? () => Promise.resolve()
    : startSearchWarmup();
  endServicesPhase();

  const displayHost = hostname && hostname !== "0.0.0.0" ? hostname : "localhost";
  // Print the actual bound port (server.port), not the requested `port` arg:
  // when called with port 0 the OS assigns an ephemeral port, and the old
  // banner cosmetically printed 0.
  console.log(`[Worktable server] running on http://${displayHost}:${server.port}`);

  // Exposure notice: when bound non-loopback (or the exposure flag is set), the
  // server is reachable from other machines. Covers the background-service path
  // too. Shared constant with the CLI banners (see exposure-notice.ts), and
  // suppressed when the operator has declared HTTPS is terminated upstream.
  const exposed =
    (hostname !== undefined && !isLoopbackBindHost(hostname)) ||
    process.env["WORKTABLE_REQUIRE_AUTH"] === "1";
  if (exposed && !tlsTerminatedUpstream()) {
    console.warn(`[Worktable server] ${REACHABLE_NETWORK_NOTICE}`);
  }

  // Desktop reads its bundled server's stdout and verifies the instance as
  // soon as this line arrives, instead of waiting for its next poll.
  const hostInstance = process.env["WORKTABLE_HOST_INSTANCE_TOKEN"]?.trim();
  if (hostInstance) {
    console.log(`WORKTABLE_READY ${JSON.stringify({ port: server.port, instance: hostInstance })}`);
  }

  // Bun owns the listening socket, but Worktable also starts filesystem and
  // derived-state services. Make stop() the lifecycle boundary for both so a
  // supervised restart or test cannot leave work running against a later
  // workspace/app-storage provider.
  const stopSocket = server.stop.bind(server);
  let stopPromise: Promise<void> | null = null;
  server.stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;

    // Cancel sources synchronously, even when a caller intentionally does not
    // await stop(). The returned promise drains work that was already running.
    stopWorkspaceSafetyHandler()
    credentialTimerStopped = true;
    if (credentialTimer) clearInterval(credentialTimer);
    credentialTimer = null;
    const searchWarmupStopping = stopSearchWarmup();
    const grokBotStopping = stopGrokBot();
    stopAutoReplyNotices();
    stopDerivedSweeps();
    const contentsBackgroundStopping = stopContentsBackground();
    const mcpEventsStopping = stopMcpEvents();
    const cloudTasksStopping = stopCloudTasks();
    watcher.stop({ flushPending: true });
    const documentFilesystemStopping = documentFilesystemCoordinator
      .stop()
      .finally(() => {
        stopWorkspaceChangeHandler?.();
        stopWorkspaceChangeHandler = null;
      });
    flushWidgetChangeCoalescer();
    const stopUpdateChecks = stopUpdateCheckScheduler;
    const updateChecksStopping = stopUpdateChecks?.() ?? Promise.resolve();
    stopUpdateCheckScheduler = null;
    const stopTransfers = stopWorkspaceTransferMaintenance;
    stopWorkspaceTransferMaintenance = null;
    const transfersStopping = stopTransfers?.() ?? Promise.resolve();
    if (retentionBootTimer) clearTimeout(retentionBootTimer);
    retentionBootTimer = null;
    if (retentionSweepTimer) clearInterval(retentionSweepTimer);
    retentionSweepTimer = null;
    setDeletedItemsRunner(null);
    if (recordReconcileSweepTimer) clearInterval(recordReconcileSweepTimer);
    recordReconcileSweepTimer = null;
    if (lintRetirementTimer) clearTimeout(lintRetirementTimer);
    lintRetirementTimer = null;
    // An in-flight pass stops at its next annotation; wait only for that.
    lintRetirementStopping = true;
    const lintStopping = lintRetirementRun ?? Promise.resolve();
    if (lifetimeBootTimer) clearTimeout(lifetimeBootTimer);
    if (lifetimeSweepTimer) clearInterval(lifetimeSweepTimer);
    lifetimeBootTimer = null;
    lifetimeSweepTimer = null;
    lifetimeSweepStopping = true;
    const lifetimeStopping = lifetimeSweepRun ?? Promise.resolve();

    stopPromise = (async () => {
      const shutdownErrors: unknown[] = [];
      const settle = async (work: () => Promise<unknown>): Promise<void> => {
        try {
          await work();
        } catch (err) {
          shutdownErrors.push(err);
        }
      };
      try {
        // A server lifecycle cannot remain half-alive behind an indefinitely
        // open upgraded connection. Worktable drains its own durable work
        // below, so the listener boundary itself is always force-closed.
        await settle(() => stopSocket(true));
        await settle(() => closePreviewBrowsers());
        await settle(stopLinked);
        await settle(() => grokBotStopping);
        await settle(() => mcpEventsStopping);
        await settle(() => contentsBackgroundStopping);
        await settle(() => cloudTasksStopping);
        await settle(stopBackupNotifier);
        await settle(stopProfileReporter);
        await settle(stopStorageLimits);
        await settle(stopStorageAccounting);
        await settle(() => credentialCheck ?? Promise.resolve());
        credentialSockets.clear();
        await settle(async () => {
          await documentFilesystemStopping;
          // The coordinator can deliver a widget after the synchronous pass
          // above while it drains an earlier async document handler.
          flushWidgetChangeCoalescer();
          await drainWorkspaceChanges();
          await drainServerTasks();
        });
        await settle(() => yjsManager.shutdown());
        // Revisions only go up across restarts if the last ones are kept.
        await settle(() => savePendingList());
        // How far each member had read.
        await settle(() => saveThreadPlaces());
        // What each agent last saw of its skills, so a change shows once.
        await settle(() => saveSkillSeenMarks());
        await settle(() => shutdownAnalytics());
        await settle(async () => {
          await drainWorkspaceChanges();
          await drainServerTasks();
        });
        // Finish link upkeep the last changes set off, and keep the last uses
        // that views noted in memory.
        await settle(() => settleShareLinkReconciles());
        await settle(async () => flushShareLinkUse());
        await settle(async () => closeVisitorCommentStores());
        await settle(() => lintStopping);
        await settle(() => lifetimeStopping);
        await settle(() => transfersStopping);
        await settle(() => updateChecksStopping);
        await settle(() => searchWarmupStopping);
        await settle(() => recordIndex.whenIdle());
        try {
          recordIndex.stop();
        } catch (err) {
          shutdownErrors.push(err);
        }
        try {
          keepSearchIndexOnDisk(false);
        } catch (err) {
          shutdownErrors.push(err);
        }
      } finally {
        if (activeServer === server) {
          activeServer = null;
          setWorkspaceReplacementExecutor(null);
          setWorkspaceExportFlush(null);
          setWorkspaceExportSnapshot(null);
        }
      }
      if (shutdownErrors.length === 1) throw shutdownErrors[0];
      if (shutdownErrors.length > 1) {
        throw new AggregateError(shutdownErrors, "Worktable server shutdown failed");
      }
    })();
    return stopPromise;
  };

  const replacementPort = server.port;
  setWorkspaceReplacementExecutor((replacement) => {
    setTimeout(() => {
      void (async () => {
        let transaction: Awaited<
          ReturnType<typeof beginPreparedWorkspaceReplacement>
        > | null = null
        try {
          await stopWorkspaceRequestAdmissionAndDrain();
          await waitForActiveWorkspaceExports();
          // Stop and flush every accepted writer before checking the reviewed tree.
          await server.stop();
          const destinationContentCheckpoint =
            replacement.expectedDestinationContentCheckpoint ??
            ((replacement.options?.destinationCheckpointPaths ?? replacement.options?.checkpointPaths) === "local"
              ? (await calculateLocalWorkspaceContentCheckpoints(
                  getWorkspaceRoot()
                )).workspaceContentCheckpoint
              : await calculateWorkspaceContentCheckpoint(getWorkspaceRoot()));
          await workspaceReplacementAfterCheckpointHookForTests?.();
          transaction = await beginPreparedWorkspaceReplacement(
            replacement.stagingPath,
            replacement.backupPath,
            replacement.contentCheckpoint,
            destinationContentCheckpoint,
            replacement.options
          );
          retireWorkspaceDerivedFiles();
          await notifyWorkspaceChangeAndWaitOrThrow({
            type: "workspaceReset",
          });
          replacementRestartInProgress = true;
          try {
            workspaceReplacementRestartHookForTests?.("replacement");
            startServer(replacementPort, hostname, {
              resumeWorkspaceRequests: false,
              replacementRestart: true,
            });
          } finally {
            replacementRestartInProgress = false;
          }
          await transaction.commit();
        } catch (error) {
          let failure = error;
          let recoveryIncomplete = false;
          try {
            if (transaction && activeServer) await activeServer.stop();
            await transaction?.rollback();
            if (transaction) {
              retireWorkspaceDerivedFiles();
              await notifyWorkspaceChangeAndWaitOrThrow({
                type: "workspaceReset",
              });
            }
            if (!activeServer) {
              recoverWorkspaceRootBeforeReplacementRestart();
              replacementRestartInProgress = true;
              try {
                workspaceReplacementRestartHookForTests?.("rollback");
                startServer(replacementPort, hostname, {
                  resumeWorkspaceRequests: false,
                  replacementRestart: true,
                });
              } finally {
                replacementRestartInProgress = false;
              }
            }
          } catch (recoveryError) {
            recoveryIncomplete = true;
            failure = new AggregateError(
              [error, recoveryError],
              "workspace replacement and rollback restart failed"
            );
          }
          try {
            await replacement.onFailed(failure, { recoveryIncomplete });
          } catch (statusError) {
            console.error(
              "[Worktable] workspace replacement rolled back, but failure status finalization failed:",
              logError(statusError)
            );
          } finally {
            if (recoveryIncomplete) {
              // The listener is already closed and no in-process retry can
              // safely reconstruct every server-owned subsystem. Exit
              // nonzero only after the durable import job records failure so
              // Desktop/systemd/container supervisors can restart into boot
              // recovery instead of observing a live but permanently inert
              // Worktable process.
              terminateAfterWorkspaceReplacementRecoveryFailure(failure);
            }
            if (!recoveryIncomplete && activeServer) {
              resumeWorkspaceRequestAdmission();
              enableWorkspaceTransferMaintenance();
            }
          }
          return;
        }
        // This work belongs after the irreversible commit, outside rollback handling.
        // Keep admission closed on failure so boot recovery can finish it durably.
        try {
          await replacement.onCommitted?.();
        } catch (error) {
          try {
            await activeServer?.stop();
          } finally {
            terminateAfterWorkspaceReplacementRecoveryFailure(error);
          }
          return;
        }
        resumeWorkspaceRequestAdmission();
        try {
          await replacement.onSucceeded();
        } catch (error) {
          // The swap is already committed and must never be presented as a
          // rollback. Boot recovery can reconcile the durable "replacing" job
          // if this final app-data status write fails.
          console.error(
            "[Worktable] workspace replacement committed, but status finalization failed:",
            logError(error)
          );
        } finally {
          enableWorkspaceTransferMaintenance();
        }
      })();
    }, 250);
  });
  setWorkspaceExportFlush(async () => {
    // Reconcile already-observed filesystem edits before persisting loaded
    // Rich Docs. Otherwise a stale in-memory room can overwrite a newer disk
    // edit that is still waiting in the watcher's debounce queue.
    watcher.flushPending();
    await documentFilesystemCoordinator.drain();
    await drainWorkspaceChanges();
    // A coordinator-delivered HTML event settles after scheduling this
    // coalescer. Materialize that delayed version work before the snapshot.
    flushWidgetChangeCoalescer();
    await drainServerTasks();
    await yjsManager.flushAllPersists();
    await drainWorkspaceChanges();
    await drainServerTasks();
    // Read places save in the background; an export carries the latest.
    await saveThreadPlaces();
  });
  setWorkspaceExportSnapshot(async (capture) => {
    await stopWorkspaceMutationsAndDrain();
    let resumeYjs: (() => void) | null = null;
    try {
      resumeYjs = yjsManager.pauseWorkspaceMutations();
      return await capture();
    } finally {
      try {
        resumeYjs?.();
      } finally {
        resumeWorkspaceRequestAdmission();
      }
    }
  });

  return server;
}

/**
 * What the server executable does when run: a maintenance command named on
 * its command line, or else the server (server-entry.ts).
 */
export async function runServerMain(): Promise<void> {
  try {
    const handled = await runServerMaintenance(process.argv);
    if (!handled) {
      const port = parseInt(process.env["PORT"] ?? "7480", 10);
      startServer(port, process.env["HOST"]);
    }
  } catch (err) {
    console.error(`[Worktable server] ${(err as Error).message}`);
    process.exit(1);
  }
}

// Auto-start when run directly
if (import.meta.main) await runServerMain();

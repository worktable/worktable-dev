import {
  noteAgentPairedForSetup,
  OWNER_SETUP_KEY,
  setupKeyForIdentity,
} from "../personal-setup.ts";
import { teamsEnabled } from "../team-database.ts"
import { findTeamMemberById } from "../team-members.ts"
import { identityForTeamMember } from "../team-identity.ts"
import {
  registerTeamPairing,
  bindTeamPairingCredential,
  retireFailedTeamPairingCredential,
  requireTeamPairingAdministrator,
  finalizeTeamCredentialRotation,
  teamPairingMember,
} from "../team-pairing.ts"
import {
  requireTeamAgentAdministrator,
  requireTeamHuman,
  resolveTeamAgentCredential,
  TeamAccessError,
} from "../team-policy.ts"
import { basename } from "node:path"
import { Hono, type Context } from "hono"
import { requestSource } from "../request-source.ts"
import {
  type AgentAccess,
  type AgentConnectionTarget,
  AGENT_PLATFORMS,
  type AgentPlatformId,
  CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  DEFAULT_AGENT_ACCESS,
  DEFAULT_AGENT_TOKEN_SCOPES,
  platformForClient,
  scopesForAccess,
} from "@worktable/types"
import { ownerIdentity, requireAgentManager } from "../auth.ts"
import {
  CONNECTOR_PROGRESS_EVENTS,
  completePairingSession,
  createPairingSession,
  getPairingTarget,
  getPairingSession,
  recordPairingProgress,
  redeemPairingSession,
  remoteMcpUrl,
  attachPairingToken,
  type ConnectorProgressEvent,
  type PairingTarget,
} from "../pairing-store.ts";
import {
  createToken,
  finalizeAgentTokenRotation,
  hasScope,
  isValidScope,
  listTokens,
  revokeToken,
  tokenIdFromToken,
  verifyToken,
} from "../token-store.ts";
import {
  listParticipantBindings,
  resolveParticipant,
} from "../participant-store.ts";
import {
  agentConnectionIdFor,
  upsertAgentConnection,
} from "../agent-connection-store.ts";
import {
  ConnectionRequestLimitError,
  createConnectionRequest,
  getConnectionRequest,
  pollConnectionRequest,
  settleConnectionRequest,
  type ConnectionRequestTarget,
} from "../connection-request-store.ts";
import { readSpace } from "../store.ts";
import { ensureWorkspaceManifest, getWorkspaceRoot } from "../workspace.ts";
import { hostedAgentBase, isHosted } from "../hosted.ts";
import { resolveOrigin } from "./system.ts";

// ============================================================
// Pairing API (remote agent connect)
// ============================================================
//
// Two trust surfaces on one router, deliberately split:
//
//   Owner surface (create, status): the same gate stack as /api/tokens —
//   creating a pairing IS minting a token, one redemption later. Bare local
//   requests act as owner; exposed installs demand a session cookie or a
//   tokens:manage bearer.
//
//   Connector surface (target, redeem, complete, progress): target/redeem/
//   progress use the pairing code; reliable completion additionally requires
//   the exact minted bearer. These calls come from the remote agent machine,
//   so this router must be mounted OUTSIDE the global /api/* identity
//   middleware (like /api/mcp), or exposed installs would 401 the redeem that
//   is the entire point of the flow.
//
// The minted credential is always a scoped local wt_ token (never owner),
// minted in-process here — the /api/tokens mint gate is not involved, and
// pairing scopes are capped below owner ("*"/tokens:manage are refused), so
// a leaked pairing code is at worst a content-scoped agent credential.

/**
 * A pairing-minted token must stay below owner/token-management power. This
 * is a GRANT check, not a literal blocklist: "*", "tokens:manage", and
 * "tokens:*" all satisfy hasScope(..., "tokens:manage") and are refused.
 */
function scopeGrantsOwnerPower(scope: string): boolean {
  return hasScope([scope], "tokens:manage");
}

const SUPPORTED_CLIENTS = new Set<string>(CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS);
const AGENT_ADAPTER_ID = /^[a-z][a-z0-9-]{0,63}$/;
const AGENT_ADAPTER_INSTALLATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

// Redemption is guarded by a lockout window instead of per-IP limiting (the
// server often sits behind a tunnel that collapses client IPs): too many
// failed code presentations and the code surface refuses everyone until the
// window drains. Codes carry 50 bits, so online guessing is hopeless anyway;
// this bounds log noise and probing.
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES_PER_WINDOW = 30;
let codeFailures: number[] = [];

function codeSurfaceLocked(): boolean {
  const cutoff = Date.now() - FAILURE_WINDOW_MS;
  codeFailures = codeFailures.filter((at) => at > cutoff);
  return codeFailures.length >= MAX_FAILURES_PER_WINDOW;
}

function recordCodeFailure(): void {
  codeFailures.push(Date.now());
}

/** Test seam: the lockout window is process-global state. */
export function resetPairingRateLimitForTests(): void {
  codeFailures = [];
}

function sanitizeHostname(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .trim()
    .replace(/[^\w.-]/g, "")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

function parseClient(value: unknown): { ok: boolean; client: string | null } {
  if (value === undefined || value === null) return { ok: true, client: null };
  if (typeof value === "string" && SUPPORTED_CLIENTS.has(value)) {
    return { ok: true, client: value };
  }
  return { ok: false, client: null };
}

function parseAgentAdapterTarget(value: unknown):
  | {
      ok: true;
      target: Extract<PairingTarget, { kind: "agent-adapter" }>;
    }
  | { ok: false; error: string } {
  if (!value || typeof value !== "object") {
    return { ok: false, error: "target must be an object" };
  }
  const target = value as Record<string, unknown>;
  if (
    target.kind !== "agent-adapter" ||
    typeof target.adapter !== "string" ||
    !AGENT_ADAPTER_ID.test(target.adapter)
  ) {
    return {
      ok: false,
      error:
        "adapter must be a lowercase agent-adapter identifier (letters, digits, and hyphens)",
    };
  }
  if (
    typeof target.participantName !== "string" ||
    target.participantName.trim().length === 0 ||
    target.participantName.trim().length > 100
  ) {
    return { ok: false, error: "participantName must be 1–100 characters" };
  }
  if (
    target.defaultSpaceId !== undefined &&
    (typeof target.defaultSpaceId !== "string" ||
      target.defaultSpaceId.trim().length === 0)
  ) {
    return { ok: false, error: "defaultSpaceId must be a non-empty string" };
  }
  return {
    ok: true,
    target: {
      kind: "agent-adapter",
      adapter: target.adapter,
      participantName: target.participantName.trim(),
      ...(typeof target.defaultSpaceId === "string"
        ? { defaultSpaceId: target.defaultSpaceId.trim() }
        : {}),
    },
  };
}

/**
 * A platform's name, or with the machine added when another participant
 * already has it, so a message addressed by name still finds one agent.
 */
async function defaultAgentName(
  platform: AgentPlatformId,
  machine: string | null
): Promise<string> {
  const name = AGENT_PLATFORMS[platform].name;
  const taken = new Set(
    (await listParticipantBindings()).map(({ participant }) =>
      participant.name.toLocaleLowerCase()
    )
  );
  if (!taken.has(name.toLocaleLowerCase())) return name;
  const withMachine = machine ? `${name} (${machine})` : undefined;
  if (withMachine && !taken.has(withMachine.toLocaleLowerCase())) {
    return withMachine;
  }
  for (let n = 2; ; n += 1) {
    const numbered = `${name} ${n}`;
    if (!taken.has(numbered.toLocaleLowerCase())) return numbered;
  }
}

function parseAccess(value: unknown): AgentAccess | undefined | false {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const access = value as Record<string, unknown>;
  return typeof access.threads === "boolean" &&
    typeof access.read === "boolean" &&
    typeof access.edit === "boolean"
    ? { threads: access.threads, read: access.read, edit: access.edit }
    : false;
}

/**
 * Where an agent reaches this Worktable. On Cloud that is the workspace's
 * agent address from the gateway, which routes an agent's own credential;
 * elsewhere the Worktable's public origin.
 */
function agentEndpoint(c: Context): {
  origin: string;
  originSource: ReturnType<typeof resolveOrigin>["originSource"];
  mcpUrl: string;
} {
  const base = hostedAgentBase(c.req.raw);
  if (base) {
    return { origin: base, originSource: "resource", mcpUrl: `${base}/api/mcp` };
  }
  const { origin, originSource } = resolveOrigin(c);
  return { origin, originSource, mcpUrl: remoteMcpUrl(origin) };
}

/**
 * The person who approved a pairing, as the thread member they post as. With
 * Teams that is the approving member; a one-person Worktable has its owner.
 */
async function approvingMemberId(sessionId: string): Promise<string | undefined> {
  if (teamsEnabled()) {
    const member = teamPairingMember(sessionId);
    if (!member) return undefined;
    return (
      await resolveParticipant(identityForTeamMember(member), {
        initialName: member.name,
      })
    ).participant.id;
  }
  // A hosted Worktable that is not yet a Team has no local owner to name.
  if (isHosted()) return undefined;
  return (await resolveParticipant(ownerIdentity())).participant.id;
}

// ---- Owner surface -------------------------------------------------------

const ownerSurface = new Hono();
ownerSurface.use("*", requireAgentManager());

// POST /api/pairing — create a pairing session. The code is shown exactly
// once; only its hash persists.
ownerSurface.post("/", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    client?: unknown;
    agentId?: unknown;
    displayName?: unknown;
    scopes?: unknown;
    target?: unknown;
    access?: unknown;
    icon?: unknown;
  } | null;

  const access = parseAccess(body?.access);
  // An icon chosen before the agent connects; it applies to the new agent.
  if (
    body?.icon !== undefined &&
    body.icon !== null &&
    (typeof body.icon !== "string" ||
      body.icon.length > 64 ||
      !ICON_NAME.test(body.icon))
  ) {
    return c.json(
      { error: "icon must be an icon name or null", code: "BAD_REQUEST" },
      400
    );
  }
  const icon = typeof body?.icon === "string" ? { icon: body.icon } : {};
  if (access === false) {
    return c.json(
      {
        error: "access must have boolean threads, read, and edit",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  if (access && body?.scopes !== undefined) {
    return c.json(
      {
        error: "access and scopes cannot both be supplied",
        code: "BAD_REQUEST",
      },
      400
    );
  }

  if (body?.client !== undefined && body?.target !== undefined) {
    return c.json(
      {
        error: "client and target cannot both be supplied",
        code: "BAD_REQUEST",
      },
      400
    );
  }

  let target: Extract<PairingTarget, { kind: "agent-adapter" }> | undefined;
  if (body?.target !== undefined) {
    const parsed = parseAgentAdapterTarget(body.target);
    if (!parsed.ok) {
      return c.json({ error: parsed.error, code: "BAD_REQUEST" }, 400);
    }
    target = parsed.target;
    if (target.defaultSpaceId) {
      const space = await readSpace(target.defaultSpaceId);
      if (!space.data) {
        return c.json(
          {
            error: "defaultSpaceId must identify an existing Space",
            code: "BAD_REQUEST",
          },
          400
        );
      }
    }
    if (body.scopes !== undefined) {
      return c.json(
        {
          error: "choose an always-on agent's access with access, not scopes",
          code: "BAD_REQUEST",
        },
        400
      );
    }
    if (access && !access.threads) {
      return c.json(
        {
          error: "an always-on agent needs threads: that is how it receives messages",
          code: "BAD_REQUEST",
        },
        400
      );
    }
  }

  const { ok: clientOk, client } = parseClient(target ? null : body?.client);
  if (!clientOk) {
    return c.json(
      {
        error: `client must be one of: ${[...SUPPORTED_CLIENTS].join(", ")}`,
        code: "BAD_REQUEST",
      },
      400
    );
  }

  const displayName =
    !target && typeof body?.displayName === "string"
      ? body.displayName.trim()
      : undefined;
  if (
    !target &&
    body?.displayName !== undefined &&
    (!displayName || displayName.length > 100)
  ) {
    return c.json(
      {
        error: "displayName must be 1–100 characters",
        code: "BAD_REQUEST",
      },
      400
    );
  }

  let scopes = target
    ? scopesForAccess(access || DEFAULT_AGENT_ACCESS)
    : access
      ? scopesForAccess(access)
      : [...DEFAULT_AGENT_TOKEN_SCOPES];
  if (scopes.length === 0) {
    return c.json(
      { error: "choose at least one kind of access", code: "BAD_REQUEST" },
      400
    );
  }
  if (body?.scopes !== undefined) {
    if (
      !Array.isArray(body.scopes) ||
      body.scopes.length === 0 ||
      !body.scopes.every((s) => typeof s === "string" && isValidScope(s))
    ) {
      return c.json(
        {
          error: "scopes must be a non-empty array of scope strings",
          code: "BAD_REQUEST",
        },
        400
      );
    }
    const forbidden = body.scopes.find(scopeGrantsOwnerPower);
    if (forbidden) {
      // Pairing mints on code possession alone, so it is capped to content
      // scopes. Owner-power tokens go through the explicit mint UI instead.
      return c.json(
        {
          error: `scope not allowed for pairing: ${forbidden}`,
          code: "BAD_REQUEST",
        },
        400
      );
    }
    scopes = body.scopes;
  }
  // Check the agent before saving a session the caller could never use.
  if (teamsEnabled() && body?.agentId !== undefined) {
    if (typeof body.agentId !== "string")
      return c.json(
        { error: "agentId must identify a registered agent", code: "BAD_REQUEST" },
        400
      );
    requireTeamAgentAdministrator(body.agentId, c.get("identity"));
  }

  const { origin, originSource, mcpUrl } = agentEndpoint(c);
  const { code, session } = await createPairingSession({
    client,
    target: target
      ? { ...target, ...icon }
      : {
          kind: "mcp-client",
          client,
          ...(displayName ? { displayName } : {}),
          ...icon,
        },
    scopes,
    mcpUrl,
  });

  if (teamsEnabled()) {
    registerTeamPairing(
      session.id,
      {
        expiresAt: session.expiresAt,
        name: target?.participantName ?? displayName ?? client ?? "Agent",
        platform: target?.adapter ?? client ?? "agent",
        mode: target ? "always-on" : "on-demand",
        ...(typeof body?.agentId === "string" ? { agentId: body.agentId } : {}),
      },
      c.get("identity")
    )
  }
  return c.json(
    {
      id: session.id,
      code,
      expiresAt: session.expiresAt,
      mcpUrl,
      client,
      target: session.target,
      scopes,
      serverOrigin: origin,
      // Surfaced so the UI can warn when the origin was merely inferred — a
      // loopback or request-derived origin is usually wrong for a REMOTE agent.
      originSource,
    },
    201
  );
});

// GET /api/pairing/:id — status polling for the Settings flow.
ownerSurface.get("/:id", async (c) => {
  if (teamsEnabled()) requireTeamPairingAdministrator(c.req.param("id"), c.get("identity"));
  const session = await getPairingSession(c.req.param("id"));
  if (!session) {
    return c.json(
      { error: "Pairing session not found", code: "NOT_FOUND" },
      404
    );
  }
  return c.json(session);
});

// ---- Code surface --------------------------------------------------------

export const pairingRouter = new Hono();

// POST /api/pairing/target — resolve the server-selected client without
// consuming its single-use code so local preflight remains precise.
pairingRouter.post("/target", async (c) => {
  if (codeSurfaceLocked()) {
    return c.json(
      { error: "Too many attempts, try again later", code: "RATE_LIMITED" },
      429
    );
  }
  const body = (await c.req.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  if (!body || typeof body.code !== "string" || body.code.trim().length === 0) {
    return c.json({ error: "code is required", code: "BAD_REQUEST" }, 400);
  }

  const result = await getPairingTarget(body.code);
  if (!result.ok) {
    if (result.reason === "not_found") recordCodeFailure();
    return c.json(
      {
        error:
          result.reason === "not_found"
            ? "Unknown or invalid code"
            : result.reason === "expired"
              ? "Pairing code expired. Create a new one in Settings."
              : "Pairing code already used. Create a new one in Settings.",
        code:
          result.reason === "not_found"
            ? "INVALID_CODE"
            : result.reason === "expired"
              ? "EXPIRED"
              : "ALREADY_REDEEMED",
      },
      result.reason === "not_found" ? 404 : 410
    );
  }
  // Where the code connects and the Worktable's name, so the connector can
  // give it its own entry in each client before the code is used.
  return c.json({
    client: result.client,
    mcpUrl: result.mcpUrl,
    name: ensureWorkspaceManifest().name,
  });
});

// POST /api/pairing/redeem — the connector trades the code for the endpoint
// plus a freshly minted scoped bearer. Single-use.
pairingRouter.post("/redeem", async (c) => {
  if (codeSurfaceLocked()) {
    return c.json(
      { error: "Too many attempts, try again later", code: "RATE_LIMITED" },
      429
    );
  }
  const body = (await c.req.json().catch(() => null)) as {
    code?: unknown;
    hostname?: unknown;
    installationId?: unknown;
    client?: unknown;
    detectedClient?: unknown;
    all?: unknown;
  } | null;
  if (!body || typeof body.code !== "string" || body.code.trim().length === 0) {
    return c.json({ error: "code is required", code: "BAD_REQUEST" }, 400);
  }

  const hostname = sanitizeHostname(body.hostname);
  // Two distinct client signals so the token label can mirror what actually
  // gets installed: `client` is an explicit --client override (wins over the
  // pairing's choice, because the connector installs it), `detectedClient` is
  // the connector's single-detection hint (only used when neither the flag
  // nor the pairing named a client). `all` installs every detected client, so
  // the label falls back to the generic agent@host that every --all run
  // rewrites consistently.
  const { ok: clientOk, client: explicitClient } = parseClient(body.client);
  const { ok: detectedOk, client: detectedClient } = parseClient(
    body.detectedClient
  );
  if (!clientOk || !detectedOk) {
    return c.json(
      {
        error: `client must be one of: ${[...SUPPORTED_CLIENTS].join(", ")}`,
        code: "BAD_REQUEST",
      },
      400
    );
  }
  const installAll = body.all === true;
  const hasClientOverrides =
    body.client !== undefined ||
    body.detectedClient !== undefined ||
    installAll;
  const target = await getPairingTarget(body.code);
  const pendingAdapterTarget =
    target.ok && target.target.kind === "agent-adapter" ? target.target : null;
  const adapterPairing = pendingAdapterTarget !== null;
  const installationId =
    typeof body.installationId === "string" ? body.installationId.trim() : "";
  if (adapterPairing && !AGENT_ADAPTER_INSTALLATION_ID.test(installationId)) {
    return c.json(
      {
        error:
          "installationId is required for an agent adapter and must be a stable opaque identifier",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  if (hasClientOverrides && adapterPairing) {
    return c.json(
      {
        error: "client overrides are not valid for an agent adapter",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  if (adapterPairing && pendingAdapterTarget.defaultSpaceId) {
    const space = await readSpace(pendingAdapterTarget.defaultSpaceId);
    if (!space.data) {
      return c.json(
        {
          error:
            "The agent's home Space no longer exists. Create a new pairing for an existing Space.",
          code: "PAIRING_TARGET_UNAVAILABLE",
        },
        409
      );
    }
  }

  const result = await redeemPairingSession(body.code, {
    hostname,
    client: installAll
      ? null
      : (explicitClient ??
        (target.ok ? target.client : null) ??
        detectedClient),
    ...(installAll ? { all: true } : {}),
    ...(adapterPairing ? { installationId } : {}),
  });
  if (!result.ok) {
    if (result.reason === "not_found") {
      recordCodeFailure();
      return c.json(
        { error: "Unknown or invalid code", code: "INVALID_CODE" },
        404
      );
    }
    // Expired and already-redeemed both mean "this code will never work
    // again" — 410 tells the connector to have the user start over.
    return c.json(
      {
        error:
          result.reason === "expired"
            ? "Pairing code expired. Create a new one in Settings."
            : "Pairing code already used. Create a new one in Settings.",
        code: result.reason === "expired" ? "EXPIRED" : "ALREADY_REDEEMED",
      },
      410
    );
  }

  const session = result.session;
  const adapterTarget =
    session.target.kind === "agent-adapter" ? session.target : null;
  if (adapterTarget && hasClientOverrides) {
    await recordPairingProgress(
      body.code,
      "failed_no_config",
      "Agent-adapter pairing does not accept MCP client overrides."
    );
    return c.json(
      {
        error: "client overrides are not valid for an agent adapter",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  // The label mirrors the connector's install decision exactly (it installs
  // explicit ?? pairing's choice ?? detected; --all installs the detected
  // set, which only the generic label rewrites consistently).
  const labelClient = installAll
    ? null
    : (explicitClient ?? session.requestedClient ?? detectedClient);
  // What the connector should install when not --all: the explicit override
  // wins over the pairing's choice, since that is what the flag means.
  const client = installAll
    ? null
    : (explicitClient ?? session.requestedClient);
  // Generic MCP clients retain the historical hostname identity. Agent
  // adapters supply their own persisted, collision-resistant installation
  // identity because hostnames are neither unique nor stable across
  // containers and copied machines.
  const host = hostname ?? `unknown-${session.id.slice(0, 6)}`;
  const agentLabel = adapterTarget
    ? `${adapterTarget.adapter}@${installationId}`
    : `${labelClient ?? "agent"}@${host}`;
  // Mint without revoking the previous same-label credential. The connector
  // may still need to restore that credential-bearing config if installation
  // or verification fails. Authenticated completion finalizes the rotation.
  const { token, metadata } = await createToken({
    agent: agentLabel,
    scopes: session.scopes,
  });
  // The pairing's name only names a new agent. Reconnecting an installation
  // keeps the name its owner gave it, and the adapter learns that name here.
  let participantName = adapterTarget?.participantName;
  // The thread member who approved this agent. An adapter that acts on its
  // own machine takes direction from this person unless its operator opts
  // into more.
  let ownerMemberId: string | undefined;
  let teamBinding: ReturnType<typeof bindTeamPairingCredential> | null = null;
  try {
    if (teamsEnabled()) {
      const previousCredentialKeys = (await listTokens())
        .filter(
          (token) =>
            !token.revokedAt &&
            token.id !== metadata.id &&
            token.agent === metadata.agent &&
            token.workspace === metadata.workspace
        )
        // Oldest first, so the installation's newest credential comes last.
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((token) => token.principal.id);
      teamBinding = bindTeamPairingCredential(session.id, metadata.principal.id, {
        previousCredentialKeys,
        icon: session.target.icon ?? null,
      });
    }
    await attachPairingToken(session.id, metadata.id, teamBinding
      ? { ...teamBinding, credentialKey: metadata.principal.id }
      : undefined);
    if (adapterTarget) {
      participantName = (
        await resolveParticipant(
          teamsEnabled() ? resolveTeamAgentCredential(metadata)! : { agent: metadata.agent, principal: metadata.principal },
          {
            initialName: adapterTarget.participantName,
            defaultSpaceId: adapterTarget.defaultSpaceId ?? null,
          }
        )
      ).participant.name;
      ownerMemberId = await approvingMemberId(session.id);
    }
  } catch {
    const setupTarget = adapterTarget
      ? "the adapter participant"
      : "the pairing credential";
    await revokeToken(metadata.id).catch(() => false);
    if (teamBinding) retireFailedTeamPairingCredential(teamBinding, metadata.principal.id);
    await recordPairingProgress(
      body.code,
      "failed_no_config",
      `Worktable could not establish ${setupTarget}.`
    ).catch(() => undefined);
    return c.json(
      {
        error: `Worktable could not establish ${setupTarget}. Create a new pairing and reconnect.`,
        code: "PARTICIPANT_SETUP_FAILED",
      },
      409
    );
  }

  return c.json({
    mcpUrl: session.mcpUrl,
    token,
    client,
    scopes: session.scopes,
    workspaceName: basename(getWorkspaceRoot()),
    ...(adapterTarget
      ? {
          participantName,
          ...(ownerMemberId ? { ownerMemberId } : {}),
          ...(adapterTarget.defaultSpaceId
            ? { defaultSpaceId: adapterTarget.defaultSpaceId }
            : {}),
        }
      : {}),
  });
});

// POST /api/pairing/complete — reliable, idempotent success commit. Unlike
// best-effort progress, this requires the bearer minted for the exact pairing
// and is safe to retry when the connector loses a response.
pairingRouter.post("/complete", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  if (!body || typeof body.code !== "string" || body.code.trim().length === 0) {
    return c.json({ error: "code is required", code: "BAD_REQUEST" }, 400);
  }

  const authorization = c.req.header("Authorization")?.trim() ?? "";
  const rawToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
  const tokenId = tokenIdFromToken(rawToken);
  if (!tokenId || !(await verifyToken(rawToken))) {
    return c.json(
      { error: "Valid pairing bearer required", code: "UNAUTHORIZED" },
      401
    );
  }

  const metadata = (await listTokens()).find((token) => token.id === tokenId);
  if (!metadata) {
    return c.json(
      {
        error: "Pairing credential is no longer available",
        code: "PAIRING_CREDENTIAL_UNAVAILABLE",
      },
      409
    );
  }

  const result = await completePairingSession(
    body.code,
    tokenId,
    async (session) => {
      if (teamsEnabled()) {
        const identity = resolveTeamAgentCredential(metadata);
        if (!identity?.team?.agentId) throw new TeamAccessError("This agent connection has been revoked");
        await resolveParticipant(identity);
        await finalizeTeamCredentialRotation(tokenId, identity.team.agentId);
        void noteAgentPairedForSetup(setupKeyForIdentity(identity));
        return identity.team.agentId;
      }
      const target = session.target;
      let connectionStored = true;
      let connectionTarget: AgentConnectionTarget;
      const machine = session.redeemedBy?.hostname ?? null;
      if (target.kind === "agent-adapter") {
        const installationId = session.redeemedBy?.installationId;
        if (!installationId) {
          throw new Error(
            "Agent-adapter pairing is missing its installation identity"
          );
        }
        const participant = (
          await resolveParticipant(
            { agent: metadata.agent, principal: metadata.principal },
            {
              initialName: target.participantName,
              defaultSpaceId: target.defaultSpaceId ?? null,
            }
          )
        ).participant;
        connectionTarget = {
          kind: "agent-adapter",
          adapter: target.adapter,
          installationId,
        };
        connectionStored = await upsertAgentConnection({
          target: connectionTarget,
          mode: "always-on",
          participant,
          machine,
          credentialId: tokenId,
          ...(target.icon ? { icon: target.icon } : {}),
        });
      } else {
        const clientId = session.redeemedBy?.all
          ? null
          : (session.redeemedBy?.client ?? session.requestedClient ?? null);
        // The agent's name is its thread name from the start. Like an
        // adapter's, it only names a new agent: reconnecting keeps the name
        // its owner gave it since.
        const participant = (
          await resolveParticipant(
            { agent: metadata.agent, principal: metadata.principal },
            {
              initialName:
                target.displayName ??
                (await defaultAgentName(platformForClient(clientId), machine)),
            }
          )
        ).participant;
        connectionTarget = { kind: "mcp-client", clientId };
        connectionStored = await upsertAgentConnection({
          target: connectionTarget,
          mode: "on-demand",
          participant,
          machine,
          credentialId: tokenId,
          displayName: target.displayName,
          ...(target.icon ? { icon: target.icon } : {}),
        });
      }
      if (!connectionStored) {
        // A newer completion already owns this semantic connection. The
        // superseded bearer must not survive invisibly outside the inventory.
        await revokeToken(tokenId);
        return null;
      }
      await finalizeAgentTokenRotation(tokenId);
      void noteAgentPairedForSetup(OWNER_SETUP_KEY);
      return agentConnectionIdFor(connectionTarget, machine, tokenId);
    }
  );
  if (!result.ok) {
    if (result.reason === "not_found") recordCodeFailure();
    return c.json(
      {
        error:
          result.reason === "not_found"
            ? "Unknown or invalid code"
            : result.reason === "not_redeemed"
              ? "Pairing not redeemed yet"
              : result.reason === "token_mismatch"
                ? "Bearer does not belong to this pairing"
                : "Pairing already failed",
        code:
          result.reason === "not_found"
            ? "INVALID_CODE"
            : result.reason === "not_redeemed"
              ? "NOT_REDEEMED"
              : result.reason === "token_mismatch"
                ? "TOKEN_MISMATCH"
                : "ALREADY_FAILED",
      },
      result.reason === "not_found" ? 404 : 409
    );
  }
  return c.json({ ok: true });
});

// POST /api/pairing/progress — connector install/verify progress, shown live
// in the Settings flow. The (already redeemed) code authenticates.
pairingRouter.post("/progress", async (c) => {
  if (codeSurfaceLocked()) {
    return c.json(
      { error: "Too many attempts, try again later", code: "RATE_LIMITED" },
      429
    );
  }
  const body = (await c.req.json().catch(() => null)) as {
    code?: unknown;
    event?: unknown;
    detail?: unknown;
  } | null;
  if (!body || typeof body.code !== "string" || body.code.trim().length === 0) {
    return c.json({ error: "code is required", code: "BAD_REQUEST" }, 400);
  }
  const event = body.event;
  if (
    typeof event !== "string" ||
    !CONNECTOR_PROGRESS_EVENTS.includes(event as ConnectorProgressEvent)
  ) {
    return c.json(
      {
        error: `event must be one of: ${CONNECTOR_PROGRESS_EVENTS.join(", ")}`,
        code: "BAD_REQUEST",
      },
      400
    );
  }
  if (body.detail !== undefined && typeof body.detail !== "string") {
    return c.json(
      { error: "detail must be a string", code: "BAD_REQUEST" },
      400
    );
  }

  const result = await recordPairingProgress(
    body.code,
    event as ConnectorProgressEvent,
    body.detail as string | undefined
  );
  if (!result.ok) {
    if (result.reason === "not_found") recordCodeFailure();
    return c.json(
      result.reason === "not_found"
        ? { error: "Unknown or invalid code", code: "INVALID_CODE" }
        : { error: "Pairing not redeemed yet", code: "NOT_REDEEMED" },
      result.reason === "not_found" ? 404 : 409
    );
  }

  // failed_no_config and rolled_back are the connector's EXPLICIT assertions
  // that no config retains the minted token. Revoke it rather than let a
  // stranded credential accumulate. Revocation keys ONLY on these explicit
  // events: inferring zero writes from a missing best-effort config_written
  // report could kill a credential that a client still holds.
  // (The code holder already possesses the token, so letting them trigger
  // revocation is de-escalation only.)
  const session = result.session;
  // Code-only progress never retires a previous credential. Only /complete,
  // authenticated by the bearer minted for this exact pairing, may finalize
  // rotation.
  if (
    (event === "rolled_back" || event === "failed_no_config") &&
    session.outcome !== "verified" &&
    session.tokenId &&
    (event === "rolled_back" ||
      !session.events.some((e) => e.event === "config_written"))
  ) {
    await revokeToken(session.tokenId);
    if (teamsEnabled()) {
      // Older sessions lack rollback custody. Retire their credential mapping
      // without assuming that the existing agent was created by this pairing.
      const token = (await listTokens()).find((item) => item.id === session.tokenId);
      const agentId = token
        ? resolveTeamAgentCredential({ ...token, credentialClass: "local" })?.team?.agentId
        : undefined;
      const binding = session.teamBinding ?? (agentId ? { agentId, createdAgent: false } : null);
      const credentialKey = session.teamBinding?.credentialKey ?? token?.principal.id;
      if (binding && credentialKey) retireFailedTeamPairingCredential(binding, credentialKey);
    }
  }

  return c.json({ ok: true });
});

// Owner routes mount last so code-surface POSTs match first; a GET to one of
// those names falls through to the owner-gated :id lookup and 404s there.
// ---- Connection requests: an agent asks, the owner approves --------------

const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function parseRequestTarget(value: unknown): ConnectionRequestTarget | null {
  if (!value || typeof value !== "object") return null;
  const target = value as Record<string, unknown>;
  if (
    target.kind === "agent-adapter" &&
    typeof target.adapter === "string" &&
    AGENT_ADAPTER_ID.test(target.adapter) &&
    typeof target.installationId === "string" &&
    AGENT_ADAPTER_INSTALLATION_ID.test(target.installationId)
  ) {
    return {
      kind: "agent-adapter",
      adapter: target.adapter,
      installationId: target.installationId,
    };
  }
  if (target.kind === "mcp-client") {
    const { ok, client } = parseClient(target.client);
    return ok ? { kind: "mcp-client", client } : null;
  }
  return null;
}

// POST /api/pairing/requests — an agent that knows only this address asks to
// connect. Its owner approves the returned code in Worktable.
/**
 * Anyone may ask, so only an agent's own process may: a browser always
 * sends Origin on a POST, and the loopback CORS policy would otherwise let
 * any page a visitor opens fill the waiting list. JSON only, as well.
 */
function agentRequestOnly(c: Context): Response | null {
  if (c.req.header("Origin") !== undefined) {
    return c.json(
      {
        error: "Agents ask to connect from their own process",
        code: "FORBIDDEN",
      },
      403
    )
  }
  const type = c.req.header("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  return type === "application/json"
    ? null
    : c.json(
        {
          error: "Content-Type must be application/json",
          code: "JSON_REQUIRED",
        },
        415
      )
}

pairingRouter.post("/requests", async (c) => {
  const notJson = agentRequestOnly(c);
  if (notJson) return notJson;
  if (codeSurfaceLocked()) {
    return c.json({ error: "Too many attempts. Try again later.", code: "RATE_LIMITED" }, 429);
  }
  const body = (await c.req.json().catch(() => null)) as {
    target?: unknown;
    hostname?: unknown;
    name?: unknown;
  } | null;
  const target = parseRequestTarget(body?.target);
  if (!target) {
    return c.json(
      {
        error:
          "target must name an agent adapter installation or an MCP client",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 100) : "";
  try {
    const request = await createConnectionRequest({
      source: requestSource(c.req.raw),
      target,
      hostname: sanitizeHostname(body?.hostname),
      suggestedName: name || null,
    });
    const { origin } = resolveOrigin(c);
    const approvalUrl = new URL("/connect", origin);
    approvalUrl.searchParams.set("code", request.userCode);
    return c.json(
      {
        code: request.userCode,
        pollToken: request.pollToken,
        approvalUrl: approvalUrl.href,
        expiresAt: request.expiresAt,
        interval: 2,
      },
      201
    );
  } catch (error) {
    if (error instanceof ConnectionRequestLimitError) {
      return c.json({ error: error.message, code: "RATE_LIMITED" }, 429);
    }
    throw error;
  }
});

// POST /api/pairing/requests/poll — the asking agent waits for its owner.
// Once approved it receives a one-time pairing code and pairs as usual.
pairingRouter.post("/requests/poll", async (c) => {
  const notJson = agentRequestOnly(c);
  if (notJson) return notJson;
  const body = (await c.req.json().catch(() => null)) as {
    pollToken?: unknown;
  } | null;
  if (typeof body?.pollToken !== "string" || !body.pollToken) {
    return c.json({ error: "pollToken is required", code: "BAD_REQUEST" }, 400);
  }
  const { mcpUrl } = agentEndpoint(c);
  const result = await pollConnectionRequest(
    body.pollToken,
    async (target, approval) => {
      const icon = approval.icon ? { icon: approval.icon } : {};
      const { code, session } = await createPairingSession({
        client: target.kind === "mcp-client" ? target.client : null,
        target:
          target.kind === "agent-adapter"
            ? {
                kind: "agent-adapter",
                adapter: target.adapter,
                participantName: approval.displayName,
                ...icon,
              }
            : {
                kind: "mcp-client",
                client: target.client,
                displayName: approval.displayName,
                ...icon,
              },
        scopes: scopesForAccess(approval.access),
        mcpUrl,
      });
      if (teamsEnabled()) {
        const member = approval.teamMemberId
          ? findTeamMemberById(approval.teamMemberId)
          : null
        if (!member)
          throw new TeamAccessError(
            "The approving member is no longer available"
          )
        registerTeamPairing(
          session.id,
          {
            expiresAt: session.expiresAt,
            name: approval.displayName,
            platform:
              target.kind === "agent-adapter"
                ? target.adapter
                : (target.client ?? "agent"),
            mode: target.kind === "agent-adapter" ? "always-on" : "on-demand",
          },
          identityForTeamMember(member)
        )
      }
      return code;
    }
  );
  if (!result) {
    recordCodeFailure();
    return c.json({ error: "Unknown connection request", code: "NOT_FOUND" }, 404);
  }
  return c.json(result);
});

// GET /api/pairing/requests/:code — the owner looks at a waiting agent.
ownerSurface.get("/requests/:code", async (c) => {
  const request = await getConnectionRequest(c.req.param("code"));
  if (!request) {
    return c.json(
      {
        error: "This request expired or was already answered",
        code: "NOT_FOUND",
      },
      404
    );
  }
  return c.json({ request });
});

// POST /api/pairing/requests/:code/approve — with its name, icon, and access.
ownerSurface.post("/requests/:code/approve", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    displayName?: unknown;
    icon?: unknown;
    access?: unknown;
  } | null;
  const displayName =
    typeof body?.displayName === "string" ? body.displayName.trim() : "";
  if (!displayName || displayName.length > 100) {
    return c.json({ error: "displayName must be 1 to 100 characters", code: "BAD_REQUEST" }, 400);
  }
  if (
    body?.icon !== undefined &&
    body.icon !== null &&
    (typeof body.icon !== "string" || body.icon.length > 64 || !ICON_NAME.test(body.icon))
  ) {
    return c.json({ error: "icon must be an icon name or null", code: "BAD_REQUEST" }, 400);
  }
  const access = parseAccess(body?.access);
  if (!access) {
    return c.json(
      {
        error: "access must have boolean threads, read, and edit",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  if (scopesForAccess(access).length === 0) {
    return c.json({ error: "choose at least one kind of access", code: "BAD_REQUEST" }, 400);
  }
  const pending = await getConnectionRequest(c.req.param("code"));
  if (pending?.target.kind === "agent-adapter" && !access.threads) {
    return c.json(
      {
        error: "an always-on agent needs threads: that is how it receives messages",
        code: "BAD_REQUEST",
      },
      400
    );
  }
  const settled = await settleConnectionRequest(c.req.param("code"), {
    ...(teamsEnabled() ? { teamMemberId: requireTeamHuman(c.get("identity")).id } : {}),
    displayName,
    icon: typeof body?.icon === "string" ? body.icon : null,
    access,
  });
  if (!settled) {
    return c.json(
      {
        error: "This request expired or was already answered",
        code: "NOT_FOUND",
      },
      404
    );
  }
  return c.json({ ok: true as const });
});

// POST /api/pairing/requests/:code/deny
ownerSurface.post("/requests/:code/deny", async (c) => {
  const settled = await settleConnectionRequest(c.req.param("code"), null);
  if (!settled) {
    return c.json(
      {
        error: "This request expired or was already answered",
        code: "NOT_FOUND",
      },
      404
    );
  }
  return c.json({ ok: true as const });
});

pairingRouter.route("/", ownerSurface);

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  IN_APP_SIGN_IN,
  SERVER_LISTS,
  signsInInApp,
  type ConnectorInstallableMcpClientId,
} from "@worktable/types/mcp-clients";
// The ES module build: bundlers keep the UMD one's runtime require() calls,
// which the single-file connector can't resolve.
import { applyEdits, modify, parse as parseJsonc, type ParseError } from "jsonc-parser/lib/esm/main.js";
import { parse as parseToml } from "smol-toml";

// ============================================================
// MCP client config manipulation (shared core)
// ============================================================
//
// The one implementation of "write/read/remove the worktable MCP entry in
// client X's config" — consumed by the CLI's same-machine `worktable mcp`
// adapters AND by the remote-agent connector bundle (connect.mjs) that runs
// on machines where only Node is guaranteed. Everything here must stay
// runnable under plain Node 18+: node: imports only, no Bun globals.
//
// Hard rule carried over from the CLI adapters: preserve existing config,
// mutate ONLY this Worktable's own server entry.

/** Names the computer for an agent at its own Cloud address (hosted-contract INSTALL_MACHINE_HEADER). */
const MACHINE_HEADER = "X-Worktable-Machine";

export interface ConnectTarget {
  /** MCP endpoint URL the client should call. */
  endpoint: string;
  /** Bearer token to embed. Omit on tokenless loopback installs. */
  token?: string;
  /** The Worktable's name, which names its entry when it isn't the first. */
  name?: string;
  /**
   * The computer this agent runs on, for an agent at its own Cloud address.
   * Codex and Claude Code send it with each request; it is no credential.
   */
  machine?: string;
  /**
   * A key comes later, as when pairing redeems one after preflight. The entry
   * is then never "already done": the key still has to be written.
   */
  tokenPending?: boolean;
}

// ---- Entry names -------------------------------------------------------------
//
// An agent keeps one entry per Worktable. The first Worktable it connects is
// `worktable`; each other one gets `worktable-<its name>`, such as
// `worktable-acme`, so its tools carry that name. A Worktable is recognised by
// its MCP address: that is what the entry calls, it is in every client's
// config already, and on Cloud each Worktable has its own.

/** The entry the first Worktable an agent connects takes. */
export const DEFAULT_ENTRY = "worktable";

/** Names Worktable gives its entries: `worktable` and `worktable-…`. */
export function isWorktableEntry(name: string): boolean {
  return /^worktable(?:-[a-z0-9]+)*$/.test(name);
}

/** `worktable-acme` for a Worktable called "Acme"; undefined when the name has nothing to use. */
export function namedEntry(name?: string): string | undefined {
  const slug = (name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    // "Worktable Team" is worktable-team, not worktable-worktable-team.
    .replace(/^worktable(?:-|$)/, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return slug ? `${DEFAULT_ENTRY}-${slug}` : undefined;
}

function sameEndpoint(left: string | undefined, right: string): boolean {
  const normal = (value: string) => {
    try {
      return new URL(value).href.replace(/\/+$/, "");
    } catch {
      return value.replace(/\/+$/, "");
    }
  };
  return left !== undefined && normal(left) === normal(right);
}

/**
 * The Worktable an address reaches: an agent's own Cloud address,
 * `…/w/<worktable>/i/<install>`, is that Worktable's, so a new install
 * replaces the entry its Worktable already has instead of adding another.
 */
function worktableAddress(url: string | undefined): string | undefined {
  return url?.replace(/\/i\/[A-Za-z0-9_-]+\/*$/, "");
}

/** One server entry in a client's config. */
export interface ClientEntry {
  name: string;
  url?: string;
}

// Every spawn passes an explicit env SNAPSHOT: under Bun, node:child_process
// children otherwise inherit the process's ORIGINAL environment, silently
// ignoring runtime process.env mutations (same family as the os.homedir()
// footgun) — which would let `claude`/`codex` resolve and run against the
// real user config in an env-isolated context.
function spawnEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

export function commandExists(command: string): boolean {
  return (
    spawnSync("sh", ["-c", `command -v ${command} >/dev/null 2>&1`], {
      env: spawnEnv(),
    }).status === 0
  );
}

// ---- JSON config files -----------------------------------------------------
//
// Client configs are read as JSON with comments and trailing commas, which
// Zed, Kilo and VS Code write, and edited in place so the rest of the file,
// comments included, stays as it was.

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The file's value, or undefined when it isn't JSON (with comments). */
function parseJsonText(text: string): unknown {
  const errors: ParseError[] = [];
  const value: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  return errors.length > 0 || text.trim() === "" ? undefined : value;
}

export function readJsonObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const parsed = parseJsonText(readFileSync(path, "utf8"));
  return isObject(parsed) ? parsed : {};
}

function readJsonObjectForMutation(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const parsed = parseJsonText(readFileSync(path, "utf8"));
  if (parsed === undefined) {
    throw new Error(`${path} is not valid JSON; it was left unchanged.`);
  }
  if (!isObject(parsed)) {
    throw new Error(`${path} must contain a JSON object; it was left unchanged.`);
  }
  return parsed;
}

/**
 * The file's text with only what changed between `before` and `after`
 * edited, so its comments and layout stay where the person put them.
 */
function editJsonText(
  text: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string[] = []
): string {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = before[key];
    const now = after[key];
    if (isObject(was) && isObject(now)) {
      text = editJsonText(text, was, now, [...path, key]);
    } else if (JSON.stringify(was) !== JSON.stringify(now)) {
      text = applyEdits(
        text,
        modify(text, [...path, key], now, {
          formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
        })
      );
    }
  }
  return text;
}

function writeFilePrivate(path: string, contents: string | Buffer, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

  // Dotfile managers commonly make client configs symlinks. Preserve that
  // contract by writing through an existing symlink instead of replacing it.
  try {
    if (lstatSync(path).isSymbolicLink()) {
      writeFileSync(path, contents);
      chmodSync(path, mode);
      return;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const tmp = `${path}.worktable-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(tmp, contents, { flag: "wx", mode });
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function writeJsonObject(path: string, value: Record<string, unknown>): void {
  const text = existsSync(path) ? readFileSync(path, "utf8") : null;
  const before = text === null ? undefined : parseJsonText(text);
  writeFilePrivate(
    path,
    text !== null && isObject(before)
      ? editJsonText(text, before, value)
      : JSON.stringify(value, null, 2) + "\n"
  );
}

export function bearerHeaders(token?: string): Record<string, string> | undefined {
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}

/**
 * Where a JSON client keeps its servers, as key paths from the file's root:
 * where Worktable writes first, then older places the client still reads,
 * which a write moves the entry out of.
 */
export type JsonEntryPlaces = readonly (readonly string[])[];

function objectAt(root: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> | undefined {
  let node: unknown = root;
  for (const key of keys) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node && typeof node === "object" && !Array.isArray(node) ? (node as Record<string, unknown>) : undefined;
}

/** The entry, from the first place that has one. */
function jsonEntry(
  root: Record<string, unknown>,
  places: JsonEntryPlaces,
  name = DEFAULT_ENTRY
): Record<string, unknown> | undefined {
  for (const keys of places) {
    const entry = objectAt(root, keys)?.[name];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) return entry as Record<string, unknown>;
  }
  return undefined;
}

function entryUrl(entry: unknown): string | undefined {
  if (!isObject(entry)) return undefined;
  // Antigravity's own key is serverUrl.
  const url = entry["url"] ?? entry["serverUrl"];
  return typeof url === "string" ? url : undefined;
}

/** Every server a JSON client lists, from all its places. */
function jsonEntries(root: Record<string, unknown>, places: JsonEntryPlaces): ClientEntry[] {
  const entries = new Map<string, ClientEntry>();
  for (const keys of places) {
    for (const [name, entry] of Object.entries(objectAt(root, keys) ?? {})) {
      if (!entries.has(name) && isObject(entry)) entries.set(name, { name, url: entryUrl(entry) });
    }
  }
  return [...entries.values()];
}

export function readJsonUrl(path: string, places: JsonEntryPlaces, name = DEFAULT_ENTRY): string | undefined {
  if (!existsSync(path)) return undefined;
  return entryUrl(jsonEntry(readJsonObject(path), places, name));
}

/** True if the entry carries a non-empty Authorization header. */
export function readJsonAuth(path: string, places: JsonEntryPlaces, name = DEFAULT_ENTRY): boolean {
  if (!existsSync(path)) return false;
  const headers = jsonEntry(readJsonObject(path), places, name)?.["headers"];
  if (!headers || typeof headers !== "object") return false;
  const auth = (headers as Record<string, unknown>)["Authorization"];
  return typeof auth === "string" && auth.trim().length > 0;
}

function removeEntries(root: Record<string, unknown>, places: JsonEntryPlaces, name: string): void {
  for (const keys of places) {
    const parent = objectAt(root, keys);
    if (parent) delete parent[name];
  }
}

const JSON_FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };

/** The file's text when it holds a JSON object, so it can be edited in place. */
function editableJsonText(path: string): string | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  return isObject(parseJsonText(text)) ? text : null;
}

/** Removes the named entries from the text, keeping everything else. */
function withoutEntries(text: string, places: JsonEntryPlaces, name: string): string {
  let edited = text;
  for (const keys of places) {
    const parent = objectAt(parseJsonText(edited) as Record<string, unknown>, keys);
    if (parent && hasOwn(parent, name))
      edited = applyEdits(edited, modify(edited, [...keys, name], undefined, JSON_FORMAT));
  }
  return edited;
}

export function setupJsonUrl(
  path: string,
  places: JsonEntryPlaces,
  entry: Record<string, unknown>,
  name = DEFAULT_ENTRY
): void {
  // The same-machine CLI intentionally repairs malformed client JSON. The
  // remote connector is fail-closed because strict preflight and its TOCTOU
  // recheck run before this shared writer is called.
  const text = editableJsonText(path);
  if (text === null) {
    const root: Record<string, unknown> = {};
    let parent = root;
    for (const key of places[0]!) parent = (parent[key] = {}) as Record<string, unknown>;
    parent[name] = entry;
    writeJsonObject(path, root);
    return;
  }
  // The entry in the first place is replaced where it stands; older places lose theirs.
  let edited = withoutEntries(text, places.slice(1), name);
  // A list that holds something other than an object becomes an empty one.
  const keys = places[0]!;
  for (let depth = 1; depth <= keys.length; depth++) {
    let node: unknown = parseJsonText(edited);
    for (const key of keys.slice(0, depth)) node = isObject(node) ? node[key] : undefined;
    if (node !== undefined && !isObject(node))
      edited = applyEdits(edited, modify(edited, keys.slice(0, depth), {}, JSON_FORMAT));
  }
  edited = applyEdits(edited, modify(edited, [...keys, name], entry, JSON_FORMAT));
  writeFilePrivate(path, edited.endsWith("\n") ? edited : `${edited}\n`);
}

export function removeJsonUrl(path: string, places: JsonEntryPlaces, name = DEFAULT_ENTRY): void {
  if (!existsSync(path)) return;
  const text = editableJsonText(path);
  if (text === null) {
    const root = readJsonObject(path);
    removeEntries(root, places, name);
    writeJsonObject(path, root);
    return;
  }
  writeFilePrivate(path, withoutEntries(text, places, name));
}

// ---- Per-client config locations and entry shapes ---------------------------

/**
 * Every variable, besides HOME and XDG_CONFIG_HOME, that moves where the
 * paths below find a client's servers or where its skills are copied. An
 * isolated run clears them all; add a client's own here with its path.
 */
export const CLIENT_CONFIG_ENV_KEYS = [
  "WORKTABLE_CODEX_CONFIG",
  "WORKTABLE_CURSOR_MCP_CONFIG",
  "WORKTABLE_OPENCODE_CONFIG",
  "WORKTABLE_KILO_CONFIG",
  "WORKTABLE_VSCODE_MCP_CONFIG",
  "WORKTABLE_COPILOT_MCP_CONFIG",
  "WORKTABLE_ANTIGRAVITY_MCP_CONFIG",
  "WORKTABLE_DEVIN_MCP_CONFIG",
  "WORKTABLE_JUNIE_MCP_CONFIG",
  "WORKTABLE_ZED_SETTINGS",
  "WORKTABLE_CLINE_MCP_CONFIG",
  "WORKTABLE_WARP_MCP_CONFIG",
  "WORKTABLE_PI_MCP_CONFIG",
  "WORKTABLE_DROID_MCP_CONFIG",
  "WORKTABLE_AMP_SETTINGS",
  "WORKTABLE_KIRO_MCP_CONFIG",
  "WORKTABLE_SKILL_HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "COPILOT_HOME",
  "JUNIE_HOME",
  "CLINE_MCP_SETTINGS_PATH",
  "CLINE_DATA_DIR",
  "CLINE_DIR",
  "PI_CODING_AGENT_DIR",
] as const;

export function cursorPath(): string {
  return process.env["WORKTABLE_CURSOR_MCP_CONFIG"]?.trim() || join(homedir(), ".cursor", "mcp.json");
}

/** Where XDG apps such as OpenCode and Kilo keep their settings. */
function xdgConfigDir(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim();
  return xdg || join(homedir(), ".config");
}

export function opencodePath(): string {
  return process.env["WORKTABLE_OPENCODE_CONFIG"]?.trim() || join(xdgConfigDir(), "opencode", "opencode.json");
}

/** Kilo's own file is kilo.jsonc; one who keeps kilo.json keeps it. */
export function kiloPath(): string {
  const explicit = process.env["WORKTABLE_KILO_CONFIG"]?.trim();
  if (explicit) return explicit;
  const dir = join(xdgConfigDir(), "kilo");
  const json = join(dir, "kilo.json");
  const jsonc = join(dir, "kilo.jsonc");
  return existsSync(json) && !existsSync(jsonc) ? json : jsonc;
}

export function defaultVscodePath(): string {
  return process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Code", "User", "mcp.json")
    : join(homedir(), ".config", "Code", "User", "mcp.json");
}

export function vscodePath(): string | null {
  const env = process.env["WORKTABLE_VSCODE_MCP_CONFIG"]?.trim();
  if (env) return env;
  const candidate = defaultVscodePath();
  return existsSync(candidate) ? candidate : null;
}

/** Copilot CLI's own servers; COPILOT_HOME moves its whole folder. */
export function copilotPath(): string {
  const explicit = process.env["WORKTABLE_COPILOT_MCP_CONFIG"]?.trim();
  if (explicit) return explicit;
  const home = process.env["COPILOT_HOME"]?.trim();
  return join(home || join(homedir(), ".copilot"), "mcp-config.json");
}

/** Antigravity's global servers, which its app and agy CLI share. */
export function antigravityPath(): string {
  return (
    process.env["WORKTABLE_ANTIGRAVITY_MCP_CONFIG"]?.trim() || join(homedir(), ".gemini", "config", "mcp_config.json")
  );
}

/**
 * Devin's user servers, which Devin Desktop and Devin CLI share. On Windows
 * Devin keeps them in %APPDATA%; elsewhere under XDG_CONFIG_HOME or ~/.config.
 */
export function devinPath(): string {
  const explicit = process.env["WORKTABLE_DEVIN_MCP_CONFIG"]?.trim();
  if (explicit) return explicit;
  const appData = process.env["APPDATA"]?.trim();
  const base = process.platform === "win32" && appData ? appData : xdgConfigDir();
  return join(base, "devin", "mcp_config.json");
}

/** Junie's user servers, shared by Junie CLI and Junie in JetBrains IDEs. JUNIE_HOME moves its folder. */
export function juniePath(): string {
  const explicit = process.env["WORKTABLE_JUNIE_MCP_CONFIG"]?.trim();
  if (explicit) return explicit;
  const home = process.env["JUNIE_HOME"]?.trim();
  return join(home || join(homedir(), ".junie"), "mcp", "mcp.json");
}

/** Zed's settings, which hold its servers among everything else. */
export function zedPath(): string {
  const explicit = process.env["WORKTABLE_ZED_SETTINGS"]?.trim();
  if (explicit) return explicit;
  const appData = process.env["APPDATA"]?.trim();
  if (process.platform === "win32" && appData) return join(appData, "Zed", "settings.json");
  return join(xdgConfigDir(), "zed", "settings.json");
}

/**
 * The servers Cline CLI and Cline in editors share. Cline moves the file with
 * CLINE_MCP_SETTINGS_PATH, its data folder with CLINE_DATA_DIR, and its whole
 * folder with CLINE_DIR.
 */
export function clinePath(): string {
  const explicit =
    process.env["WORKTABLE_CLINE_MCP_CONFIG"]?.trim() || process.env["CLINE_MCP_SETTINGS_PATH"]?.trim();
  if (explicit) return explicit;
  const data =
    process.env["CLINE_DATA_DIR"]?.trim() || join(process.env["CLINE_DIR"]?.trim() || join(homedir(), ".cline"), "data");
  return join(data, "settings", "cline_mcp_settings.json");
}

/** Warp's own global servers. */
export function warpPath(): string {
  return process.env["WORKTABLE_WARP_MCP_CONFIG"]?.trim() || join(homedir(), ".warp", ".mcp.json");
}

/** Pi's user servers; PI_CODING_AGENT_DIR moves its folder. */
export function piPath(): string {
  const explicit = process.env["WORKTABLE_PI_MCP_CONFIG"]?.trim();
  if (explicit) return explicit;
  return join(process.env["PI_CODING_AGENT_DIR"]?.trim() || join(homedir(), ".pi", "agent"), "mcp.json");
}

/** Factory Droid's personal servers. */
export function droidPath(): string {
  return process.env["WORKTABLE_DROID_MCP_CONFIG"]?.trim() || join(homedir(), ".factory", "mcp.json");
}

/** Amp's user settings, which hold its servers among everything else. */
export function ampPath(): string {
  return process.env["WORKTABLE_AMP_SETTINGS"]?.trim() || join(xdgConfigDir(), "amp", "settings.json");
}

/** The servers Kiro IDE and kiro-cli share. */
export function kiroPath(): string {
  return process.env["WORKTABLE_KIRO_MCP_CONFIG"]?.trim() || join(homedir(), ".kiro", "settings", "mcp.json");
}

type ListedClient = keyof typeof SERVER_LISTS;

/** A server entry for a client in SERVER_LISTS: its address and the bearer. */
export function listedEntry(id: ListedClient, endpoint: string, token?: string): Record<string, unknown> {
  return { ...SERVER_LISTS[id].extra, url: endpoint, ...(token ? { headers: bearerHeaders(token) } : {}) };
}

export function cursorEntry(endpoint: string, token?: string): Record<string, unknown> {
  return { url: endpoint, ...(token ? { headers: bearerHeaders(token) } : {}) };
}

/**
 * OpenCode and Kilo list servers under `mcp.servers`; OpenCode 2 ignores one
 * directly under `mcp` and rejects keys such as `enabled` there.
 */
export function opencodeEntry(endpoint: string, token?: string): Record<string, unknown> {
  return {
    type: "remote",
    url: endpoint,
    ...(token ? { headers: bearerHeaders(token) } : {}),
  };
}

export function vscodeEntry(endpoint: string, token?: string): Record<string, unknown> {
  return {
    type: "http",
    url: endpoint,
    ...(token ? { headers: bearerHeaders(token) } : {}),
  };
}

/** `tools` is what `copilot mcp add` writes: every tool, as Copilot asks. */
export function copilotEntry(endpoint: string, token?: string): Record<string, unknown> {
  return {
    type: "http",
    url: endpoint,
    ...(token ? { headers: bearerHeaders(token) } : {}),
    tools: ["*"],
  };
}

export function antigravityEntry(endpoint: string, token?: string): Record<string, unknown> {
  return { serverUrl: endpoint, ...(token ? { headers: bearerHeaders(token) } : {}) };
}

/** What `devin mcp add --scope user` writes. */
export function devinEntry(endpoint: string, token?: string): Record<string, unknown> {
  return { url: endpoint, transport: "http", ...(token ? { headers: bearerHeaders(token) } : {}) };
}

export function junieEntry(endpoint: string, token?: string): Record<string, unknown> {
  return { url: endpoint, ...(token ? { headers: bearerHeaders(token) } : {}) };
}

/** Where each JSON-config client keeps its servers. */
export const JSON_CLIENT_ENTRY_PLACES = {
  cursor: [["mcpServers"]],
  // Earlier Worktable versions wrote the entry directly under `mcp`.
  opencode: [["mcp", "servers"], ["mcp"]],
  kilo: [["mcp", "servers"], ["mcp"]],
  vscode: [["servers"]],
  copilot: [["mcpServers"]],
  antigravity: [["mcpServers"]],
  devin: [["mcpServers"]],
  junie: [["mcpServers"]],
  zed: [[SERVER_LISTS.zed.key]],
  cline: [[SERVER_LISTS.cline.key]],
  warp: [[SERVER_LISTS.warp.key]],
  pi: [[SERVER_LISTS.pi.key]],
  droid: [[SERVER_LISTS.droid.key]],
  amp: [[SERVER_LISTS.amp.key]],
  kiro: [[SERVER_LISTS.kiro.key]],
} as const satisfies Record<string, JsonEntryPlaces>;

export const LISTED_PATHS: Record<ListedClient, () => string> = {
  zed: zedPath,
  cline: clinePath,
  warp: warpPath,
  pi: piPath,
  droid: droidPath,
  amp: ampPath,
  kiro: kiroPath,
};

/** How to load the new server in each of these clients. */
const LISTED_RESTART_HINTS: Record<ListedClient, string> = {
  zed: "Start a new Zed agent thread to load Worktable.",
  cline: "Start a new Cline task to load Worktable.",
  warp: "Start a new Warp agent conversation to load Worktable.",
  pi: "Start a new Pi session, or run /reload, to load Worktable.",
  droid: "Start a new Droid session to load Worktable.",
  amp: "Start a new Amp thread to load Worktable.",
  kiro: "Start a new Kiro chat to load Worktable.",
};

// ---- Codex (TOML) ------------------------------------------------------------

const CODEX_TABLE_HEADER_REGEX = /^[ \t]*\[[^\]\r\n]+\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/gm;
/** A `[mcp_servers.<name>…]` header, bare or quoted; its name is the first group found. */
const CODEX_SERVER_TABLE_HEADER_REGEX =
  /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:([A-Za-z0-9_-]+)|"([^"\r\n]*)"|'([^'\r\n]*)')(?:[ \t]*\.[^\]\r\n]+)?[ \t]*\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/;

interface CodexTableSection {
  start: number;
  end: number;
}

function codexServerTableName(header: string): string | undefined {
  const match = header.match(CODEX_SERVER_TABLE_HEADER_REGEX);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function codexEntrySections(text: string, name: string): CodexTableSection[] {
  const headers = [...text.matchAll(CODEX_TABLE_HEADER_REGEX)];
  const sections: CodexTableSection[] = [];
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index]!;
    if (codexServerTableName(header[0]) !== name) continue;
    sections.push({
      start: header.index,
      end: headers[index + 1]?.index ?? text.length,
    });
  }
  return sections;
}

function replaceCodexEntrySections(text: string, name: string, replacement: string): string {
  const sections = codexEntrySections(text, name);
  if (sections.length === 0) {
    return `${text.trimEnd()}${text.trim().length > 0 ? "\n\n" : ""}${replacement}`;
  }

  let cursor = 0;
  let next = "";
  sections.forEach((section, index) => {
    next += text.slice(cursor, section.start);
    if (index === 0) next += replacement;
    cursor = section.end;
  });
  next += text.slice(cursor);
  return next;
}

function parseCodexConfig(text: string): Record<string, unknown> {
  return parseToml(text) as Record<string, unknown>;
}

function codexServers(text: string): Record<string, unknown> {
  const servers = parseCodexConfig(text)["mcp_servers"];
  return isObject(servers) ? servers : {};
}

function codexEntryConfig(text: string, name = DEFAULT_ENTRY): Record<string, unknown> | undefined {
  const entry = codexServers(text)[name];
  return isObject(entry) ? entry : undefined;
}

/**
 * Codex's servers. A config its parser rejects still lists the tables it
 * has, so the duplicate-header incident below stays repairable.
 */
function codexEntries(path: string): ClientEntry[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8");
  try {
    return Object.entries(codexServers(text)).map(([name, entry]) => ({ name, url: entryUrl(entry) }));
  } catch {
    const names = [...text.matchAll(CODEX_TABLE_HEADER_REGEX)].flatMap((header) => codexServerTableName(header[0]) ?? []);
    return [...new Set(names)].map((name) => {
      const url = recoveredCodexUrl(text, name);
      return url ? { name, url } : { name };
    });
  }
}

/**
 * The `url` line of a server's tables in a config Codex's parser rejects, so
 * reconnecting still finds the entry for its address and repairs it.
 */
function recoveredCodexUrl(text: string, name: string): string | undefined {
  for (const section of codexEntrySections(text, name)) {
    const match = /^[ \t]*url[ \t]*=[ \t]*(?:"([^"\\]*)"|'([^']*)')[ \t]*(?:#.*)?$/m.exec(
      text.slice(section.start, section.end)
    );
    if (match) return match[1] ?? match[2];
  }
  return undefined;
}

function redactBearer(value: string): string {
  return value.replace(/Bearer[ \t]+[^\s"'\\,}\]]+/g, "Bearer <redacted>");
}

function hasCodexEntry(path: string, name: string): boolean {
  if (!existsSync(path)) return false;
  const text = readFileSync(path, "utf8");
  // A recognized table family is replaceable even when its duplicate child
  // table makes the original document invalid. This is the recovery path for
  // the inline-plus-nested http_headers incident. Other TOML shapes still use
  // the parser so inline/dotted Worktable entries cannot be mistaken as absent.
  if (codexEntrySections(text, name).length > 0) return true;
  return codexEntryConfig(text, name) !== undefined;
}

export function codexPath(): string {
  const env = process.env["WORKTABLE_CODEX_CONFIG"]?.trim();
  if (env) return env;
  const codexHome = process.env["CODEX_HOME"]?.trim();
  if (codexHome) return join(codexHome, "config.toml");
  return join(homedir(), ".codex", "config.toml");
}

export function readCodexUrl(path = codexPath(), name = DEFAULT_ENTRY): string | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return entryUrl(codexEntryConfig(readFileSync(path, "utf8"), name));
  } catch {
    return undefined;
  }
}

/** True if the Codex entry carries an Authorization http_header. */
export function readCodexAuth(path = codexPath(), name = DEFAULT_ENTRY): boolean {
  if (!existsSync(path)) return false;
  try {
    const headers = codexEntryConfig(readFileSync(path, "utf8"), name)?.["http_headers"];
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) return false;
    const authorization = (headers as Record<string, unknown>)["Authorization"];
    return typeof authorization === "string" && authorization.trim().length > 0;
  } catch {
    return false;
  }
}

/** Return a safe parse error for status/doctor surfaces, or undefined when valid. */
export function readCodexConfigError(path = codexPath()): string | undefined {
  if (!existsSync(path)) return undefined;
  try {
    parseCodexConfig(readFileSync(path, "utf8"));
    return undefined;
  } catch (err) {
    return redactBearer((err as Error).message);
  }
}

function codexBlock(endpoint: string, token: string | undefined, name: string, machine?: string): string {
  if (!isWorktableEntry(name)) throw new Error(`"${name}" is not a Worktable entry name.`);
  const headers = [
    ...(token ? [`Authorization = "Bearer ${token}"`] : []),
    ...(machine ? [`${MACHINE_HEADER} = ${JSON.stringify(machine)}`] : []),
  ];
  const header = headers.length > 0 ? `http_headers = { ${headers.join(", ")} }\n` : "";
  return `[mcp_servers.${name}]\nurl = "${endpoint}"\n${header}`;
}

export function writeCodexUrl(
  endpoint: string,
  token?: string,
  path = codexPath(),
  name = DEFAULT_ENTRY,
  machine?: string
): void {
  const block = codexBlock(endpoint, token, name, machine);
  if (!existsSync(path)) {
    parseCodexConfig(block);
    writeFilePrivate(path, `${block}`);
    return;
  }
  const text = readFileSync(path, "utf8");
  const sections = codexEntrySections(text, name);
  if (sections.length === 0 && codexEntryConfig(text, name)) {
    throw new Error(`${path} defines mcp_servers.${name} outside a replaceable TOML table; it was left unchanged.`);
  }
  const next = replaceCodexEntrySections(text, name, block);
  parseCodexConfig(next);
  writeFilePrivate(path, `${next.trimEnd()}\n`);
}

export function removeCodex(path = codexPath(), name = DEFAULT_ENTRY): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  const sections = codexEntrySections(text, name);
  if (sections.length === 0) {
    if (codexEntryConfig(text, name)) {
      throw new Error(`${path} defines mcp_servers.${name} outside a removable TOML table; it was left unchanged.`);
    }
    return;
  }
  const next = replaceCodexEntrySections(text, name, "");
  parseCodexConfig(next);
  writeFilePrivate(path, `${next.trimEnd()}\n`);
}

// ---- The account's Worktable in a coding agent --------------------------------
//
// Someone who connects Worktable in ChatGPT or on claude.ai gives the vendor's
// coding agent that account connection too: Codex gets the ChatGPT app's
// tools, Claude Code a "claude.ai Worktable" connector. An agent Worktable sets
// up then has two sets of Worktable tools and may act as the chat app instead
// of as itself, so setup turns the account's Worktable off in that agent and
// nothing else: never the person's other apps or connectors.

/** Worktable's listing in OpenAI's app catalog; the ids are the same for everyone. */
const CODEX_ACCOUNT_APPS = {
  production: "asdk_app_6ac4b8759d30819186ae134d52d04610",
  staging: "asdk_app_6adc980e36f881919f2c957e7780cdfd",
} as const;

/**
 * The names Claude Code gives claude.ai's Worktable connectors. Denied by
 * name: a denial by address would also hide an entry the person added for
 * their own Worktable at the same address.
 */
const CLAUDE_ACCOUNT_CONNECTORS = {
  production: "claude.ai Worktable",
  staging: "claude.ai Worktable staging",
} as const;

const STAGING_CLOUD_HOST = "staging.app.worktable.cloud";

/**
 * Production's connection is turned off always, since a Worktable of any kind
 * can sit beside it. Staging's only for a staging Worktable: on Cloud staging,
 * or linked to it, so nobody else's config names it.
 */
function accountEnvironments(endpoint?: string): ("production" | "staging")[] {
  const hosts = [endpoint, process.env["WORKTABLE_LINKED_CLOUD_ORIGIN"]].map((value) => {
    try {
      return value ? new URL(value).hostname : "";
    } catch {
      return "";
    }
  });
  return hosts.includes(STAGING_CLOUD_HOST) ? ["production", "staging"] : ["production"];
}

/** What setup turns off in this client: Codex app ids or Claude Code connector names. */
function accountWorktables(id: ConnectorInstallableMcpClientId, endpoint?: string): string[] {
  const environments = accountEnvironments(endpoint);
  if (id === "codex") return environments.map((environment) => CODEX_ACCOUNT_APPS[environment]);
  if (id === "claude-code") return environments.map((environment) => CLAUDE_ACCOUNT_CONNECTORS[environment]);
  return [];
}

const CODEX_APP_ID = /^[A-Za-z0-9_-]+$/;

/** The `[apps.<id>]` table, without its sub-tables. */
function codexAppSection(text: string, appId: string): CodexTableSection | undefined {
  if (!CODEX_APP_ID.test(appId)) return undefined;
  const header = new RegExp(
    String.raw`^[ \t]*\[[ \t]*apps[ \t]*\.[ \t]*(?:${appId}|"${appId}"|'${appId}')[ \t]*\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)`
  );
  const headers = [...text.matchAll(CODEX_TABLE_HEADER_REGEX)];
  const index = headers.findIndex((match) => header.test(match[0]));
  if (index < 0) return undefined;
  return { start: headers[index]!.index, end: headers[index + 1]?.index ?? text.length };
}

const CODEX_ENABLED_LINE = /^[ \t]*enabled[ \t]*=[^\r\n]*(?:\r?\n|$)/m;

function codexAppOff(parsed: Record<string, unknown>, appId: string): boolean {
  const apps = parsed["apps"];
  const app = isObject(apps) ? apps[appId] : undefined;
  return isObject(app) && app["enabled"] === false;
}

/** Codex config text with these apps off, and the ids it turned off. */
function withCodexAppsOff(text: string, appIds: readonly string[]): { text: string; added: string[] } {
  const added: string[] = [];
  let next = text;
  for (const appId of appIds) {
    const parsed = parseCodexConfig(next);
    if (codexAppOff(parsed, appId)) continue;
    const section = codexAppSection(next, appId);
    let edited: string;
    if (section) {
      const body = next.slice(section.start, section.end);
      const newline = body.indexOf("\n") + 1 || body.length;
      const enabled = body.slice(newline).match(CODEX_ENABLED_LINE);
      const updated = enabled
        ? `${body.slice(0, newline)}${body.slice(newline).replace(CODEX_ENABLED_LINE, `enabled = false${enabled[0].endsWith("\n") ? "\n" : ""}`)}`
        : `${body.slice(0, newline)}${newline === body.length && !body.endsWith("\n") ? "\n" : ""}enabled = false\n${body.slice(newline)}`;
      edited = next.slice(0, section.start) + updated + next.slice(section.end);
    } else {
      const apps = parsed["apps"];
      // Set some other way, such as inline: the person's own, left as it is.
      if (isObject(apps) && hasOwn(apps, appId)) continue;
      edited = `${next.trimEnd()}${next.trim().length > 0 ? "\n\n" : ""}[apps.${appId}]\nenabled = false\n`;
    }
    try {
      if (!codexAppOff(parseCodexConfig(edited), appId)) continue;
    } catch {
      continue;
    }
    next = edited;
    added.push(appId);
  }
  return { text: next, added };
}

/** Codex config text with `enabled = false` gone from these apps, and their table where nothing else is left. */
function withCodexAppsOn(text: string, appIds: readonly string[]): string {
  let next = text;
  for (const appId of appIds) {
    const section = codexAppSection(next, appId);
    if (!section) continue;
    const body = next.slice(section.start, section.end);
    const newline = body.indexOf("\n") + 1 || body.length;
    const rest = body.slice(newline);
    const enabled = rest.match(/^[ \t]*enabled[ \t]*=[ \t]*false[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/m);
    if (!enabled) continue;
    const remaining = rest.replace(enabled[0], "");
    const edited =
      remaining.trim() === ""
        ? next.slice(0, section.start) + next.slice(section.end)
        : next.slice(0, section.start) + body.slice(0, newline) + remaining + next.slice(section.end);
    parseCodexConfig(edited);
    next = edited;
  }
  return next;
}

/** Claude Code's user settings, where its denied servers live. */
export function claudeCodeSettingsPath(): string {
  const configDir = process.env["CLAUDE_CONFIG_DIR"]?.trim();
  return configDir ? join(configDir, "settings.json") : join(homedir(), ".claude", "settings.json");
}

/** Claude Code's settings for an edit, refusing ones Worktable can't edit safely. */
function claudeSettingsForMutation(path: string): { text: string | null; root: Record<string, unknown> } {
  const blank = existsSync(path) && readFileSync(path, "utf8").trim() === "";
  const root = blank ? {} : readJsonObjectForMutation(path);
  const denied = root["deniedMcpServers"];
  if (denied !== undefined && !Array.isArray(denied)) {
    throw new Error(`${path} has a deniedMcpServers value that isn't a list; it was left unchanged.`);
  }
  return { text: existsSync(path) ? readFileSync(path, "utf8") : null, root };
}

function deniedNames(root: Record<string, unknown>): string[] {
  const denied = root["deniedMcpServers"];
  if (!Array.isArray(denied)) return [];
  return denied.flatMap((entry) =>
    isObject(entry) && typeof entry["serverName"] === "string" ? [entry["serverName"]] : []
  );
}

function existingMode(path: string): number {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return 0o600;
  }
}

/** The account Worktables this client still has on, which setup would turn off. */
function accountWorktablesOn(id: ConnectorInstallableMcpClientId, endpoint?: string): string[] {
  const wanted = accountWorktables(id, endpoint);
  if (wanted.length === 0) return [];
  if (id === "codex") {
    const path = codexPath();
    const parsed = existsSync(path) ? parseCodexConfig(readFileSync(path, "utf8")) : {};
    return wanted.filter((appId) => !codexAppOff(parsed, appId));
  }
  const denied = deniedNames(claudeSettingsForMutation(claudeCodeSettingsPath()).root);
  return wanted.filter((name) => !denied.includes(name));
}

/**
 * Turn the account's Worktable off in a Codex or Claude Code that Worktable
 * set up, keeping everything else in its config. Returns what it turned off,
 * which is what `turnOnAccountWorktable` may later undo.
 */
export function turnOffAccountWorktable(id: ConnectorInstallableMcpClientId, endpoint?: string): string[] {
  const wanted = accountWorktables(id, endpoint);
  if (wanted.length === 0) return [];
  if (id === "codex") {
    const path = codexPath();
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const next = withCodexAppsOff(text, wanted);
    if (next.added.length > 0) writeFilePrivate(path, `${next.text.trimEnd()}\n`, existingMode(path));
    return next.added;
  }
  const path = claudeCodeSettingsPath();
  const { text, root } = claudeSettingsForMutation(path);
  const denied = deniedNames(root);
  const added = wanted.filter((name) => !denied.includes(name));
  if (added.length === 0) return [];
  let edited = text !== null && text.trim() !== "" ? text : "{}\n";
  for (const name of added) {
    edited = Array.isArray(parseJsonc(edited)?.["deniedMcpServers"])
      ? applyEdits(edited, modify(edited, ["deniedMcpServers", -1], { serverName: name }, { ...JSON_FORMAT, isArrayInsertion: true }))
      : applyEdits(edited, modify(edited, ["deniedMcpServers"], [{ serverName: name }], JSON_FORMAT));
  }
  writeFilePrivate(path, edited.endsWith("\n") ? edited : `${edited}\n`, existingMode(path));
  return added;
}

/** Undo `turnOffAccountWorktable`: turn back on exactly what it turned off. */
export function turnOnAccountWorktable(id: ConnectorInstallableMcpClientId, turnedOff: readonly string[]): void {
  if (turnedOff.length === 0) return;
  if (id === "codex") {
    const path = codexPath();
    if (!existsSync(path)) return;
    const text = readFileSync(path, "utf8");
    const next = withCodexAppsOn(text, turnedOff);
    if (next !== text) writeFilePrivate(path, `${next.trimEnd()}\n`, existingMode(path));
    return;
  }
  if (id !== "claude-code") return;
  const path = claudeCodeSettingsPath();
  if (!existsSync(path)) return;
  const { text, root } = claudeSettingsForMutation(path);
  const denied = root["deniedMcpServers"];
  if (text === null || !Array.isArray(denied)) return;
  let edited = text;
  for (let index = denied.length - 1; index >= 0; index--) {
    const entry = denied[index];
    // Only an entry of Worktable's own shape: one with more is the person's.
    if (
      isObject(entry) &&
      Object.keys(entry).length === 1 &&
      typeof entry["serverName"] === "string" &&
      turnedOff.includes(entry["serverName"])
    ) {
      edited = applyEdits(edited, modify(edited, ["deniedMcpServers", index], undefined, JSON_FORMAT));
    }
  }
  if (edited === text) return;
  const left = parseJsonc(edited)?.["deniedMcpServers"];
  if (Array.isArray(left) && left.length === 0)
    edited = applyEdits(edited, modify(edited, ["deniedMcpServers"], undefined, JSON_FORMAT));
  writeFilePrivate(path, edited.endsWith("\n") ? edited : `${edited}\n`, existingMode(path));
}

/**
 * Tokenless codex setup via the codex CLI (same-machine path). The
 * `codex mcp add` CLI cannot inject an Authorization header, so tokened
 * setups must write the TOML directly instead.
 */
export function codexCliAdd(endpoint: string, name = DEFAULT_ENTRY): boolean {
  if (!commandExists("codex")) return false;
  const result = spawnSync("codex", ["mcp", "add", name, "--url", endpoint], {
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnv(),
  });
  return result.status === 0;
}

// ---- Claude Code (CLI-managed) -------------------------------------------------

export function claudeCodeCommand(): string {
  const explicit = process.env["WORKTABLE_CLAUDE_COMMAND"]?.trim();
  if (explicit) return explicit;
  if (commandExists("claude")) return "claude";
  // A background service starts with a short PATH that leaves out the
  // folders Claude Code's own installer uses.
  const home = process.env["HOME"]?.trim() || homedir();
  for (const installed of [join(home, ".local", "bin", "claude"), join(home, ".claude", "local", "claude")]) {
    try {
      accessSync(installed, constants.X_OK);
      if (statSync(installed).isFile()) return installed;
    } catch {
      // Not installed there.
    }
  }
  return "claude";
}

function claudeCodeAvailable(): boolean {
  const command = claudeCodeCommand();
  if (command === "claude") return commandExists(command);
  try {
    accessSync(command, constants.X_OK);
    return statSync(command).isFile();
  } catch {
    return false;
  }
}

/** Claude's user-scoped MCP config, used only for preflight and rollback. */
export function claudeCodePath(): string {
  const configDir = process.env["CLAUDE_CONFIG_DIR"]?.trim();
  return configDir ? join(configDir, ".claude.json") : join(homedir(), ".claude.json");
}

export function claudeCodeAdd(
  endpoint: string,
  token?: string,
  name = DEFAULT_ENTRY,
  machine?: string
): { ok: boolean; message?: string } {
  if (!claudeCodeAvailable()) {
    return { ok: false, message: "Claude Code CLI not found." };
  }
  // The key never goes on the command line, where anyone else on the
  // machine could read it while `claude` runs: the entry is added without
  // it, then its header is written into Claude Code's own config.
  const result = spawnSync(
    claudeCodeCommand(),
    [
      "mcp",
      "add",
      "--transport",
      "http",
      name,
      endpoint,
      "--scope",
      "user",
      ...(machine ? ["--header", `${MACHINE_HEADER}: ${machine}`] : []),
    ],
    { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: spawnEnv() }
  );
  if (result.status !== 0) return { ok: false, message: (result.stderr ?? "").toString().trim() };
  if (!token) return { ok: true };
  try {
    writeClaudeCodeHeader(name, token);
    return { ok: true };
  } catch (err) {
    claudeCodeRemove(name);
    return { ok: false, message: redactBearer((err as Error).message) };
  }
}

/** Give the user-scoped entry `claude mcp add` just wrote its key. */
function writeClaudeCodeHeader(name: string, token: string): void {
  const path = claudeCodePath();
  const text = readFileSync(path, "utf8");
  const servers = readJsonObjectForMutation(path)["mcpServers"];
  if (!isObject(servers) || !isObject(servers[name])) {
    throw new Error(`Claude Code didn't save the ${name} server in ${path}.`);
  }
  const edited = applyEdits(
    text,
    modify(text, ["mcpServers", name, "headers"], bearerHeaders(token), JSON_FORMAT)
  );
  // It now holds a key, so only its owner may read it, whatever it was before.
  writeFilePrivate(path, edited.endsWith("\n") ? edited : `${edited}\n`, 0o600);
}

export function claudeCodeRemove(name = DEFAULT_ENTRY): void {
  if (!claudeCodeAvailable()) return;
  spawnSync(claudeCodeCommand(), ["mcp", "remove", name, "--scope", "user"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnv(),
  });
}

function claudeCodeRemoveForReplace(name: string): { ok: boolean; message?: string } {
  if (!claudeCodeAvailable()) {
    return { ok: false, message: "Claude Code CLI not found." };
  }
  const result = spawnSync(claudeCodeCommand(), ["mcp", "remove", name, "--scope", "user"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    env: spawnEnv(),
  });
  if (result.status === 0) return { ok: true };
  return { ok: false, message: (result.stderr ?? "").toString().trim() };
}

function claudeCodeScopePreflight(name: string): {
  ok: boolean;
  shadowed: boolean;
  message?: string;
} {
  const result = spawnSync(claudeCodeCommand(), ["mcp", "get", name], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    env: spawnEnv(),
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  if (result.status === 0) {
    if (/^\s*Scope:\s*User\b/im.test(output)) {
      return { ok: true, shadowed: false };
    }
    if (/^\s*Scope:\s*(?:Local|Project)\b/im.test(output)) {
      return {
        ok: true,
        shadowed: true,
        message:
          `Claude Code has a higher-priority local or project ${name} server. ` +
          "Remove that scoped entry before configuring the user connection.",
      };
    }
    return {
      ok: false,
      shadowed: false,
      message: "Could not determine the scope of Claude Code's existing Worktable server.",
    };
  }
  if (new RegExp(`No MCP server named ["']?${name}(?![\\w-])`, "i").test(output)) {
    return { ok: true, shadowed: false };
  }
  return {
    ok: false,
    shadowed: false,
    message: output || "Could not inspect Claude Code MCP scopes.",
  };
}

// ---- One stdio entry: the routing bridge --------------------------------------
//
// With agent previews on, Codex and Claude Code reach every Worktable through
// one `worktable mcp --client <program>` entry, which keeps the keys outside
// their configs. Only the CLI on the same computer writes these.

/** A command a program runs as one of its servers. */
export interface StdioTarget {
  command: string;
  args: string[];
  /** Variables the entry sets. */
  env?: Record<string, string>;
  /** Codex only: variables of its own environment it passes on, beside the few it always does. */
  envVars?: string[];
}

/** A Worktable entry as its program stores it: an address and its key, or a command. */
export interface WorktableEntryConfig {
  name: string;
  url?: string;
  /** The key in its Authorization header. */
  token?: string;
  command?: string;
  args?: string[];
}

function bearerOf(headers: unknown): string | undefined {
  if (!isObject(headers)) return undefined;
  const value = headers["Authorization"];
  const match = typeof value === "string" ? /^Bearer[ \t]+(\S+)\s*$/.exec(value) : null;
  return match?.[1];
}

/** Codex's or Claude Code's `worktable` and `worktable-…` entries, with their keys. */
export function readWorktableEntryConfigs(id: "codex" | "claude-code"): WorktableEntryConfig[] {
  const surface = configSurface(id)!;
  if (!existsSync(surface.path)) return [];
  return worktableEntries(id).map(({ name }) => {
    const stored = storedEntry(surface, name);
    if (!isObject(stored)) return { name };
    const url = entryUrl(stored);
    const token = bearerOf(stored[id === "codex" ? "http_headers" : "headers"]);
    const command = stored["command"];
    const args = stored["args"];
    return {
      name,
      ...(url ? { url } : {}),
      ...(token ? { token } : {}),
      ...(typeof command === "string" ? { command } : {}),
      ...(Array.isArray(args) && args.every((arg) => typeof arg === "string") ? { args: args as string[] } : {}),
    };
  });
}

/** The entry exactly as Codex or Claude Code stores this target. */
function stdioEntry(id: "codex" | "claude-code", target: StdioTarget): Record<string, unknown> {
  if (id === "claude-code") {
    return { type: "stdio", command: target.command, args: target.args, env: target.env ?? {} };
  }
  return {
    command: target.command,
    args: target.args,
    ...(target.envVars?.length ? { env_vars: target.envVars } : {}),
    ...(target.env && Object.keys(target.env).length > 0 ? { env: target.env } : {}),
  };
}

/** Whether the entry already runs exactly this target. */
export function hasStdioEntry(id: "codex" | "claude-code", name: string, target: StdioTarget): boolean {
  const surface = configSurface(id)!;
  if (!existsSync(surface.path)) return false;
  return sameValue(storedEntry(surface, name), stdioEntry(id, target));
}

function codexStdioBlock(name: string, target: StdioTarget): string {
  if (!isWorktableEntry(name)) throw new Error(`"${name}" is not a Worktable entry name.`);
  const list = (values: string[]) => `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;
  const lines = [`[mcp_servers.${name}]`, `command = ${JSON.stringify(target.command)}`, `args = ${list(target.args)}`];
  if (target.envVars?.length) lines.push(`env_vars = ${list(target.envVars)}`);
  const env = Object.entries(target.env ?? {});
  if (env.length > 0) {
    lines.push(`env = { ${env.map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(", ")} }`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Write the entry that runs this target, replacing whatever Worktable entry
 * had the name. Throws when it can't, leaving the file as it was.
 */
export function writeStdioEntry(id: "codex" | "claude-code", name: string, target: StdioTarget): void {
  if (id === "codex") {
    const path = codexPath();
    const block = codexStdioBlock(name, target);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (codexEntrySections(text, name).length === 0 && text && codexEntryConfig(text, name)) {
      throw new Error(`${path} defines mcp_servers.${name} outside a replaceable TOML table; it was left unchanged.`);
    }
    const next = replaceCodexEntrySections(text, name, block);
    parseCodexConfig(next);
    writeFilePrivate(path, `${next.trimEnd()}\n`, existingMode(path));
    return;
  }
  // `claude mcp add` refuses a name it has.
  if (clientEntries(id).some((listed) => listed.name === name)) removeWorktableEntry(id, name);
  const env = Object.entries(target.env ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
  const result = spawnSync(
    claudeCodeCommand(),
    ["mcp", "add", "--scope", "user", name, ...env, "--", target.command, ...target.args],
    { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: spawnEnv() }
  );
  if (result.status !== 0) {
    throw new Error((result.stderr ?? "").toString().trim() || `Claude Code didn't add the ${name} server.`);
  }
}

/** Remove one of Worktable's own entries. Throws when it can't. */
export function removeWorktableEntry(id: "codex" | "claude-code", name: string): void {
  if (!isWorktableEntry(name)) throw new Error(`"${name}" is not a Worktable entry name.`);
  if (id === "codex") {
    removeCodex(codexPath(), name);
    return;
  }
  const removed = claudeCodeRemoveForReplace(name);
  if (!removed.ok) throw new Error(removed.message ?? `Claude Code didn't remove the ${name} server.`);
}

// ---- Connector transaction surface -------------------------------------------

/** One file's state before a transaction, and what the transaction wrote. */
export interface FileSnapshot {
  configPath: string;
  existed: boolean;
  contents?: Buffer;
  mode?: number;
  symlinkTarget?: string;
  mutationCaptured?: boolean;
  postMutation?: {
    existed: boolean;
    contents?: Buffer;
    mode?: number;
    symlinkTarget?: string;
  };
}

export interface ClientConfigSnapshot extends FileSnapshot {
  id: ConnectorInstallableMcpClientId;
  /** Other files this client's setup writes, such as Claude Code's settings. */
  others?: FileSnapshot[];
}

export interface PreflightOutcome {
  id: ConnectorInstallableMcpClientId;
  ok: boolean;
  configPath: string | null;
  existing: boolean;
  snapshot?: ClientConfigSnapshot;
  message?: string;
  /** The client already has exactly this tokenless entry; nothing to write. */
  unchanged?: boolean;
  /** The entry is already exactly this; only the account's Worktable needs turning off. */
  keepEntry?: boolean;
  /** The entry this Worktable takes in the client, settled when preflight had a target. */
  entry?: string;
}

export interface RestoreOutcome {
  id: ConnectorInstallableMcpClientId;
  ok: boolean;
  message?: string;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

function ensureWritableTarget(path: string): void {
  if (pathEntryExists(path)) {
    const link = lstatSync(path);
    const stat = statSync(path);
    if (!stat.isFile()) throw new Error(`${path} is not a regular file.`);
    accessSync(path, constants.R_OK | constants.W_OK);
    // Regular files are replaced through an adjacent temp+rename, which
    // requires directory write and traversal permission. Existing symlinks
    // are deliberately written through to preserve dotfile-manager links.
    if (!link.isSymbolicLink()) {
      accessSync(dirname(path), constants.W_OK | constants.X_OK);
    }
    return;
  }

  let parent = dirname(path);
  while (!existsSync(parent)) {
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  const stat = statSync(parent);
  if (!stat.isDirectory()) {
    throw new Error(`${parent} is not a directory.`);
  }
  accessSync(parent, constants.W_OK | constants.X_OK);
}

function snapshotFile(configPath: string): FileSnapshot {
  if (!pathEntryExists(configPath)) return { configPath, existed: false };
  const link = lstatSync(configPath);
  const stat = statSync(configPath);
  return {
    configPath,
    existed: true,
    contents: readFileSync(configPath),
    mode: stat.mode & 0o777,
    ...(link.isSymbolicLink() ? { symlinkTarget: readlinkSync(configPath) } : {}),
  };
}

function snapshotClientConfig(
  id: ConnectorInstallableMcpClientId,
  configPath: string,
  otherPaths: string[] = []
): ClientConfigSnapshot {
  return {
    id,
    ...snapshotFile(configPath),
    ...(otherPaths.length > 0 ? { others: otherPaths.map(snapshotFile) } : {}),
  };
}

/** Every file a snapshot covers, the client's own config first. */
function snapshotFiles(snapshot: ClientConfigSnapshot): FileSnapshot[] {
  return [snapshot, ...(snapshot.others ?? [])];
}

function currentConfigState(configPath: string): NonNullable<FileSnapshot["postMutation"]> {
  if (!pathEntryExists(configPath)) return { existed: false };
  const link = lstatSync(configPath);
  const stat = statSync(configPath);
  if (!stat.isFile()) throw new Error(`${configPath} is not a regular file.`);
  return {
    existed: true,
    contents: readFileSync(configPath),
    mode: stat.mode & 0o777,
    ...(link.isSymbolicLink() ? { symlinkTarget: readlinkSync(configPath) } : {}),
  };
}

function configStatesEqual(
  left: NonNullable<FileSnapshot["postMutation"]>,
  right: NonNullable<FileSnapshot["postMutation"]>
): boolean {
  return (
    left.existed === right.existed &&
    left.mode === right.mode &&
    left.symlinkTarget === right.symlinkTarget &&
    (left.contents === undefined
      ? right.contents === undefined
      : right.contents !== undefined && left.contents.equals(right.contents))
  );
}

function snapshotInitialState(snapshot: FileSnapshot): NonNullable<FileSnapshot["postMutation"]> {
  return {
    existed: snapshot.existed,
    ...(snapshot.contents ? { contents: snapshot.contents } : {}),
    ...(snapshot.mode !== undefined ? { mode: snapshot.mode } : {}),
    ...(snapshot.symlinkTarget ? { symlinkTarget: snapshot.symlinkTarget } : {}),
  };
}

/** Recheck the preflight snapshot immediately before mutation (TOCTOU guard). */
export function validateClientConfigSnapshot(snapshot: ClientConfigSnapshot): RestoreOutcome {
  try {
    for (const file of snapshotFiles(snapshot)) {
      if (!configStatesEqual(currentConfigState(file.configPath), snapshotInitialState(file))) {
        throw new Error(`${file.configPath} changed after preflight; rerun the command against the current config`);
      }
    }
    return { id: snapshot.id, ok: true };
  } catch (err) {
    return { id: snapshot.id, ok: false, message: (err as Error).message };
  }
}

/** Capture exactly what this transaction wrote so rollback cannot clobber a later edit. */
export function captureClientConfigMutation(snapshot: ClientConfigSnapshot): RestoreOutcome {
  try {
    for (const file of snapshotFiles(snapshot)) {
      file.postMutation = currentConfigState(file.configPath);
      file.mutationCaptured = true;
    }
    return { id: snapshot.id, ok: true };
  } catch (err) {
    // Rolling back one file without the other would leave half a setup.
    for (const file of snapshotFiles(snapshot)) file.mutationCaptured = false;
    return { id: snapshot.id, ok: false, message: (err as Error).message };
  }
}

interface ConfigSurface {
  path: string;
  kind: "codex" | "json";
  places?: JsonEntryPlaces;
}

function configSurface(id: ConnectorInstallableMcpClientId): ConfigSurface | null {
  switch (id) {
    case "claude-code":
      return { path: claudeCodePath(), kind: "json", places: [["mcpServers"]] };
    case "codex":
      return { path: codexPath(), kind: "codex" };
    case "cursor":
      return { path: cursorPath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.cursor };
    case "opencode":
      return { path: opencodePath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.opencode };
    case "kilo":
      return { path: kiloPath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.kilo };
    case "vscode":
      return {
        path: vscodePath() ?? defaultVscodePath(),
        kind: "json",
        places: JSON_CLIENT_ENTRY_PLACES.vscode,
      };
    case "copilot":
      return { path: copilotPath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.copilot };
    case "antigravity":
      return { path: antigravityPath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.antigravity };
    case "devin":
      return { path: devinPath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.devin };
    case "junie":
      return { path: juniePath(), kind: "json", places: JSON_CLIENT_ENTRY_PLACES.junie };
    case "zed":
    case "cline":
    case "warp":
    case "pi":
    case "droid":
    case "amp":
    case "kiro":
      return { path: LISTED_PATHS[id](), kind: "json", places: JSON_CLIENT_ENTRY_PLACES[id] };
  }
}

/** Every server this client lists at the level Worktable writes: Worktable's and the person's own. */
export function clientEntries(id: ConnectorInstallableMcpClientId): ClientEntry[] {
  const surface = configSurface(id);
  if (!surface) return [];
  if (surface.kind === "codex") return codexEntries(surface.path);
  return existsSync(surface.path) ? jsonEntries(readJsonObject(surface.path), surface.places!) : [];
}

/** The Worktable entries this client has. */
export function worktableEntries(id: ConnectorInstallableMcpClientId): ClientEntry[] {
  return clientEntries(id).filter((entry) => isWorktableEntry(entry.name));
}

/**
 * The entry a Worktable takes in this client: the one already calling its
 * address (an install's or the Worktable's own), else `worktable` while that is free, else one named after it that
 * nothing else uses. It never takes another Worktable's.
 */
export function entryFor(id: ConnectorInstallableMcpClientId, target: ConnectTarget): string {
  const entries = clientEntries(id);
  const own = entries
    .filter(
      (entry) =>
        isWorktableEntry(entry.name) &&
        sameEndpoint(worktableAddress(entry.url), worktableAddress(target.endpoint)!)
    )
    .sort((left, right) => Number(right.name === DEFAULT_ENTRY) - Number(left.name === DEFAULT_ENTRY))[0];
  if (own) return own.name;
  const taken = new Set(entries.map((entry) => entry.name));
  if (!taken.has(DEFAULT_ENTRY)) return DEFAULT_ENTRY;
  const named = namedEntry(target.name);
  if (named && !taken.has(named)) return named;
  const base = named ?? DEFAULT_ENTRY;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The entry the connector writes for a tokenless target. */
function tokenlessEntry(id: ConnectorInstallableMcpClientId, endpoint: string): Record<string, unknown> {
  switch (id) {
    case "claude-code":
      return { type: "http", url: endpoint };
    case "codex":
      return { url: endpoint };
    case "cursor":
      return cursorEntry(endpoint);
    case "opencode":
    case "kilo":
      return opencodeEntry(endpoint);
    case "vscode":
      return vscodeEntry(endpoint);
    case "copilot":
      return copilotEntry(endpoint);
    case "antigravity":
      return antigravityEntry(endpoint);
    case "devin":
      return devinEntry(endpoint);
    case "junie":
      return junieEntry(endpoint);
    case "zed":
    case "cline":
    case "warp":
    case "pi":
    case "droid":
    case "amp":
    case "kiro":
      return listedEntry(id, endpoint);
  }
}

function storedEntry(surface: ConfigSurface, name: string): unknown {
  if (surface.kind === "codex") {
    try {
      return codexEntryConfig(readFileSync(surface.path, "utf8"), name);
    } catch {
      return undefined;
    }
  }
  return jsonEntry(readJsonObject(surface.path), surface.places!, name);
}

/**
 * How a client's entry stands against a Worktable: `keyless` is exactly the
 * entry a tokenless setup writes for it, `other` calls it some other way, such
 * as with a key, and `elsewhere` calls another address.
 */
export function entryStanding(
  id: ConnectorInstallableMcpClientId,
  name: string,
  endpoint: string
): "missing" | "elsewhere" | "keyless" | "other" {
  const surface = configSurface(id);
  if (!surface || !existsSync(surface.path)) return "missing";
  const stored = storedEntry(surface, name);
  if (!isObject(stored)) return "missing";
  if (!sameEndpoint(entryUrl(stored), endpoint)) return "elsewhere";
  return sameValue(stored, tokenlessEntry(id, endpoint)) ? "keyless" : "other";
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) =>
      sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
    )
  );
}

/**
 * Prove a connector mutation is viable and snapshot its rollback point before
 * the one-use pairing code is redeemed. It also settles which entry this
 * Worktable takes: `entry` when the caller knows it, else the one `entryFor`
 * finds for the target, so a run never writes over another Worktable's.
 */
export function preflightClient(
  id: ConnectorInstallableMcpClientId,
  options: { replace: boolean; target?: ConnectTarget; entry?: string }
): PreflightOutcome {
  const surface = configSurface(id);
  if (!surface) {
    return {
      id,
      ok: false,
      configPath: null,
      existing: false,
      message: "This client has no writable automatic config surface.",
    };
  }
  if (id === "claude-code" && !claudeCodeAvailable()) {
    return {
      id,
      ok: false,
      configPath: surface.path,
      existing: false,
      message: "Claude Code CLI not found.",
    };
  }

  try {
    ensureWritableTarget(surface.path);
    if (surface.kind === "json" && existsSync(surface.path)) {
      const root = readJsonObjectForMutation(surface.path);
      for (const keys of surface.places!) {
        let node: unknown = root;
        for (const [depth, key] of keys.entries()) {
          node = (node as Record<string, unknown>)[key];
          if (node === undefined) break;
          if (!node || typeof node !== "object" || Array.isArray(node)) {
            throw new Error(
              `${surface.path} has a non-object ${keys.slice(0, depth + 1).join(".")} value; it was left unchanged.`
            );
          }
        }
      }
    }
    const entry = options.entry ?? (options.target ? entryFor(id, options.target) : undefined);
    const name = entry ?? DEFAULT_ENTRY;
    const existing =
      surface.kind === "codex"
        ? hasCodexEntry(surface.path, name)
        : clientEntries(id).some((listed) => listed.name === name);

    // Fails, leaving everything as it was, when Claude Code's settings can't be
    // edited. Codex's config is checked when its entry is written.
    if (id === "claude-code") {
      ensureWritableTarget(claudeCodeSettingsPath());
      claudeSettingsForMutation(claudeCodeSettingsPath());
    }

    if (id === "claude-code") {
      const scoped = claudeCodeScopePreflight(name);
      if (!scoped.ok) throw new Error(scoped.message);
      if (scoped.shadowed) {
        return {
          id,
          ok: false,
          configPath: surface.path,
          existing: true,
          message: scoped.message,
        };
      }
    }

    const settled = entry ? { entry } : {};
    // Running the same tokenless command again finds exactly the entry it
    // writes: that is already done. --replace still rewrites it.
    if (
      existing &&
      entry &&
      !options.replace &&
      options.target &&
      !options.target.token &&
      !options.target.tokenPending &&
      sameValue(storedEntry(surface, entry), tokenlessEntry(id, options.target.endpoint))
    ) {
      if (accountWorktablesOn(id, options.target.endpoint).length === 0) {
        return { id, ok: true, configPath: surface.path, existing: true, unchanged: true, ...settled };
      }
      return {
        id,
        ok: true,
        configPath: surface.path,
        existing: true,
        keepEntry: true,
        ...settled,
        snapshot: snapshotClientConfig(id, surface.path, otherPaths(id)),
      };
    }
    return {
      id,
      ok: true,
      configPath: surface.path,
      existing,
      ...settled,
      snapshot: snapshotClientConfig(id, surface.path, otherPaths(id)),
    };
  } catch (err) {
    return {
      id,
      ok: false,
      configPath: surface.path,
      existing: false,
      message: redactBearer((err as Error).message),
    };
  }
}

/** Files besides its own config that setting up this client writes. */
function otherPaths(id: ConnectorInstallableMcpClientId): string[] {
  return id === "claude-code" ? [claudeCodeSettingsPath()] : [];
}

/** Restore the exact pre-connector bytes of every file (or remove one the transaction created). */
export function restoreClientConfig(snapshot: ClientConfigSnapshot): RestoreOutcome {
  const failed = snapshotFiles(snapshot)
    .reverse()
    .flatMap((file) => restoreFile(file) ?? []);
  return failed.length === 0 ? { id: snapshot.id, ok: true } : { id: snapshot.id, ok: false, message: failed.join("; ") };
}

/** Restores one file; the reason when it can't. */
function restoreFile(snapshot: FileSnapshot): string | undefined {
  try {
    if (!snapshot.mutationCaptured || !snapshot.postMutation) {
      throw new Error("the connector could not capture a safe rollback point");
    }
    // A file the transaction left as it was has nothing to undo.
    if (configStatesEqual(snapshot.postMutation, snapshotInitialState(snapshot))) return undefined;
    const current = currentConfigState(snapshot.configPath);
    if (!configStatesEqual(current, snapshot.postMutation)) {
      throw new Error(
        `${snapshot.configPath} changed again after Worktable wrote it; refusing to overwrite the newer edit`
      );
    }

    if (!snapshot.existed) {
      rmSync(snapshot.configPath, { force: true });
      return undefined;
    }

    if (snapshot.symlinkTarget) {
      let sameLink = false;
      try {
        sameLink =
          lstatSync(snapshot.configPath).isSymbolicLink() &&
          readlinkSync(snapshot.configPath) === snapshot.symlinkTarget;
      } catch {
        // Restore the original link below.
      }
      if (!sameLink) {
        rmSync(snapshot.configPath, { recursive: true, force: true });
        mkdirSync(dirname(snapshot.configPath), {
          recursive: true,
          mode: 0o700,
        });
        symlinkSync(snapshot.symlinkTarget, snapshot.configPath);
      }
    }
    writeFilePrivate(snapshot.configPath, snapshot.contents!, snapshot.mode ?? 0o600);
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

// ---- Connector-facing install surface -----------------------------------------

export interface InstallOutcome {
  id: ConnectorInstallableMcpClientId;
  ok: boolean;
  /** File the entry was written to; null for CLI-managed clients. */
  configPath: string | null;
  message?: string;
  /** Shown to the user after install (e.g. "restart Cursor"). */
  restartHint?: string;
  /** The account's Worktable connections this install turned off in the client. */
  turnedOff?: string[];
  /** The entry this Worktable has in the client. */
  entry?: string;
}

/** Is this client present on THIS machine (weak signal: CLI or config file). */
export function detectClient(id: ConnectorInstallableMcpClientId): boolean {
  switch (id) {
    case "claude-code":
      return claudeCodeAvailable();
    case "codex":
      return commandExists("codex") || existsSync(codexPath());
    case "cursor":
      return existsSync(cursorPath()) || existsSync(join(homedir(), ".cursor"));
    case "opencode":
      return commandExists("opencode") || existsSync(opencodePath());
    case "kilo":
      return commandExists("kilo") || existsSync(dirname(kiloPath()));
    case "vscode":
      return vscodePath() !== null || commandExists("code");
    case "copilot":
      return commandExists("copilot") || existsSync(copilotPath());
    case "antigravity":
      return commandExists("agy") || existsSync(dirname(antigravityPath()));
    case "devin":
      return commandExists("devin") || existsSync(dirname(devinPath()));
    case "junie":
      return commandExists("junie") || existsSync(dirname(dirname(juniePath())));
    case "zed":
      return commandExists("zed") || commandExists("zeditor") || existsSync(dirname(zedPath()));
    case "cline":
      // Its folder or data folder, wherever CLINE_DIR or CLINE_DATA_DIR moved them.
      return (
        commandExists("cline") ||
        existsSync(join(homedir(), ".cline")) ||
        Boolean(process.env["CLINE_DIR"]?.trim() && existsSync(process.env["CLINE_DIR"].trim())) ||
        existsSync(dirname(dirname(clinePath())))
      );
    // Warp has no command of its own; its folder appears once it runs.
    case "warp":
      return existsSync(dirname(warpPath()));
    // `pi` is a common name, so only Pi's own folder counts.
    case "pi":
      return existsSync(dirname(piPath()));
    case "droid":
      return commandExists("droid") || existsSync(dirname(droidPath()));
    case "amp":
      return commandExists("amp") || existsSync(dirname(ampPath()));
    case "kiro":
      return commandExists("kiro-cli") || existsSync(dirname(dirname(kiroPath())));
  }
}

/**
 * Write this Worktable's MCP entry for one connector-installable client: the
 * `entry` preflight settled, or the one `entryFor` finds now.
 * Never throws: a failed write (unwritable path, parent-is-a-file, ...) is a
 * failed outcome, so the connector can report it and continue with the rest.
 */
export function installClient(
  id: ConnectorInstallableMcpClientId,
  target: ConnectTarget,
  options: { entry?: string; keepEntry?: boolean } = {}
): InstallOutcome {
  try {
    const entry = options.entry ?? entryFor(id, target);
    const outcome = options.keepEntry
      ? { id, ok: true, configPath: configSurface(id)?.path ?? null }
      : installClientUnsafe(id, target, entry);
    if (!outcome.ok) return outcome;
    const turnedOff = turnOffAccountWorktable(id, target.endpoint);
    return { ...outcome, entry, ...(turnedOff.length > 0 ? { turnedOff } : {}) };
  } catch (err) {
    return {
      id,
      ok: false,
      configPath: null,
      message: redactBearer((err as Error).message),
    };
  }
}

function installClientUnsafe(
  id: ConnectorInstallableMcpClientId,
  target: ConnectTarget,
  entry: string
): InstallOutcome {
  switch (id) {
    case "claude-code": {
      // `claude mcp add` refuses a name it has, so this Worktable's own goes first.
      if (clientEntries(id).some((listed) => listed.name === entry)) {
        const removed = claudeCodeRemoveForReplace(entry);
        if (!removed.ok) {
          return {
            id,
            ok: false,
            configPath: claudeCodePath(),
            message: removed.message ?? "Could not remove the existing Worktable server.",
          };
        }
      }
      const result = claudeCodeAdd(target.endpoint, target.token, entry, target.machine);
      return {
        id,
        ok: result.ok,
        configPath: claudeCodePath(),
        ...(result.message ? { message: result.message } : {}),
      };
    }
    case "codex": {
      writeCodexUrl(target.endpoint, target.token, codexPath(), entry, target.machine);
      return {
        id,
        ok: true,
        configPath: codexPath(),
        restartHint: "Restart Codex sessions to pick up the new server.",
      };
    }
    case "cursor": {
      setupJsonUrl(cursorPath(), JSON_CLIENT_ENTRY_PLACES.cursor, cursorEntry(target.endpoint, target.token), entry);
      return {
        id,
        ok: true,
        configPath: cursorPath(),
        restartHint: "Restart Cursor to pick up the new server.",
      };
    }
    case "opencode": {
      setupJsonUrl(opencodePath(), JSON_CLIENT_ENTRY_PLACES.opencode, opencodeEntry(target.endpoint, target.token), entry);
      return { id, ok: true, configPath: opencodePath(), restartHint: "Restart OpenCode to load Worktable." };
    }
    case "kilo": {
      const path = kiloPath();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES.kilo, opencodeEntry(target.endpoint, target.token), entry);
      return { id, ok: true, configPath: path, restartHint: "Run /reload in Kilo, or start a new session, to load Worktable." };
    }
    case "vscode": {
      const path = vscodePath() ?? defaultVscodePath();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES.vscode, vscodeEntry(target.endpoint, target.token), entry);
      return {
        id,
        ok: true,
        configPath: path,
        restartHint: "Reload VS Code windows to pick up the new server.",
      };
    }
    case "copilot": {
      const path = copilotPath();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES.copilot, copilotEntry(target.endpoint, target.token), entry);
      return { id, ok: true, configPath: path, restartHint: "Start a new Copilot CLI session to load Worktable." };
    }
    case "antigravity": {
      const path = antigravityPath();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES.antigravity, antigravityEntry(target.endpoint, target.token), entry);
      return { id, ok: true, configPath: path, restartHint: "Start a new Antigravity conversation to load Worktable." };
    }
    case "devin": {
      const path = devinPath();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES.devin, devinEntry(target.endpoint, target.token), entry);
      return { id, ok: true, configPath: path, restartHint: "Start a new Devin session to load Worktable." };
    }
    case "junie": {
      const path = juniePath();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES.junie, junieEntry(target.endpoint, target.token), entry);
      return { id, ok: true, configPath: path, restartHint: "Start a new Junie session to load Worktable." };
    }
    case "zed":
    case "cline":
    case "warp":
    case "pi":
    case "droid":
    case "amp":
    case "kiro": {
      const path = LISTED_PATHS[id]();
      setupJsonUrl(path, JSON_CLIENT_ENTRY_PLACES[id], listedEntry(id, target.endpoint, target.token), entry);
      return { id, ok: true, configPath: path, restartHint: LISTED_RESTART_HINTS[id] };
    }
  }
}

// ---- OAuth sign-in -------------------------------------------------------------

/** The client's own command that signs it in to this Worktable's entry. */
function signInCommand(id: ConnectorInstallableMcpClientId, entry: string): string[] | null {
  switch (id) {
    case "claude-code":
      return claudeCodeAvailable() ? [claudeCodeCommand(), "mcp", "login", entry] : null;
    case "codex":
      return commandExists("codex") ? ["codex", "mcp", "login", entry] : null;
    case "opencode":
      return commandExists("opencode") ? ["opencode", "mcp", "auth", entry] : null;
    case "kilo":
      return commandExists("kilo") ? ["kilo", "mcp", "auth", entry] : null;
    case "devin":
      return commandExists("devin") ? ["devin", "mcp", "login", entry] : null;
    case "pi":
      return commandExists("pi") ? ["pi", "mcp", "login", entry] : null;
    case "droid":
      return commandExists("droid") ? ["droid", "mcp", "auth"] : null;
    case "zed":
    case "cline":
    case "warp":
    case "amp":
    case "kiro":
    case "junie":
    case "cursor":
    case "vscode":
    case "copilot":
    case "antigravity":
      return null;
  }
}

/** How a person signs the client in themselves, when it can't happen here. */
export function signInInstruction(id: ConnectorInstallableMcpClientId, entry = DEFAULT_ENTRY): string {
  if (signsInInApp(id)) return IN_APP_SIGN_IN[id].replace(/\bworktable\b/g, entry);
  switch (id) {
    case "claude-code":
      return `Open Claude Code, type /mcp, choose ${entry} and sign in.`;
    case "codex":
      return commandExists("codex")
        ? `Run: codex mcp login ${entry}`
        : `Open Codex, then sign in to ${entry} from its MCP settings.`;
    case "opencode":
      return `Run: opencode mcp auth ${entry}`;
    case "kilo":
      return `Run: kilo mcp auth ${entry}`;
    case "devin":
      return commandExists("devin")
        ? `Run: devin mcp login ${entry}`
        : `Open Devin, then sign in to ${entry} from its MCP settings.`;
    case "pi":
      return `Run: pi mcp login ${entry}`;
    case "droid":
      return "Run: droid mcp auth";
  }
}

export type SignInResult = "signed-in" | "failed" | "cancelled" | "no-terminal" | "no-command";

/**
 * Run the client's own OAuth sign-in on the person's terminal. Under
 * `curl … | sh` stdin is the script, so the sign-in reads from /dev/tty;
 * without one (an agent ran the command) the person signs in themselves.
 * Ctrl+C reaches the sign-in as well; the connector keeps running so it can
 * say how to finish.
 */
export async function signInClient(
  id: ConnectorInstallableMcpClientId,
  onStart: () => void = () => {},
  entry = DEFAULT_ENTRY
): Promise<SignInResult> {
  const command = signInCommand(id, entry);
  if (!command) return "no-command";
  let tty: number;
  try {
    tty = openSync("/dev/tty", "r");
  } catch {
    return "no-terminal";
  }
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
  };
  process.on("SIGINT", interrupt);
  try {
    onStart();
    const result = spawnSync(command[0]!, command.slice(1), {
      stdio: [tty, "inherit", "inherit"],
      env: spawnEnv(),
    });
    // A Ctrl+C during the blocking sign-in is delivered once the loop runs.
    await new Promise((resolve) => setImmediate(resolve));
    if (interrupted || result.signal === "SIGINT" || result.status === 130) return "cancelled";
    return result.status === 0 ? "signed-in" : "failed";
  } finally {
    process.off("SIGINT", interrupt);
    closeSync(tty);
  }
}

/**
 * Have a signed-in client connect to Worktable once. Cloud lists an agent
 * from its first MCP request, so this is what lets Worktable notice it
 * without the person opening the client first. False when it couldn't.
 */
export async function connectClientOnce(
  id: ConnectorInstallableMcpClientId,
  entry = DEFAULT_ENTRY
): Promise<boolean> {
  switch (id) {
    case "claude-code": {
      // `mcp get` health-checks the server, which connects with the new sign-in.
      const result = spawnSync(claudeCodeCommand(), ["mcp", "get", entry], {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        env: spawnEnv(),
        timeout: 60_000,
      });
      return result.status === 0 && /Status:.*Connected/i.test(result.stdout ?? "");
    }
    case "codex":
      return codexConnectOnce(entry);
    case "cursor":
    case "opencode":
    case "kilo":
    case "vscode":
    case "copilot":
    case "antigravity":
    case "devin":
    case "junie":
    case "zed":
    case "cline":
    case "warp":
    case "pi":
    case "droid":
    case "amp":
    case "kiro":
      return false;
  }
}

/** Codex's app server starts its MCP servers to report their status. */
function codexConnectOnce(entry: string): Promise<boolean> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("codex", ["app-server"], { stdio: ["pipe", "pipe", "ignore"], env: spawnEnv() });
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    let buffered = "";
    const finish = (connected: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve(connected);
    };
    const timer = setTimeout(() => finish(false), 60_000);
    child.on("error", () => finish(false));
    child.on("exit", () => finish(false));
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      buffered += chunk;
      let newline: number;
      while ((newline = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        let message: { id?: unknown; result?: { data?: unknown } };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== 1) continue;
        const servers = Array.isArray(message.result?.data) ? (message.result.data as Array<Record<string, unknown>>) : [];
        const worktable = servers.find((server) => server["name"] === entry);
        const tools = worktable?.["tools"];
        finish(Boolean(tools && typeof tools === "object" && Object.keys(tools).length > 0));
      }
    });
    child.stdin!.on("error", () => finish(false));
    child.stdin!.write(
      [
        { method: "initialize", id: 0, params: { clientInfo: { name: "worktable-connect", version: "1" } } },
        { method: "initialized" },
        { method: "mcpServerStatus/list", id: 1, params: {} },
      ]
        .map((message) => JSON.stringify(message))
        .join("\n") + "\n"
    );
  });
}

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  AGENT_RULES_LINE,
  CLAUDE_CODE_AGENT_RULES_LINE,
  CODEX_AGENT_RULES_LINE,
  EARLIER_AGENT_RULES_LINES,
  agentRulesLineFor,
  hasAgentRulesFile,
  type AgentRulesClientId,
} from "@worktable/types/agent-rules";
import {
  CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  MCP_CLIENTS,
  type ConnectorInstallableMcpClientId,
} from "@worktable/types/mcp-clients";

// ============================================================
// Worktable in an agent's own rules
// ============================================================
//
// An agent reads its user-level rules file in every session. With Worktable's
// line there, it saves work in Worktable without being asked, so setup offers
// to add it. The line sits between two markers, so a later setup updates it in
// place and removing Worktable from the agent takes it out again. Nothing
// outside the markers changes. Runs under plain Node 18+, like the connector.

export const AGENT_RULES_START = "<!-- worktable:start -->";
export const AGENT_RULES_END = "<!-- worktable:end -->";

/** Files that hold only Worktable's block, in agents that read a whole folder. */
const OWN_FILES: ReadonlySet<AgentRulesClientId> = new Set(["cline", "kiro"]);

function env(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/** HOME as it is now: Bun's homedir() keeps the value it started with. */
function homeDir(): string {
  return (process.platform === "win32" ? undefined : env("HOME")) ?? homedir();
}

function xdgConfigDir(): string {
  return env("XDG_CONFIG_HOME") ?? join(homeDir(), ".config");
}

/** Windows apps that keep their settings in %APPDATA%. */
function appDataDir(): string | undefined {
  return process.platform === "win32" ? env("APPDATA") : undefined;
}

/** Codex and Pi read AGENTS.override.md instead of AGENTS.md when it has rules. */
function agentsFileIn(dir: string): string {
  const override = join(dir, "AGENTS.override.md");
  try {
    if (readFileSync(override, "utf8").trim()) return override;
  } catch {
    // No override: the agent reads AGENTS.md.
  }
  return join(dir, "AGENTS.md");
}

/** The user-level rules file an agent reads in every session, or null when it keeps none. */
export function agentRulesPath(id: ConnectorInstallableMcpClientId): string | null {
  if (!hasAgentRulesFile(id)) return null;
  const home = homeDir();
  switch (id) {
    case "claude-code":
      return join(env("CLAUDE_CONFIG_DIR") ?? join(home, ".claude"), "CLAUDE.md");
    case "codex":
      return agentsFileIn(env("CODEX_HOME") ?? join(home, ".codex"));
    case "opencode":
      return join(xdgConfigDir(), "opencode", "AGENTS.md");
    case "kilo":
      return join(xdgConfigDir(), "kilo", "AGENTS.md");
    case "vscode":
    case "copilot":
      return join(env("COPILOT_HOME") ?? join(home, ".copilot"), "copilot-instructions.md");
    case "antigravity":
      return join(home, ".gemini", "GEMINI.md");
    case "devin":
      return join(appDataDir() ?? xdgConfigDir(), "devin", "AGENTS.md");
    case "junie":
      return join(env("JUNIE_HOME") ?? join(home, ".junie"), "AGENTS.md");
    case "zed": {
      const appData = appDataDir();
      return appData ? join(appData, "Zed", "AGENTS.md") : join(xdgConfigDir(), "zed", "AGENTS.md");
    }
    case "cline":
      return join(env("CLINE_DIR") ?? join(home, ".cline"), "rules", "worktable.md");
    case "warp":
      return join(home, ".agents", "AGENTS.md");
    case "pi":
      return agentsFileIn(env("PI_CODING_AGENT_DIR") ?? join(home, ".pi", "agent"));
    case "droid":
      return join(home, ".factory", "AGENTS.md");
    case "amp":
      return join(xdgConfigDir(), "amp", "AGENTS.md");
    case "kiro":
      return join(home, ".kiro", "steering", "worktable.md");
  }
}

/** A path as a person reads it, with their home folder as ~. */
export function shownPath(path: string): string {
  const home = homeDir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

interface Block {
  start: number;
  end: number;
}

type Found = { block: Block } | { block: null; broken: boolean };

function count(text: string, marker: string): number {
  return text.split(marker).length - 1;
}

function findBlock(text: string): Found {
  const starts = count(text, AGENT_RULES_START);
  const ends = count(text, AGENT_RULES_END);
  if (starts === 0 && ends === 0) return { block: null, broken: false };
  const start = text.indexOf(AGENT_RULES_START);
  const end = text.indexOf(AGENT_RULES_END);
  // Exactly one start, then one end. Anything else is something the person
  // changed, and the range is no longer surely Worktable's: leave it.
  if (starts !== 1 || ends !== 1 || end < start) return { block: null, broken: true };
  return { block: { start, end: end + AGENT_RULES_END.length } };
}

const officialLines = new Set([
  AGENT_RULES_LINE,
  CLAUDE_CODE_AGENT_RULES_LINE,
  CODEX_AGENT_RULES_LINE,
  ...EARLIER_AGENT_RULES_LINES,
]);

function officialBlock(text: string, block: Block): boolean {
  return officialLines.has(text.slice(block.start + AGENT_RULES_START.length, block.end - AGENT_RULES_END.length).trim());
}

/** An exact copy of a line Worktable offered, pasted before setup could add it. */
function pastedLine(text: string): Block | null {
  let offset = 0;
  for (const line of text.split("\n")) {
    const content = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (officialLines.has(content.trim())) return { start: offset, end: offset + content.length };
    offset += line.length + 1;
  }
  return null;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Write a rules file in one step, through a symlink and keeping its mode. */
function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  try {
    if (lstatSync(path).isSymbolicLink()) {
      writeFileSync(path, text);
      return;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644;
  const tmp = `${path}.worktable-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(tmp, text, { flag: "wx", mode });
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export type AgentRulesChange = "added" | "updated" | "unchanged" | "left";

/** Whether an agent's rules file already holds Worktable's block. */
export function hasAgentRules(id: ConnectorInstallableMcpClientId): boolean {
  const path = agentRulesPath(id);
  const text = path ? readText(path) : null;
  return text !== null && findBlock(text).block !== null;
}

/**
 * Put Worktable's line in an agent's rules file: update the block in place,
 * turn a pasted copy of an earlier line into the block, or add the block at
 * the end, creating the file when there is none. "left" means the person
 * changed a marker or the instructions, so the file stays as it is.
 */
export function addAgentRules(id: AgentRulesClientId): { path: string; change: AgentRulesChange } {
  const path = agentRulesPath(id)!;
  const text = readText(path) ?? "";
  const found = findBlock(text);
  const block = `${AGENT_RULES_START}\n${agentRulesLineFor([id])}\n${AGENT_RULES_END}`;
  let next: string;
  if (found.block) {
    if (!officialBlock(text, found.block)) return { path, change: "left" };
    next = text.slice(0, found.block.start) + block + text.slice(found.block.end);
  } else if (found.broken) {
    return { path, change: "left" };
  } else {
    const pasted = pastedLine(text);
    if (pasted) {
      next = text.slice(0, pasted.start) + block + text.slice(pasted.end);
    } else {
      const gap = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
      next = `${text}${gap}${block}\n`;
    }
  }
  if (next === text) return { path, change: "unchanged" };
  writeText(path, next);
  return { path, change: found.block ? "updated" : "added" };
}

/**
 * Take Worktable's block out of an agent's rules file, leaving everything
 * else. A file that held only the block, in a folder of rules, goes too.
 */
export function removeAgentRules(id: ConnectorInstallableMcpClientId): boolean {
  const path = agentRulesPath(id);
  if (!path) return false;
  const text = readText(path);
  const block = text === null ? null : findBlock(text).block;
  if (text === null || !block || !officialBlock(text, block)) return false;
  let before = text.slice(0, block.start);
  let after = text.slice(block.end);
  after = after.startsWith("\r\n") ? after.slice(2) : after.startsWith("\n") ? after.slice(1) : after;
  // One blank line between what was around the block, as before it came.
  if ((before === "" || before.endsWith("\n\n")) && /^\r?\n/.test(after)) after = after.replace(/^\r?\n/, "");
  // Setup added a blank line before a block at the end; it goes with it.
  if (after === "" && before.endsWith("\n\n")) before = before.slice(0, -1);
  const next = before + after;
  if (next.trim() === "" && OWN_FILES.has(id as AgentRulesClientId)) rmSync(path, { force: true });
  else writeText(path, next);
  return true;
}

/** Agents whose rules are the same file, such as VS Code and Copilot CLI. */
export function agentsSharingRules(id: ConnectorInstallableMcpClientId): ConnectorInstallableMcpClientId[] {
  const path = agentRulesPath(id);
  if (!path) return [];
  return CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.filter(
    (other) => other !== id && hasAgentRulesFile(other) && agentRulesPath(other) === path
  );
}

/**
 * Ask a yes-or-no question on the person's terminal, Yes by default. Under
 * `curl … | sh` stdin is the script, so the answer comes from /dev/tty. Null
 * when there is no terminal, or the output goes elsewhere so nobody would
 * see the question, such as when an agent runs the command.
 */
export function askOnTerminal(question: string): boolean | null {
  if (!process.stdout.isTTY) return null;
  let fd: number;
  try {
    fd = openSync("/dev/tty", "r+");
  } catch {
    return null;
  }
  try {
    writeSync(fd, `${question} (Y/n) `);
    const buffer = Buffer.alloc(256);
    let answer = "";
    while (!answer.includes("\n")) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) return null;
      answer += buffer.toString("utf8", 0, read);
    }
    const word = answer.trim().toLowerCase();
    return word === "" || word === "y" || word === "yes";
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface AgentRulesOffer {
  /** --rules adds the line without asking, --no-rules leaves it out; otherwise setup asks. */
  choice?: boolean;
  log(line: string): void;
  ask?: (question: string) => boolean | null | Promise<boolean | null>;
}

/**
 * Offer Worktable's line to each agent setup just connected that reads a
 * rules file, one question each. An agent whose rules already hold the block
 * gets it updated without a question. Returns the agents whose rules now
 * hold it.
 */
export async function offerAgentRules(
  clients: readonly ConnectorInstallableMcpClientId[],
  offer: AgentRulesOffer
): Promise<AgentRulesClientId[]> {
  const ask = offer.ask ?? askOnTerminal;
  const withRules: AgentRulesClientId[] = [];
  const done = new Set<string>();
  let shownLine: string | undefined;
  for (const id of new Set(clients)) {
    if (!hasAgentRulesFile(id)) continue;
    const label = MCP_CLIENTS[id].label;
    const path = agentRulesPath(id)!;
    try {
      // VS Code and Copilot CLI share a file: one question covers both.
      if (done.has(path)) {
        if (hasAgentRules(id)) withRules.push(id);
        continue;
      }
      let yes = hasAgentRules(id) ? offer.choice !== false : offer.choice;
      if (yes === undefined) {
        const line = agentRulesLineFor([id]);
        if (shownLine !== line) {
          offer.log("");
          offer.log("Agents follow their rules in every session. This line asks them to save work in Worktable and consider relevant Library skills.");
          offer.log(`  ${line}`);
          shownLine = line;
        }
        yes = (await ask(`Add Worktable to ${label}'s rules (${shownPath(path)})?`)) ?? false;
      }
      done.add(path);
      if (!yes) continue;
      const { change } = addAgentRules(id);
      if (change === "left") {
        offer.log(`  ${label}: left your rules as they are, since the Worktable section in ${shownPath(path)} was changed.`);
        continue;
      }
      if (change === "added") offer.log(`  ${label}: added Worktable to its rules (${shownPath(path)})`);
      if (change === "updated") offer.log(`  ${label}: updated Worktable in its rules (${shownPath(path)})`);
      withRules.push(id);
    } catch (error) {
      offer.log(`  ${label}: couldn't add Worktable to its rules: ${(error as Error).message}`);
    }
  }
  return withRules;
}

/**
 * Tell a Worktable that setup added its line to an agent's rules, which
 * finishes that step of Getting Started. Best effort: an older Worktable
 * without the route, or no answer, changes nothing here.
 */
export async function noteAgentRulesAdded(origin: string, token?: string): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/api/profile/agent-rules`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

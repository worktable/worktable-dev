import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel-core"
import { OWNER_TELLING_WORKTABLE_VERSION } from "./src/access.js"
import {
  pairWorktableChannel,
  requestWorktablePairing,
  type PairedWorktable,
  upgradeAgentConfig,
} from "./src/pairing.js"
import { connectedWorktableAccounts, worktableChannel } from "./src/channel.js"
import { setPluginRoot, setWorktableRuntime } from "./src/runtime.js"
import { DEFAULT_ACCOUNT_ID } from "./src/accounts.js"

/**
 * A connection made before 0.0.22, or an account added by hand, gets the
 * agent's tools and the Library skills folder without connecting again.
 */
function upgradeConnections(api: {
  config: Parameters<typeof connectedWorktableAccounts>[0]
}): void {
  for (const account of connectedWorktableAccounts(api.config)) {
    void upgradeAgentConfig(account)
      .then((changed) => {
        if (changed) {
          console.log(
            `Worktable: added ${account.server}'s tools and your team's Library skills to this agent. Restart the Gateway if the tools don't show.`
          )
        }
      })
      .catch((error: unknown) => {
        console.error("Worktable: couldn't add Worktable's tools to this agent:", error)
      })
  }
}

/** Say what was connected and who it now takes direction from. */
function reportPaired(result: PairedWorktable): void {
  const participant = result.participantName
    ? ` as ${result.participantName}`
    : ""
  console.log(`Configured Worktable ${result.workspaceName}${participant}.`)
  if (result.accountId !== DEFAULT_ACCOUNT_ID) {
    console.log(
      `It is added beside your other Worktables, with its tools under ${result.mcpServer}.`
    )
  }
  if (!result.access.ownerMemberId) {
    console.error(
      `This Worktable did not say who approved the connection. Unless it has one person, OpenClaw will refuse thread messages until it is updated to ${OWNER_TELLING_WORKTABLE_VERSION} or later.`
    )
  } else {
    const also = [
      result.access.trustOwnAgents === false
        ? ""
        : "the agents that person connected",
      result.access.trustAllMembers ? "all members" : "",
      result.access.trustAllAgents ? "all agents" : "",
    ].filter(Boolean)
    console.log(
      `It takes direction from the person who approved it${also.length > 0 ? ` and ${also.join(", ")}` : ""}. Everyone else is refused. If one of those people invites a guest to a thread and gives them agent access, the guest's questions also run, with this agent's tools: each one after the inviter approves it, or straight away if they chose Direct.`
    )
  }
  console.log(
    "Start or restart the OpenClaw Gateway to verify and start the channel."
  )
}

export default defineChannelPluginEntry({
  id: "worktable",
  name: "Worktable",
  description:
    "Connect OpenClaw to a persistent workspace shared with your agents—local, self-hosted, or in the cloud.",
  plugin: worktableChannel,
  setRuntime: setWorktableRuntime,
  registerCliMetadata(api) {
    api.registerCli(
      ({ program }) => {
        program
          .command("worktable")
          .description("Manage the Worktable channel")
          .command("connect")
          .description(
            "Connect Worktable: approve this installation there, or use a pairing code"
          )
          .requiredOption("--server <url>", "Worktable server origin")
          .option("--pairing-code <code>", "Single-use Worktable pairing code")
          .option("--participant-name <name>", "Worktable participant name")
          .option(
            "--agent-registration",
            "No longer supported; approve the connection in Worktable instead"
          )
          .action(
            async (options: {
              server: string
              pairingCode?: string
              participantName?: string
              agentRegistration?: boolean
            }) => {
              // OpenClaw reports a rejected command without its reason, so
              // say why here.
              try {
                if (options.agentRegistration) {
                  // That sign-up could not say who connected OpenClaw.
                  throw new Error(
                    "Agent Registration is no longer supported. Run this command without --agent-registration and approve the connection in Worktable."
                  )
                }
                if (options.pairingCode) {
                  reportPaired(
                    await pairWorktableChannel({
                      server: options.server,
                      pairingCode: options.pairingCode,
                    })
                  )
                  return
                }
                // Ask Worktable; its owner approves this installation there.
                reportPaired(
                  await requestWorktablePairing({
                    server: options.server,
                    participantName: options.participantName,
                    onApprovalNeeded({ code, approvalUrl }) {
                      // Written directly: OpenClaw masks token-like console text.
                      process.stdout.write(
                        `Approve this OpenClaw in Worktable:\n${approvalUrl}\nCheck that Worktable shows ${code}. Waiting for approval…\n`
                      )
                    },
                  })
                )
              } catch (error) {
                console.error(
                  error instanceof Error ? error.message : String(error)
                )
                process.exitCode = 1
              }
            }
          )
      },
      {
        descriptors: [
          {
            name: "worktable",
            description: "Manage the Worktable channel",
            hasSubcommands: true,
          },
        ],
      }
    )
  },
  registerFull(api) {
    setPluginRoot(api.rootDir)
    upgradeConnections(api)
  },
})

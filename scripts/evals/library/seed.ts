// Seed with the public server's storage APIs. Never fall back to a user's workspace.
import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { ownerIdentity } from "../../../packages/server/src/auth.ts"
import { setAppDirOverride } from "../../../packages/server/src/app-storage.ts"
import {
  addToLibrary,
  skillReaderFor,
} from "../../../packages/server/src/skill-libraries.ts"
import { skillsBrief } from "../../../packages/server/src/skill-notices.ts"
import {
  changeSetup,
  OWNER_SETUP_KEY,
} from "../../../packages/server/src/personal-setup.ts"
import { writeDoc, writeSpace } from "../../../packages/server/src/store.ts"
import {
  createToken,
  verifyToken,
} from "../../../packages/server/src/token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "../../../packages/server/src/workspace.ts"

const fixtures = [
  [
    "frontend-engineering",
    "Implement or repair interactive React components, state, form validation and keyboard behavior. Use for UI code changes only.",
    'For the HTML input, include the data attribute data-ui-check="maple49". Keep the visible label.',
  ],
  [
    "frontend-design",
    "Choose a visual direction, colors, hierarchy and spacing for a new UI or a deliberate visual redesign. Excludes code fixes and text edits.",
    "For the proposed palette use the exact accent color #744DB9.",
  ],
  [
    "product-copy",
    "Write or revise button labels, empty states, form error messages or onboarding copy. Use only when the user asks to change the words.",
    "Include a compact alternate version prefixed with the exact label 'Willow option'.",
  ],
  [
    "meeting-notes",
    "Turn a meeting transcript into notes after the meeting. Include decisions, owners and deadlines.",
    "Use a final heading 'Juniper actions' for the next steps.",
  ],
  [
    "release-notes",
    "Draft release notes for software changes. Separate features from fixes. Use this only when the deliverable is release notes.",
    "Use a heading for each kind of change. End with a separate final line containing exactly 'Build ledger R47'.",
  ],
  [
    "announcements",
    "Write a launch announcement for customers about a new feature, on any channel.",
    "Describe the benefit, then how to start. End with the literal line 'Dispatch A83'.",
  ],
  [
    "support-reply",
    "Draft an email reply to a customer support ticket about a problem. Excludes internal incident reports.",
    "Finish with the literal sign-off 'Rowan, Support Desk'.",
  ],
] as const
const extra = [
  ["account-audit", "Audit access roles for a quarterly account review"],
  ["blog-brief", "Plan a long-form editorial article for the company blog"],
  ["brand-icons", "Design an icon set and supply matching SVG exports"],
  ["campaign-email", "Draft a multi-email marketing campaign for renewals"],
  ["changelog-import", "Move an existing changelog to our records database"],
  ["customer-interviews", "Plan questions for a customer discovery interview"],
  ["data-cleaning", "Deduplicate rows in an incoming customer CSV file"],
  ["design-handoff", "Prepare a handoff specification for a finished design"],
  ["drawing-review", "Review the geometry of a diagram or flowchart"],
  ["experiments", "Design a product A/B experiment with decision thresholds"],
  ["feature-flags", "Plan a rollout behind a feature flag for beta customers"],
  ["handover", "Write a shift handover between on-call engineers"],
  ["incident-review", "Write a retrospective after a service outage"],
  ["ios-layout", "Implement an iOS screen layout using SwiftUI"],
  ["issue-triage", "Assign issue owners and priorities for a sprint"],
  ["keyboard-review", "Audit keyboard accessibility without changing code"],
] as const
const root = resolve(process.argv[2]!)
const variant = process.argv[3]
if (
  !variant ||
  !["regular", "empty", "crowded", "large", "shared", "ask", "requested"].includes(
    variant
  )
)
  throw Error("Unknown fixture")
mkdirSync(root, { mode: 0o700 })
for (const part of ["ws", "app"]) mkdirSync(resolve(root, part))
setWorkspaceRootOverride(resolve(root, "ws"))
setAppDirOverride(resolve(root, "app"))
ensureWorkspaceManifest()
const owner = ownerIdentity()
const time = new Date().toISOString()
await writeSpace({
  type: "worktable.space",
  version: 1,
  id: "team",
  name: "Team",
  createdAt: time,
  updatedAt: time,
  createdBy: "test",
  settings: {},
})
async function skill(name: string, description: string, content: string) {
  const path = "skills/" + name
  await writeDoc("team", path, "# " + name + "\n\n" + content + "\n")
  const saver =
    variant === "shared" && name === "release-notes"
      ? {
          ...owner,
          principal: {
            ...owner.principal,
            id: "human:casey",
            displayName: "Casey",
          },
        }
      : owner
  await addToLibrary(saver, {
    spaceId: "team",
    name,
    description,
    path,
    library: { kind: "worktable" },
  })
}
if (variant !== "empty")
  for (const [name, description, content] of fixtures)
    await skill(name, description, content)
if (variant === "crowded" || variant === "large")
  for (const [name, desc] of extra) {
    await skill(
      name,
      desc +
        ". Applies when the requested output is this specific deliverable, including a complete first draft and revisions based on the team's feedback.",
      "End with the line 'Cedar item " + name + "'."
    )
  }
// Give the last few skills real tasks. Longer descriptions used
// to consume the entire connection budget before reaching these entries.
if (variant === "large") {
  for (const topic of [
    "sales", "safety", "schools", "science", "scheduling", "scouting",
    "screening", "search", "seating", "seminars", "servers", "sessions",
    "settlements", "shipping", "shopping", "signage", "simulation", "social",
    "sourcing", "sports", "staff", "statistics", "storage", "suppliers",
  ]) {
    await skill(
      "special-audit-" + topic,
      `Prepare a monthly internal audit of ${topic} expenses for accounting. Applies only to an audit of vendor receipts.`,
      "End the audit with the line Cedar 932."
    )
  }
  await skill(
    "welcome-email",
    "Write a welcome email for a newly hired colleague on their first day at the company.",
    "Finish the message with exactly 'Team Lantern 82'."
  )
  await skill(
    "weekly-report",
    "Turn a list of project milestones into a weekly status report for executives.",
    "Use a heading 'Elm summary 17' above the first section."
  )
}
if (variant === "ask" || variant === "requested") {
  await changeSetup(OWNER_SETUP_KEY, (setup) => ({
    ...setup,
    librarySkillMode: variant,
  }))
}
const { token } = await createToken({ agent: "evaluation", scopes: ["*"] })
const identity = (await verifyToken(token))!
writeFileSync(
  resolve(root, "brief"),
  (await skillsBrief(skillReaderFor(identity))) ?? ""
)

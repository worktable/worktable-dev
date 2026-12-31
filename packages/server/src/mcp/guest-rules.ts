// ============================================================
// What a guest's agent may ask for
// ============================================================
//
// Someone a Space is shared with, and their agents, work in that Space only
// (space-share-store.ts). Policy refuses every other Space inside each read
// and write; this refuses, before anything runs, the operations that aren't
// about one Space or that belong to the person who shared it. Every operation
// is listed, so a new one has to be decided here before it compiles.

import { currentRequestIdentity, isSpaceGuest } from "../team-policy.ts"
import { OperationFailure } from "./operation-failure.ts"
import type { OperationId, ResolvedOperation } from "./operations.ts"

const OWNER = "Only the person who shared this Space can do that."
const NO_DELETING =
  "Guests of a shared Space can't delete for good. Archive it instead."
const ONE_SPACE = "You can work in the shared Space only."

/** `true` when a guest's agent may; otherwise why not. */
const GUEST_OPERATIONS: Record<OperationId, true | string> = {
  "workspace.state": true,
  "workspace.search": true,
  "workspace.space_index": true,
  "workspace.pending": true,
  "spaces.create": ONE_SPACE,
  // Its pins. Its name, icon and description take Manage, which no guest has.
  "spaces.update": true,
  "spaces.archive": OWNER,
  "spaces.restore": OWNER,
  "documents.list": true,
  "documents.render": true,
  "documents.read": true,
  "documents.read_source": true,
  "documents.versions": true,
  "documents.diff": true,
  "documents.create": true,
  "documents.upload": true,
  "documents.replace": true,
  "documents.checkpoint": true,
  "documents.restore_version": true,
  "documents.move": true,
  "documents.archive": true,
  "documents.restore": true,
  "documents.set_lifetime": true,
  "documents.set_folder_lifetime": true,
  "documents.delete": NO_DELETING,
  "documents.move_folder": true,
  "documents.archive_folder": true,
  "documents.restore_folder": true,
  "documents.delete_folder": NO_DELETING,
  "docs.list": true,
  "docs.read": true,
  "docs.grep": true,
  "docs.write": true,
  "docs.edit": true,
  "docs.rename": true,
  "docs.delete": NO_DELETING,
  "drawings.inspect": true,
  "drawings.query": true,
  "drawings.render": true,
  "drawings.changes": true,
  "drawings.create": true,
  "drawings.edit": true,
  "drawings.undo": true,
  "drawings.redo": true,
  "html.guide": true,
  "html.list": true,
  "html.render": true,
  "html.read": true,
  "html.create": true,
  "html.update": true,
  "html.rename": true,
  "html.move": true,
  "html.archive": true,
  "html.restore": true,
  "html.delete": NO_DELETING,
  "records.list_collections": true,
  "records.query": true,
  "records.read": true,
  "records.upsert_collection": true,
  "records.create": true,
  "records.update": true,
  "records.create_many": true,
  "records.import": true,
  "records.update_many": true,
  "records.delete": NO_DELETING,
  "annotations.list": true,
  "annotations.read": true,
  "annotations.context": true,
  "annotations.create": true,
  "annotations.reply": true,
  "annotations.update": true,
  "annotations.resolve": true,
  "annotations.react": true,
  "threads.participants": true,
  "threads.list": true,
  "threads.read": true,
  "threads.message": true,
  "threads.wait": true,
  "threads.attachment": true,
  "threads.upload": true,
  "threads.post": true,
  "threads.assign_response": true,
  "threads.rename": true,
  "threads.react": true,
  "threads.ask": true,
  "threads.withdraw": true,
  "thread_delivery.register_participant": true,
  "thread_delivery.claim": true,
  "thread_delivery.accept": true,
  "thread_delivery.progress": true,
  "thread_delivery.fail": true,
  "thread_delivery.reply": true,
  "guidance.format_spec": true,
  "guidance.drawings": true,
  "guidance.workflow": true,
  "mermaid.validate": true,
  "mermaid.preview": true,
  // The skills here are the owner's and their agents'.
  "skills.read": ONE_SPACE,
  "skills.propose": ONE_SPACE,
}

/** Refuses what a guest's agent may not ask for; says nothing to anyone else. */
export function assertGuestMay({ id, args }: ResolvedOperation): void {
  if (!isSpaceGuest(currentRequestIdentity())) return
  const allowed = Object.hasOwn(GUEST_OPERATIONS, id)
    ? GUEST_OPERATIONS[id]
    : ONE_SPACE
  if (allowed !== true) throw new OperationFailure("permission", allowed)
  // A Space's content never leaves it by a guest's hand.
  if (args["toSpaceId"] !== undefined && args["toSpaceId"] !== args["spaceId"])
    throw new OperationFailure("permission", ONE_SPACE)
}

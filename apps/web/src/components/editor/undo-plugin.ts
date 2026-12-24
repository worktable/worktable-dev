import {
  NodeSelection,
  Plugin,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state"
import {
  redoCommand,
  relativePositionToAbsolutePosition,
  undoCommand,
  ySyncPluginKey,
  yUndoPluginKey,
} from "y-prosemirror"

/** What is needed of a view, whichever copy of ProseMirror types it. */
interface View {
  isDestroyed: boolean
  state: EditorState
  dispatch: (transaction: Transaction) => void
}

/** Where the cursor was before an edit, as y-prosemirror keeps it. */
type Position = Parameters<typeof relativePositionToAbsolutePosition>[2] | null
interface Cursor {
  type: string
  anchor: Position
  head: Position
}

/**
 * Keeps undo working in a live Doc.
 *
 * Adding a plugin to an editor on screen, as the title's does, ends every
 * plugin's view and starts it again. y-prosemirror's undo stops recording for
 * good when its view ends, so this one starts it again along with the views.
 */
export function undoPlugin(): Plugin {
  return new Plugin({
    view(view) {
      const manager = yUndoPluginKey.getState(view.state)?.undoManager
      if (manager) {
        manager.trackedOrigins.add(manager)
        manager.doc.on("afterTransaction", manager.afterTransactionHandler)
        // Both wait for y-prosemirror's own handler to run.
        manager.on("stack-item-added", ({ stackItem, origin }) => {
          if (origin !== manager) return
          // It saves an older cursor for a change undo or redo makes.
          const binding = ySyncPluginKey.getState(view.state)?.binding
          const cursor = binding?.beforeTransactionSelection
          if (cursor) {
            queueMicrotask(() => stackItem.meta.set(binding, cursor))
          }
        })
        manager.on("stack-item-popped", ({ stackItem }) =>
          queueMicrotask(() => returnCursor(view, stackItem.meta))
        )
      }
      return {}
    },
    props: {
      handleDOMEvents: {
        // Undo from a menu or a gesture, which presses no key.
        beforeinput(view, event) {
          const command =
            event.inputType === "historyUndo"
              ? undoCommand
              : event.inputType === "historyRedo"
                ? redoCommand
                : null
          if (!command || !yUndoPluginKey.getState(view.state)) return false
          event.preventDefault()
          return command(view.state, view.dispatch)
        },
      },
    },
  })
}

/**
 * Put the cursor back where it was. y-prosemirror hands it to the next change
 * instead, which may be someone else's.
 */
function returnCursor(view: View, meta: Map<unknown, unknown>): void {
  if (view.isDestroyed) return
  const binding = ySyncPluginKey.getState(view.state)?.binding
  if (!binding) return
  binding.beforeTransactionSelection = null
  const cursor = meta.get(binding) as Cursor | null | undefined
  const position = (at: Position | undefined) =>
    at
      ? relativePositionToAbsolutePosition(
          binding.doc,
          binding.type,
          at,
          binding.mapping
        )
      : null
  const anchor = position(cursor?.anchor)
  const head = position(cursor?.head)
  if (anchor === null || head === null) return
  const { doc, tr } = view.state
  const start = doc.resolve(anchor)
  // A picture that was selected, rather than a place in the text.
  const selected = cursor?.type === "node" && start.nodeAfter
  view.dispatch(
    tr
      .setSelection(
        selected && NodeSelection.isSelectable(selected)
          ? new NodeSelection(start)
          : TextSelection.between(start, doc.resolve(head))
      )
      .scrollIntoView()
  )
}

import {
  BlockNoteEditor,
  BlockNoteSchema,
  createExtension,
} from "@blocknote/core"
import { withCollaboration, yXmlFragmentToBlocks } from "@blocknote/core/yjs"
import {
  useCreateBlockNote,
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
  FormattingToolbarController,
  FormattingToolbar,
  LinkToolbarController,
  LinkToolbar,
  EditLinkButton,
  OpenLinkButton,
  DeleteLinkButton,
  getFormattingToolbarItems,
  SideMenuController,
  SideMenu,
  AddBlockButton,
  DragHandleButton,
  DragHandleMenu,
  RemoveBlockItem,
  BlockColorsItem,
  useBlockNoteEditor,
  useComponentsContext,
  useExtension,
} from "@blocknote/react"
import type {
  DefaultReactSuggestionItem,
  FloatingUIOptions,
  LinkToolbarProps,
} from "@blocknote/react"
import {
  filterSuggestionItems,
  SideMenuExtension,
} from "@blocknote/core/extensions"
import { linkedDocument } from "@/lib/doc-links"
import { BlockNoteView } from "@blocknote/shadcn"
// Editor-only styles load with this chunk, not the app's root stylesheet.
import "@blocknote/shadcn/style.css"
import "@/styles/blocknote.css"
import "@/styles/document-controls.css"
import { syntaxHighlighter } from "@blocknote/code-block"
import type { Block } from "@blocknote/core"
import type * as Y from "yjs"
import { ySyncPluginKey } from "y-prosemirror"
import { TextSelection } from "@tiptap/pm/state"
import type { Awareness } from "y-protocols/awareness"
import type { Annotation } from "@worktable/types"
import { annotationTextRemoved, findPassageBlock } from "@worktable/types"
import { KeyboardOff, MessageSquarePlus } from "lucide-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react"
import { createPortal } from "react-dom"
import { useTheme } from "@/components/theme-provider"
import { useServerSettings } from "@/hooks/use-server-settings"
import {
  rangeForPassage,
  readPassageText,
  selectorForRange,
  setHighlight,
} from "@/components/annotations/passage-text"
import { annotationPassage } from "@/components/annotations/use-passage-comments"
import { initMermaidTouchHandler } from "./mermaid-touch-handler"
import { tapBeforeHover } from "./tap-before-hover"
import {
  afterTitleKey,
  afterTitlePlugin,
  type TitleOptions,
} from "./after-title-widget"
import {
  getBlockNoteCreationContent,
  normalizeEditorInitialContent,
} from "./initial-content"
import { MobileFormattingToolbar } from "./mobile-formatting-toolbar"
import { isEmbedded } from "@/lib/embedded"
import { useHeaderContextualAction } from "@/hooks/use-page-meta"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useIsMobile } from "@/hooks/use-mobile"
import { sideMenuFirstLine } from "./side-menu-position"
import { undoPlugin } from "./undo-plugin"
import { usePaneWidth } from "@/hooks/use-pane-width"
import { DataTooltips } from "@/components/document/data-tooltip"
import { MediaResolver, WorktableAudioBlock, WorktableVideoBlock } from "./rich-media-blocks"
import { createRichCodeBlockSpec } from "./rich-code-block"
import {
  placedFor,
  removePlaced,
  type PlacedBlockEditor,
} from "./placed-upload"
import { TableExpandControl } from "./table-expand"
import { ImageViewControl } from "@/components/viewer/image-view-control"
import { PdfViewControl } from "@/components/viewer/pdf-view-control"

import {
  WorktableMermaidBlock,
  insertWorktableMermaid,
} from "./worktable-mermaid-block"

const sideMenuFloatingOptions: Partial<FloatingUIOptions> = {
  useFloatingOptions: { middleware: [sideMenuFirstLine] },
}

const undoExtension = createExtension(() => ({
  key: "worktableUndo",
  prosemirrorPlugins: [undoPlugin()],
}))

// Upstream highlighting loads its parser on demand and supports both themes.
// Ordinary documents no longer start a highlighter during module evaluation.
let cachedSchema: ReturnType<typeof BlockNoteSchema.create> | null = null

function getSchema() {
  if (cachedSchema) return cachedSchema

  const blockSpecs: Record<string, unknown> = {
    ...BlockNoteSchema.create().blockSpecs,
    codeBlock: createRichCodeBlockSpec(),
    audio: WorktableAudioBlock(),
    video: WorktableVideoBlock(),
  }

  blockSpecs.mermaid = WorktableMermaidBlock()

  cachedSchema = BlockNoteSchema.create({
    blockSpecs,
  } as Parameters<typeof BlockNoteSchema.create>[0])

  return cachedSchema
}

export async function blocksFromCollaborationDoc(ydoc: Y.Doc) {
  const editor = BlockNoteEditor.create({ schema: getSchema() })
  return yXmlFragmentToBlocks(editor, ydoc.getXmlFragment("document-store"))
}

type EditorBlock = Block

// A doc-changing transaction is treated as a human edit only when a user
// gesture in the editor UI happened this recently. Long enough to cover a
// toolbar click or menu pick reaching ProseMirror; short enough that the
// editor's open-time normalization (no gesture at all in this tree — the
// navigation click lives outside it) can't be misattributed.
const GESTURE_INTENT_WINDOW_MS = 2000

interface PmTransactionLike {
  docChanged: boolean
  getMeta(key: unknown): unknown
}

interface TiptapLike {
  on(
    event: "transaction",
    handler: (props: { transaction: PmTransactionLike }) => void
  ): void
  off(
    event: "transaction",
    handler: (props: { transaction: PmTransactionLike }) => void
  ): void
}

interface CollaborationConfig {
  ydoc: Y.Doc
  provider: { awareness?: Awareness }
  fragmentName?: string
  /**
   * Called when the local user genuinely edits (typing, paste, drop, cut,
   * toolbar/menu actions, block drags) — never on the editor's automatic
   * normalization/initial-sync transactions. Lets the server attribute the
   * resulting persist to a human rather than treating it as machine drift.
   */
  onLocalEdit?: () => void
}

interface AnnotationCreateRequest {
  blockId: string
  blockType?: string
  quote?: string
  /** The text either side of the selected words, to find them again. */
  prefix?: string
  suffix?: string
  /** What the comment box opens next to: the selection, or the block. */
  anchor?: Range | Element
}

interface AnnotationBlock {
  id: string
  type?: string
}

interface AnnotationCapableEditor {
  isEditable: boolean
  domElement?: HTMLElement
  getTextCursorPosition: () => { block: AnnotationBlock }
  getSelectedText?: () => string
  getSelection?: () => { blocks: AnnotationBlock[] } | undefined
}

/** What a Doc's page can ask of its editor once the editor is shown. */
export interface EditorHandle {
  /** Put the caret at the start of what this element shows, without scrolling. */
  placeCaret(element: Element): void
}

interface EditorProps {
  onReady?: (handle: EditorHandle) => void
  initialContent?: EditorBlock[]
  onChange?: (blocks: EditorBlock[]) => void
  editable?: boolean
  collaboration?: CollaborationConfig
  annotations?: Annotation[]
  activeAnnotationId?: string | null
  onCreateAnnotation?: (request: AnnotationCreateRequest) => void
  onSelectAnnotation?: (annotation: Annotation) => void
  /** While the comment box is open (hides the contextual header Comment button). */
  commentingPaused?: boolean
  /**
   * Marks the text open comments are about, as a Markdown Doc does, and says
   * which comments' text is gone. Only for the editor on screen.
   */
  passages?: EditorPassages
  /** Shown under the title (the opening level-one heading), outside the content. */
  afterTitle?: ReactNode
  /** How the editor shows the Doc's name, its title. */
  title?: EditorTitle
  /**
   * The Doc's files: where an embed loads from, and, while editing, how a
   * pasted or dropped file is saved. Without it, media blocks take URLs only.
   */
  files?: EditorFiles
  /** Where the Doc's links go. Without it, each opens as it is written. */
  links?: EditorLinks
}

export interface EditorLinks {
  /** The address a link opens, from the one written in the Doc. */
  href: (written: string) => string
  /** Open a document in this tab. */
  open: (path: string) => void
}

const LINK = "a[data-inline-content-type='link']"

/**
 * Follow a link in the Doc: a document opens here, or in a new tab when asked,
 * and anything else in a new tab.
 */
function followLink(event: MouseEvent, links: EditorLinks | undefined): void {
  const written = (event.target as Element)
    .closest(LINK)
    ?.getAttribute("href")
  if (!written) return
  const href = links?.href(written) ?? written
  const linked = links ? linkedDocument(href) : null
  const newTab =
    event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1
  if (links && linked && !newTab) links.open(linked)
  else window.open(href, "_blank", "noopener,noreferrer")
}

export interface EditorPassages {
  /** Text a comment is about was pressed. */
  onClick: (annotation: Annotation) => void
  /** The open comments whose text is no longer in the Doc. */
  onDetached: (annotationIds: ReadonlySet<string>) => void
}

export interface EditorFiles {
  /** The URL an embed's stored path loads from. */
  resolve: (url: string) => string
  /** Save a file into the Doc's folder; returns the path to embed. */
  upload?: (file: File) => Promise<string>
}

/** The file handlers an editor made once reads, always the latest given. */
class LatestFiles {
  private files: EditorFiles | undefined
  private editor: PlacedBlockEditor | null = null
  constructor(files: EditorFiles | undefined) {
    this.files = files
  }
  set(files: EditorFiles | undefined): void {
    this.files = files
  }
  /** The editor, once it is made. */
  attach(editor: PlacedBlockEditor): void {
    this.editor = editor
  }
  /** Whether a paste or drop placed this block for the file. */
  placed(file: File, blockId: string | undefined): boolean {
    return placedFor(this.editor, file, blockId)
  }
  /** Take out a placed block whose upload failed. */
  removePlaced(file: File, blockId: string): void {
    removePlaced(this.editor, file, blockId)
  }
  resolve(url: string): string {
    return this.files ? this.files.resolve(url) : url
  }
  upload(file: File): Promise<string> {
    const upload = this.files?.upload
    if (!upload)
      return Promise.reject(new Error("Files can't be added to this Doc now"))
    return upload(file)
  }
}

export interface EditorTitle {
  /** Grey text for an empty title, and for a Doc that has none yet. */
  placeholder: string
  /** Start with the caret in the title, for a Doc just created. */
  focus?: boolean
}

export function Editor({
  onReady,
  initialContent,
  onChange,
  editable = true,
  collaboration,
  annotations = [],
  activeAnnotationId,
  onCreateAnnotation,
  onSelectAnnotation,
  commentingPaused = false,
  passages,
  afterTitle,
  title,
  files,
  links,
}: EditorProps) {
  const { theme } = useTheme()
  const isMobile = useIsMobile()
  // Server-backed editor preference; default false until the query resolves.
  // Applied to the live editor DOM (not baked at creation), so a flip never
  // recreates the editor. See EditorInner's spellcheck effect.
  const spellcheck = useServerSettings().data?.editor.spellcheck ?? false

  const resolvedTheme =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme

  return (
    <EditorInner
      onReady={onReady}
      initialContent={initialContent}
      onChange={onChange}
      editable={editable}
      collaboration={collaboration}
      annotations={annotations}
      activeAnnotationId={activeAnnotationId}
      onCreateAnnotation={onCreateAnnotation}
      onSelectAnnotation={onSelectAnnotation}
      commentingPaused={commentingPaused}
      passages={passages}
      afterTitle={afterTitle}
      title={title}
      files={files}
      links={links}
      resolvedTheme={resolvedTheme}
      isMobile={isMobile}
      spellcheck={spellcheck}
    />
  )
}

function EditorInner({
  onReady,
  initialContent,
  onChange,
  editable,
  collaboration,
  annotations = [],
  activeAnnotationId,
  onCreateAnnotation,
  onSelectAnnotation,
  commentingPaused = false,
  passages,
  afterTitle,
  title,
  files,
  links,
  resolvedTheme,
  isMobile,
  spellcheck,
}: EditorProps & {
  resolvedTheme: "light" | "dark"
  isMobile: boolean
  spellcheck: boolean
}) {
  const schema = useMemo(() => getSchema(), [])
  const normalizedInitialContent = useMemo(
    () =>
      normalizeEditorInitialContent(initialContent) as
        EditorBlock[] | undefined,
    [initialContent]
  )

  // The editor is made once; its file handlers read the latest ones, so
  // versions that arrive with the Doc's page still reach its images.
  const [currentFiles] = useState(() => new LatestFiles(files))
  useEffect(() => currentFiles.set(files), [currentFiles, files])
  const currentLinks = useRef(links)
  useEffect(() => {
    currentLinks.current = links
  }, [links])
  const baseOptions = {
    schema,
    extensions: [syntaxHighlighter, undoExtension()],
    links: {
      onClick: (event: MouseEvent) => followLink(event, currentLinks.current),
    },
    ...(files
      ? {
          resolveFileUrl: async (url: string) => currentFiles.resolve(url),
          ...(files.upload
            ? {
                uploadFile: async (file: File, blockId?: string) => {
                  const placed = currentFiles.placed(file, blockId)
                  try {
                    return await currentFiles.upload(file)
                  } catch (error) {
                    // The file panel shows its own failure.
                    if (!placed || !blockId) throw error
                    // BlockNote leaves a pasted or dropped file's block
                    // loading for good when its upload fails. Let its update
                    // pass with nothing to set, then take the block out.
                    setTimeout(() => currentFiles.removePlaced(file, blockId))
                    return {}
                  }
                },
              }
            : {}),
        }
      : {}),
    _tiptapOptions: {
      editorProps: {
        attributes: {
          // Seed with the current value; the effect below keeps it in sync when
          // the setting flips (without recreating the editor — no content loss).
          spellcheck: spellcheck ? "true" : "false",
        },
      },
    },
  }
  const editor = useCreateBlockNote(
    collaboration
      ? withCollaboration({
          ...baseOptions,
          collaboration: {
            provider: collaboration.provider,
            fragment: collaboration.ydoc.getXmlFragment(
              collaboration.fragmentName ?? "document-store"
            ),
            user: { name: "You", color: "#0d7377" },
          },
        })
      : {
          ...baseOptions,
          initialContent: getBlockNoteCreationContent(normalizedInitialContent),
        }
  )

  useEffect(() => currentFiles.attach(editor), [currentFiles, editor])

  // This editor is only rendered by client-side document routes. BlockNote
  // mounts its DOM in a ref callback, before this passive readiness effect;
  // a separate mount-state skeleton would add another unnecessary commit.
  useEffect(() => {
    onReady?.({
      placeCaret: (element) => {
        const view = editor.prosemirrorView
        if (!view || !editor.isEditable || !view.dom.contains(element)) return
        const pos = view.posAtDOM(element, 0)
        editor.transact((tr) =>
          tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
        )
        editor.focus()
      },
    })
  }, [editor, onReady])

  // Reactively apply the spellcheck preference to the live ProseMirror node
  // (`editor.domElement`, the same node editorProps.attributes seeds). Setting
  // the attribute in place never touches document content, so toggling the
  // preference — collab or non-collab — can't lose edits. The DOM ref is
  // attached before effects run.
  useEffect(() => {
    editor.domElement?.setAttribute("spellcheck", spellcheck ? "true" : "false")
  }, [editor, spellcheck])

  useEffect(() => {
    if (!onChange || collaboration) return

    const handleChange = () => {
      onChange(editor.document as unknown as Block[])
    }

    editor.onEditorContentChange(handleChange)
  }, [editor, onChange, collaboration])

  // Signal genuine human edits to the server. A human edit is a ProseMirror
  // transaction that (a) changes the doc, (b) is NOT an applied remote update
  // (those carry the y-prosemirror sync plugin meta), and (c) closely follows a
  // user gesture inside the editor UI. The gesture correlation is what excludes
  // the editor's own open-time normalization transactions — they change the doc
  // and are local, but no one touched the editor — while still counting toolbar
  // buttons, slash-menu picks, and block drags that never fire input events on
  // the contentEditable. Gestures are recorded via React capture handlers on the
  // editor wrapper (see EditorRoot), which see portaled UI (the mobile toolbar
  // renders into document.body but stays in this React tree).
  const onLocalEdit = collaboration?.onLocalEdit
  const lastGestureAtRef = useRef(0)
  useEffect(() => {
    if (!onLocalEdit) return
    const tiptap = (editor as unknown as { _tiptapEditor?: TiptapLike })
      ._tiptapEditor
    if (!tiptap) return

    const handler = ({ transaction }: { transaction: PmTransactionLike }) => {
      if (!transaction.docChanged) return
      // Undo arrives the way a remote update does, but is the person's own.
      const synced = transaction.getMeta(ySyncPluginKey) as
        { isUndoRedoOperation?: boolean } | undefined
      if (synced && !synced.isUndoRedoOperation) return
      // A menu's undo leaves no gesture here to go by.
      if (
        !synced &&
        Date.now() - lastGestureAtRef.current > GESTURE_INTENT_WINDOW_MS
      )
        return
      onLocalEdit()
    }
    tiptap.on("transaction", handler)
    return () => {
      tiptap.off("transaction", handler)
    }
  }, [editor, onLocalEdit])

  // What goes under the title lives in a widget ProseMirror places between
  // blocks; React renders into it through a portal.
  const [afterTitleHost] = useState(() => {
    const host = document.createElement("div")
    host.className = "worktable-after-title"
    host.contentEditable = "false"
    return host
  })
  const showsAfterTitle = afterTitle != null
  const showsTitle = title != null
  // The plugin reads the title options on each update, so new ones need no
  // new plugin, only a transaction to show them.
  const titleOptions = useRef<TitleOptions | null>(null)
  const titlePlaceholder = title?.placeholder
  useEffect(() => {
    titleOptions.current =
      titlePlaceholder === undefined
        ? null
        : {
            placeholder: titlePlaceholder,
            onCreate: editable
              ? () => {
                  const first = editor.document[0]
                  if (!first) return
                  const [added] = editor.insertBlocks(
                    [{ type: "heading", props: { level: 1 } }],
                    first,
                    "before"
                  )
                  if (added) editor.setTextCursorPosition(added, "start")
                  editor.focus()
                }
              : undefined,
          }
    const view = (
      editor as unknown as {
        _tiptapEditor?: {
          view?: { state: { tr: unknown }; dispatch(tr: unknown): void }
        }
      }
    )._tiptapEditor?.view
    view?.dispatch(view.state.tr)
  }, [editor, editable, titlePlaceholder])
  useEffect(() => {
    if (!showsAfterTitle && !showsTitle) return
    const tiptap = (
      editor as unknown as {
        _tiptapEditor?: {
          registerPlugin(plugin: ReturnType<typeof afterTitlePlugin>): void
          unregisterPlugin(key: typeof afterTitleKey): void
        }
      }
    )._tiptapEditor
    if (!tiptap) return
    tiptap.registerPlugin(
      afterTitlePlugin(showsAfterTitle ? afterTitleHost : null, titleOptions)
    )
    return () => tiptap.unregisterPlugin(afterTitleKey)
  }, [editor, showsAfterTitle, showsTitle, afterTitleHost])

  // A Doc just created starts with the caret in its empty title. Its content
  // arrives with the first sync, so look again as the editor changes, for a
  // moment only: a title that is still empty later is not for this.
  const focusTitle = editable && title?.focus === true
  useEffect(() => {
    if (!focusTitle) return
    const tiptap = (editor as unknown as { _tiptapEditor?: TiptapLike })
      ._tiptapEditor
    if (!tiptap) return
    const until = Date.now() + 5_000
    const tryFocus = () => {
      if (Date.now() > until) return stop()
      const first = editor.document[0] as
        | { type?: string; props?: { level?: number }; content?: unknown[] }
        | undefined
      if (
        first?.type !== "heading" ||
        (first.props?.level ?? 1) !== 1 ||
        (first.content?.length ?? 0) > 0
      ) {
        return
      }
      // Placing the caret is itself a transaction; stop listening first.
      stop()
      editor.setTextCursorPosition(editor.document[0]!, "start")
      editor.focus()
    }
    const stop = () => tiptap.off("transaction", tryFocus)
    tiptap.on("transaction", tryFocus)
    tryFocus()
    return stop
  }, [editor, focusTitle])

  useEffect(() => {
    if (collaboration) return
    if (normalizedInitialContent !== undefined) {
      editor.replaceBlocks(editor.document, normalizedInitialContent)
    }
  }, [normalizedInitialContent, editor, collaboration])

  const getSlashMenuItems = useMemo(
    () =>
      async (query: string): Promise<DefaultReactSuggestionItem[]> => {
        const annotationItems: DefaultReactSuggestionItem[] = onCreateAnnotation
          ? [
              {
                title: "Comment",
                group: "Collaboration",
                aliases: ["note", "annotation"],
                subtext: "Attach a comment to this block",
                icon: <MessageSquarePlus className="size-4.5" />,
                onItemClick: () => {
                  const block = editor.getTextCursorPosition().block
                  const selectedText = editor.getSelectedText?.() ?? undefined
                  onCreateAnnotation({
                    blockId: block.id,
                    blockType: block.type,
                    quote: selectedText,
                    anchor: annotationAnchor(editor, block.id, false),
                  })
                },
              },
            ]
          : []
        const items: DefaultReactSuggestionItem[] = [
          ...getDefaultReactSlashMenuItems(editor),
          ...annotationItems,
          insertWorktableMermaid() as DefaultReactSuggestionItem,
        ]
        return filterSuggestionItems(items, query)
      },
    [editor, onCreateAnnotation]
  )

  // The editor follows links only while it can be edited.
  const followReadOnlyLink = (event: ReactMouseEvent) => {
    if (editable || event.defaultPrevented || event.button > 1) return
    if (!(event.target as Element).closest(LINK)) return
    event.preventDefault()
    followLink(event.nativeEvent, links)
  }

  const linkToolbar = useCallback(
    (props: LinkToolbarProps) => (
      <LinkToolbar {...props}>
        <EditLinkButton {...props} />
        <OpenLinkButton url={links?.href(props.url) ?? props.url} />
        <DeleteLinkButton {...props} />
      </LinkToolbar>
    ),
    [links]
  )

  const scrollFadeRef = useScrollFade<HTMLDivElement>()
  const editorScrollRef = useRef<HTMLDivElement>(null)
  const editorContainerRef = useRef<HTMLDivElement>(null)
  const paneWidthRef = usePaneWidth<HTMLDivElement>()
  const setEditorScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      editorScrollRef.current = node
      scrollFadeRef(node)
      paneWidthRef(node)
    },
    [scrollFadeRef, paneWidthRef]
  )

  // Record user gestures for the human-edit transaction correlation above.
  // React capture handlers see events from everything in this React tree,
  // including portaled UI (the mobile toolbar portals to document.body) —
  // but NOT the app chrome outside the editor, which is what keeps a sidebar
  // navigation click from counting as an editor gesture. The diagram and image
  // viewers are portaled the same way but never edit, so their pans and zooms
  // don't count.
  const markGesture = useCallback((event: SyntheticEvent) => {
    if ((event.target as Element).closest?.("[data-viewer]")) return
    lastGestureAtRef.current = Date.now()
  }, [])

  useEffect(() => {
    if (!editorContainerRef.current) return
    return initMermaidTouchHandler(editorContainerRef.current)
  }, [])
  useEffect(() => {
    if (editable) return tapBeforeHover()
  }, [editable])

  // The empty page under the text is part of the page: writing starts there.
  const writeAtEnd = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    const text = editor.domElement
    if (
      !editable ||
      !text ||
      !target.matches(
        ".worktable-editor-scroll-root, .worktable-editor-content, .bn-container"
      ) ||
      event.clientY < text.getBoundingClientRect().bottom ||
      window.getSelection()?.type === "Range"
    )
      return
    // The editor's own last line, unless the text already ends in an empty one.
    const line = text.querySelector(
      ":scope > .bn-block-group > .bn-trailing-block"
    )
    const last = editor.document.at(-1)
    if (line)
      line.dispatchEvent(new MouseEvent("mousedown", { cancelable: true }))
    else if (last) {
      editor.setTextCursorPosition(last, "end")
      editor.focus()
    }
  }

  return (
    <div
      ref={setEditorScrollRef}
      className="scroll-fade-bottom worktable-reading-scroll worktable-editor-scroll-root h-full w-full overflow-auto"
      onPointerDownCapture={markGesture}
      onPointerUpCapture={markGesture}
      onKeyDownCapture={(event) => {
        markGesture(event)
        // Mod+Alt+M comments, as on a Markdown Doc.
        if (
          onCreateAnnotation &&
          editable &&
          (event.metaKey || event.ctrlKey) &&
          event.altKey &&
          event.code === "KeyM"
        ) {
          event.preventDefault()
          createAnnotationFromEditor(
            editor as unknown as AnnotationCapableEditor,
            onCreateAnnotation
          )
        }
      }}
      onBeforeInputCapture={markGesture}
      onPasteCapture={markGesture}
      onCutCapture={markGesture}
      onDropCapture={markGesture}
      onClick={(event) => {
        followReadOnlyLink(event)
        writeAtEnd(event)
      }}
      onAuxClick={followReadOnlyLink}
    >
      <div
        ref={editorContainerRef}
        className="worktable-editor-content worktable-document-content"
      >
        {!isMobile && <TableExpandControl frameRef={editorContainerRef} />}
        <ImageViewControl
          frameRef={editorContainerRef}
          openOnClick={!editable}
        />
        {files ? (
          <PdfViewControl
            frameRef={editorContainerRef}
            resolve={files.resolve}
          />
        ) : null}
        <DataTooltips rootRef={editorContainerRef} />
        <AnnotationBadges
          annotations={annotations}
          activeAnnotationId={activeAnnotationId}
          containerRef={editorContainerRef}
          editor={editor as unknown as { document: Block[] }}
          onSelectAnnotation={onSelectAnnotation}
          passages={passages}
        />
        {showsAfterTitle && createPortal(afterTitle, afterTitleHost)}
        <MediaResolver value={files?.resolve}>
        <BlockNoteView
          editor={editor}
          editable={editable}
          theme={resolvedTheme}
          slashMenu={false}
          formattingToolbar={false}
          linkToolbar={false}
          sideMenu={false}
        >
          <LinkToolbarController linkToolbar={linkToolbar} />
          {editable && onCreateAnnotation && (
            <EditorHeaderSelectionComment
              onAnnotate={onCreateAnnotation}
              paused={commentingPaused}
            />
          )}
          {isMobile ? (
            <MobileEditorToolbarController
              scrollRootRef={editorScrollRef}
              onAnnotate={onCreateAnnotation}
            />
          ) : (
            <FormattingToolbarController
              formattingToolbar={() => (
                <AnnotationFormattingToolbar onAnnotate={onCreateAnnotation} />
              )}
            />
          )}
          <SideMenuController
            sideMenu={() => (
              <AnnotationSideMenu onAnnotate={onCreateAnnotation} />
            )}
            floatingUIOptions={sideMenuFloatingOptions}
          />
          <SuggestionMenuController
            triggerCharacter="/"
            getItems={getSlashMenuItems}
          />
        </BlockNoteView>
        </MediaResolver>
      </div>
    </div>
  )
}

const coarsePointer = () => window.matchMedia("(pointer: coarse)").matches

/**
 * Publishes a contextual Comment action in the shared header while text is
 * highlighted in an editable rich Doc on a touch screen, alongside the
 * existing editor toolbar button.
 */
function EditorHeaderSelectionComment({
  onAnnotate,
  paused = false,
}: {
  onAnnotate: (request: AnnotationCreateRequest) => void
  paused?: boolean
}) {
  const editor = useBlockNoteEditor()
  const [shown, setShown] = useState(false)
  if (paused && shown) setShown(false)
  // Snapshot the selected block & quote: tapping a header button on mobile can
  // collapse the DOM selection before click fires.
  const selected = useRef<AnnotationCreateRequest | null>(null)

  const readSelection = useCallback((): AnnotationCreateRequest | null => {
    const capable = editor as unknown as AnnotationCapableEditor
    const root = capable.domElement
    const selection = window.getSelection()
    if (
      !capable.isEditable ||
      !root ||
      !selection ||
      selection.isCollapsed ||
      !selection.rangeCount
    ) {
      return null
    }
    const range = selection.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return null
    const commonElement =
      range.commonAncestorContainer instanceof Element
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement
    if (commonElement?.closest(".worktable-after-title")) return null
    const quote = capable.getSelectedText?.() || range.toString()
    if (!quote.trim()) return null

    let target: AnnotationBlock | undefined =
      capable.getSelection?.()?.blocks[0]
    if (!target) {
      const startElement =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement
      const blockEl = startElement?.closest<HTMLElement>("[data-id]")
      if (blockEl?.dataset.id) {
        target = {
          id: blockEl.dataset.id,
          type: blockEl.querySelector<HTMLElement>("[data-content-type]")
            ?.dataset.contentType,
        }
      }
    }
    if (!target) {
      try {
        target = capable.getTextCursorPosition().block
      } catch {
        return null
      }
    }
    return {
      blockId: target.id,
      blockType: target.type,
      quote,
      anchor: range.cloneRange(),
    }
  }, [editor])

  const comment = () => {
    const request = readSelection() ?? selected.current
    if (!request) return
    selected.current = null
    setShown(false)
    onAnnotate(request)
  }

  useHeaderContextualAction(
    !paused && shown
      ? {
          label: "Comment",
          icon: MessageSquarePlus,
          preserveSelection: true,
          onClick: comment,
        }
      : null
  )

  useEffect(() => {
    if (paused) {
      selected.current = null
      return
    }
    let timer = 0
    let releaseTimer = 0
    let activating = false

    const sync = () => {
      if (activating) return
      if (!coarsePointer()) {
        selected.current = null
        setShown(false)
        return
      }
      const next = readSelection()
      selected.current = next
      setShown(next !== null)
    }

    const later = () => {
      if (activating) return
      window.clearTimeout(timer)
      if (!coarsePointer() || !readSelection()) sync()
      else timer = window.setTimeout(sync, 300)
    }

    const down = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-preserve-selection='true']")
      ) {
        activating = true
        window.clearTimeout(releaseTimer)
      }
    }

    const up = () => {
      if (!activating) return
      window.clearTimeout(releaseTimer)
      releaseTimer = window.setTimeout(() => {
        activating = false
        sync()
      }, 150)
    }

    if (coarsePointer() && readSelection()) {
      timer = window.setTimeout(sync, 300)
    }

    const unsubscribe = editor.onSelectionChange(later)
    document.addEventListener("selectionchange", later)
    document.addEventListener("pointerdown", down, true)
    document.addEventListener("pointerup", up, true)
    document.addEventListener("pointercancel", up, true)
    window.addEventListener("resize", sync)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(releaseTimer)
      unsubscribe()
      document.removeEventListener("selectionchange", later)
      document.removeEventListener("pointerdown", down, true)
      document.removeEventListener("pointerup", up, true)
      document.removeEventListener("pointercancel", up, true)
      window.removeEventListener("resize", sync)
    }
  }, [editor, paused, readSelection])

  return null
}

function getSelectionRect() {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0).cloneRange()
  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 || rect.height > 0
  )
  return rects.at(-1) ?? range.getBoundingClientRect()
}

function MobileEditorToolbarController({
  scrollRootRef,
  onAnnotate,
}: {
  scrollRootRef: RefObject<HTMLDivElement | null>
  onAnnotate?: (request: AnnotationCreateRequest) => void
}) {
  const editor = useBlockNoteEditor()
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(false)
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null)

  const isEditorInteractionActive = useCallback(() => {
    const editorElement = editor.domElement
    const activeElement = document.activeElement
    const selection = window.getSelection()

    return Boolean(
      editorElement &&
      ((activeElement && editorElement.contains(activeElement)) ||
        (selection?.anchorNode && editorElement.contains(selection.anchorNode)))
    )
  }, [editor])

  const keepSelectionVisible = useCallback(() => {
    if (!isEditorInteractionActive()) return

    const scrollRoot = scrollRootRef.current
    const selectionRect = getSelectionRect()
    if (!scrollRoot || !selectionRect) return

    const visualViewport = window.visualViewport
    const visualTop = visualViewport?.offsetTop ?? 0
    const visualBottom =
      visualTop + (visualViewport?.height ?? window.innerHeight)
    const toolbarRect = toolbarRef.current?.getBoundingClientRect()
    const rootRect = scrollRoot.getBoundingClientRect()
    const topGuard = Math.max(rootRect.top, visualTop) + 16
    const obstructionTop = toolbarRect?.height ? toolbarRect.top : visualBottom
    const bottomGuard =
      Math.min(rootRect.bottom, visualBottom, obstructionTop) - 28

    if (selectionRect.bottom > bottomGuard) {
      scrollRoot.scrollBy({
        top: selectionRect.bottom - bottomGuard,
        behavior: "smooth",
      })
      return
    }

    if (selectionRect.top < topGuard) {
      scrollRoot.scrollBy({
        top: selectionRect.top - topGuard,
        behavior: "smooth",
      })
    }
  }, [isEditorInteractionActive, scrollRootRef])

  useEffect(() => {
    setPortalTarget(document.body)
  }, [])

  useEffect(() => {
    let frame = 0
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const schedule = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const nextActive = isEditorInteractionActive()
        setActive(nextActive)
        if (nextActive) keepSelectionVisible()
      })
    }

    const scheduleSettledChecks = () => {
      schedule()
      for (const delay of [120, 280, 520]) {
        const timer = setTimeout(schedule, delay)
        timers.add(timer)
      }
    }

    schedule()
    document.addEventListener("focusin", scheduleSettledChecks)
    document.addEventListener("focusout", scheduleSettledChecks)
    document.addEventListener("selectionchange", schedule)
    document.addEventListener("input", scheduleSettledChecks)
    window.visualViewport?.addEventListener("resize", scheduleSettledChecks, {
      passive: true,
    })
    window.visualViewport?.addEventListener("scroll", schedule, {
      passive: true,
    })
    window.visualViewport?.addEventListener(
      "scrollend",
      scheduleSettledChecks,
      { passive: true }
    )

    return () => {
      window.cancelAnimationFrame(frame)
      for (const timer of timers) clearTimeout(timer)
      document.removeEventListener("focusin", scheduleSettledChecks)
      document.removeEventListener("focusout", scheduleSettledChecks)
      document.removeEventListener("selectionchange", schedule)
      document.removeEventListener("input", scheduleSettledChecks)
      window.visualViewport?.removeEventListener(
        "resize",
        scheduleSettledChecks
      )
      window.visualViewport?.removeEventListener("scroll", schedule)
      window.visualViewport?.removeEventListener(
        "scrollend",
        scheduleSettledChecks
      )
    }
  }, [isEditorInteractionActive, keepSelectionVisible])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return

    const updateHeight = () => {
      document.documentElement.style.setProperty(
        "--app-mobile-toolbar-height",
        `${Math.ceil(toolbar.getBoundingClientRect().height || 56)}px`
      )
    }

    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [])

  const toolbar = (
    <div
      ref={toolbarRef}
      className="bn-mobile-formatting-toolbar worktable-mobile-formatting-toolbar-shell"
      data-active={active ? "true" : "false"}
      aria-hidden={!active}
    >
      <MobileFormattingToolbar>
        <HideKeyboardButton />
        <AnnotationToolbarButton onAnnotate={onAnnotate} />
      </MobileFormattingToolbar>
    </div>
  )

  return portalTarget ? createPortal(toolbar, portalTarget) : toolbar
}

// Mirror of the server's textFromInline in packages/server/src/annotation-store.ts:
// both find a comment's block from the same text, so badges and agent context agree.
function blockToPlainText(content: unknown): string {
  if (typeof content === "string") return content
  if (content && typeof content === "object" && !Array.isArray(content))
    return tableToPlainText(content)
  if (!Array.isArray(content)) return ""
  return content
    .map((item) => {
      if (!item || typeof item !== "object") return ""
      const record = item as Record<string, unknown>
      if (typeof record.text === "string") return record.text
      return blockToPlainText(record.content)
    })
    .join("")
}

// A table's cells with words, a line each, as the page reads them.
function tableToPlainText(content: object): string {
  const rows = (content as { rows?: unknown }).rows
  if (!Array.isArray(rows)) return ""
  return rows
    .flatMap((row) => {
      const cells = (row as { cells?: unknown } | null)?.cells
      return Array.isArray(cells) ? (cells as unknown[]) : []
    })
    .map((cell) =>
      blockToPlainText(
        Array.isArray(cell)
          ? cell
          : (cell as { content?: unknown } | null)?.content
      )
    )
    .filter(Boolean)
    .join("\n")
}

// Depth-first, in reading order, as the server flattens a Doc's blocks.
function flattenEditorBlocks(blocks: Block[], out: Block[] = []): Block[] {
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue
    out.push(block)
    const children = (block as { children?: unknown }).children
    if (Array.isArray(children)) flattenEditorBlocks(children as Block[], out)
  }
  return out
}

/** The reading text of the Doc on screen, and where each text node is in it. */
function readEditorText(root: Element) {
  const model = readPassageText(root)
  return { ...model, index: new Map(model.nodes.map((node, at) => [node, at])) }
}

/** Where an element's text is in the reading text, when it has any. */
function textWithin(
  model: ReturnType<typeof readEditorText>,
  element: Element
): { start: number; end: number } | undefined {
  let first: number | undefined
  let last: number | undefined
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = model.index.get(node as Text)
    if (at === undefined) continue
    first ??= at
    last = at
  }
  if (first === undefined || last === undefined) return undefined
  return {
    start: model.starts[first]!,
    end: model.starts[last]! + model.nodes[last]!.data.length,
  }
}

function AnnotationBadges({
  annotations,
  activeAnnotationId,
  containerRef,
  editor,
  onSelectAnnotation,
  passages,
}: {
  annotations: Annotation[]
  activeAnnotationId?: string | null
  containerRef: RefObject<HTMLDivElement | null>
  editor: { document: Block[] }
  onSelectAnnotation?: (annotation: Annotation) => void
  passages?: EditorPassages
}) {
  const [positions, setPositions] = useState<
    Array<{ blockId: string; top: number; annotations: Annotation[] }>
  >([])
  // The text each open comment is about, where it is now.
  const marked = useRef(new Map<string, Range>())
  const latestPassages = useRef(passages)
  useEffect(() => {
    latestPassages.current = passages
  }, [passages])
  const markPassages = Boolean(passages)
  const reportedDetached = useRef<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const report = (ids: Set<string>) => {
      const previous = reportedDetached.current
      if (
        previous.size === ids.size &&
        [...ids].every((id) => previous.has(id))
      )
        return
      reportedDetached.current = ids
      latestPassages.current?.onDetached(ids)
    }
    const clearMarks = () => {
      marked.current = new Map()
      if (!markPassages) return
      setHighlight(PASSAGE_HIGHLIGHT, [])
      setHighlight(ACTIVE_PASSAGE_HIGHLIGHT, [])
    }
    // No badges means no model traversal, forced layout, timer, or resize work.
    // A comment sits on its block. A passage comment without one (as made on
    // Markdown), or whose block is gone (as when the Doc was rewritten as
    // Markdown and its blocks got new ids), sits on the block that holds its
    // passage, found as the server finds it.
    const blockIdOf = (
      annotation: Annotation,
      blocks: Block[],
      liveBlockIds: ReadonlySet<string>
    ) => {
      const target = annotation.target
      // An edit removed its words: it is about no text now.
      if (annotationTextRemoved(target)) return undefined
      if (
        "blockId" in target &&
        target.blockId &&
        liveBlockIds.has(target.blockId)
      )
        return target.blockId
      const passage = annotationPassage(annotation)
      if (!passage) return undefined
      const found = findPassageBlock(
        blocks.map((block) =>
          blockToPlainText((block as { content?: unknown }).content)
        ),
        passage
      )
      return found ? blocks[found.index]!.id : undefined
    }
    const anchored = (annotation: Annotation) =>
      annotation.status !== "resolved" &&
      ("blockId" in annotation.target
        ? Boolean(annotation.target.blockId)
        : annotation.target.type === "doc" && Boolean(annotation.target.quote))
    if (!annotations.some(anchored)) {
      setPositions((previous) => (previous.length ? [] : previous))
      clearMarks()
      if (markPassages) report(new Set())
      return
    }
    // The Doc's reading text, kept until the text on the page changes.
    let reading: ReturnType<typeof readEditorText> | undefined
    const update = () => {
      const container = containerRef.current
      if (!container) return
      const containerRect = container.getBoundingClientRect()
      const grouped = new Map<string, Annotation[]>()
      const blocks = flattenEditorBlocks(editor.document)
      const gone = new Set<string>()
      // Block IDs actually present in the document. A block whose node is
      // only missing from the page this tick keeps its comments.
      const liveBlockIds = new Set(blocks.map((block) => block.id))
      for (const annotation of annotations) {
        if (!anchored(annotation)) continue
        const blockId = blockIdOf(annotation, blocks, liveBlockIds)
        if (!blockId) {
          gone.add(annotation.id)
          continue
        }
        const list = grouped.get(blockId) ?? []
        list.push(annotation)
        grouped.set(blockId, list)
      }
      const next: Array<{
        blockId: string
        top: number
        annotations: Annotation[]
      }> = []
      const ranges = new Map<string, Range>()
      for (const [blockId, blockAnnotations] of grouped) {
        const node = container.querySelector(
          `[data-id="${CSS.escape(blockId)}"]`
        ) as HTMLElement | null
        if (!node) continue
        const rect = node.getBoundingClientRect()
        next.push({
          blockId,
          top: rect.top - containerRect.top + container.scrollTop + 2,
          annotations: blockAnnotations,
        })
        if (!markPassages) continue
        const wholeDoc = (reading ??= readEditorText(
          container.querySelector(".bn-editor") ?? container
        ))
        const content = node.querySelector(".bn-block-content") ?? node
        const block = textWithin(wholeDoc, content)
        for (const annotation of blockAnnotations) {
          const passage = annotationPassage(annotation)
          if (!passage) continue
          // In its block, by its words and what surrounds them. A passage
          // that runs on into the next blocks is found in the whole Doc by
          // its surroundings; one kept without them (as older comments
          // were) only where it starts in its block, since the same words
          // alone could be anywhere.
          const acrossBlocks = () => {
            if (passage.prefix || passage.suffix)
              return rangeForPassage(wholeDoc, passage)
            if (!block) return null
            const found = rangeForPassage(wholeDoc, passage, {
              start: block.start,
              end: wholeDoc.text.length,
            })
            return found && content.contains(found.startContainer)
              ? found
              : null
          }
          const range =
            (block && rangeForPassage(wholeDoc, passage, block)) ||
            acrossBlocks()
          if (range) ranges.set(annotation.id, range)
          else gone.add(annotation.id)
        }
      }
      setPositions(next)
      if (!markPassages) return
      marked.current = ranges
      setHighlight(
        PASSAGE_HIGHLIGHT,
        [...ranges].flatMap(([id, range]) =>
          id === activeAnnotationId ? [] : [range]
        )
      )
      const active = activeAnnotationId && ranges.get(activeAnnotationId)
      setHighlight(ACTIVE_PASSAGE_HIGHLIGHT, active ? [active] : [])
      report(gone)
    }
    const changes = new MutationObserver(() => {
      reading = undefined
    })
    if (containerRef.current)
      changes.observe(containerRef.current, {
        childList: true,
        subtree: true,
        characterData: true,
      })
    update()
    window.addEventListener("resize", update)
    const timer = window.setInterval(update, 1000)
    return () => {
      changes.disconnect()
      window.removeEventListener("resize", update)
      window.clearInterval(timer)
    }
  }, [annotations, activeAnnotationId, containerRef, editor, markPassages])

  useEffect(
    () => () => {
      if (!markPassages) return
      setHighlight(PASSAGE_HIGHLIGHT, [])
      setHighlight(ACTIVE_PASSAGE_HIGHLIGHT, [])
    },
    [markPassages]
  )

  // Pressing marked text, without selecting any, shows its comment.
  useEffect(() => {
    const container = containerRef.current
    if (!container || !markPassages) return
    const click = (event: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return
      const caret = caretPointAt(event.clientX, event.clientY)
      if (!caret) return
      let hit: [string, Range] | null = null
      for (const entry of marked.current) {
        if (!entry[1].isPointInRange(caret.node, caret.offset)) continue
        // The innermost passage wins where comments overlap.
        if (!hit || entry[1].toString().length < hit[1].toString().length)
          hit = entry
      }
      const annotation =
        hit && annotations.find((candidate) => candidate.id === hit[0])
      if (annotation) latestPassages.current?.onClick(annotation)
    }
    container.addEventListener("click", click)
    return () => container.removeEventListener("click", click)
  }, [annotations, containerRef, markPassages])

  if (!positions.length) return null

  return (
    <div className="pointer-events-none absolute inset-y-0 right-1 z-20 sm:right-3 print:hidden">
      {positions.map(({ blockId, top, annotations: blockAnnotations }) => {
        const active = blockAnnotations.some(
          (annotation) => annotation.id === activeAnnotationId
        )
        const primary = blockAnnotations[0]!
        return (
          <button
            key={blockId}
            type="button"
            aria-label={`${blockAnnotations.length} comments on this block`}
            onClick={() => onSelectAnnotation?.(primary)}
            className={`pointer-events-auto absolute right-0 flex h-7 min-w-7 items-center justify-center rounded-full border px-2 text-xs font-medium transition-colors ${
              active
                ? "border-primary-text/50 bg-surface-selected text-primary-text"
                : "border-border bg-popover text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            style={{ top }}
          >
            <MessageSquarePlus className="mr-1 h-3 w-3" />
            {blockAnnotations.length}
          </button>
        )
      })}
    </div>
  )
}

const PASSAGE_HIGHLIGHT = "worktable-comment"
const ACTIVE_PASSAGE_HIGHLIGHT = "worktable-comment-active"

function caretPointAt(
  x: number,
  y: number
): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y)
    return position
      ? { node: position.offsetNode, offset: position.offset }
      : null
  }
  const range = document.caretRangeFromPoint?.(x, y)
  return range
    ? { node: range.startContainer, offset: range.startOffset }
    : null
}

function createAnnotationFromEditor(
  editor: AnnotationCapableEditor,
  onAnnotate: ((request: AnnotationCreateRequest) => void) | undefined,
  block?: AnnotationBlock
) {
  if (!onAnnotate) return
  // Each trigger anchors to the block it's actually about:
  // - drag handle passes the hovered block explicitly,
  // - the formatting toolbar (text selected) anchors to the selection's start block,
  // - everything else falls back to the caret's block.
  const target =
    block ??
    editor.getSelection?.()?.blocks[0] ??
    editor.getTextCursorPosition().block
  const quote = editor.getSelectedText?.() || undefined
  const anchor = annotationAnchor(editor, target.id, Boolean(quote && !block))
  // Selected words keep the text around them, as on a Markdown Doc, so a
  // copy of the same words elsewhere is never taken for them.
  const selector =
    anchor instanceof Range && editor.domElement
      ? selectorForRange(readPassageText(editor.domElement), anchor)
      : null
  onAnnotate({
    blockId: target.id,
    blockType: target.type,
    quote,
    ...(selector
      ? {
          quote: selector.quote,
          prefix: selector.prefix,
          suffix: selector.suffix,
        }
      : {}),
    anchor,
  })
}

/** The selection when the comment is about it, else the block's element. */
function annotationAnchor(
  editor: AnnotationCapableEditor,
  blockId: string,
  aboutSelection: boolean
): Range | Element | undefined {
  const selection = window.getSelection()
  if (aboutSelection && selection?.rangeCount && !selection.isCollapsed)
    return selection.getRangeAt(0).cloneRange()
  return (
    editor.domElement?.querySelector(`[data-id="${CSS.escape(blockId)}"]`) ??
    undefined
  )
}

/** An iPhone's keyboard has no key that puts it away, and the app hides the bar that did. */
function HideKeyboardButton() {
  const Components = useComponentsContext()!
  if (!isEmbedded || /Android/.test(navigator.userAgent)) return null
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      onClick={() => (document.activeElement as HTMLElement | null)?.blur()}
      label="Hide Keyboard"
      mainTooltip="Hide Keyboard"
      icon={<KeyboardOff className="size-3.5" />}
    />
  )
}

function AnnotationToolbarButton({
  onAnnotate,
}: {
  onAnnotate?: (request: AnnotationCreateRequest) => void
}) {
  const editor = useBlockNoteEditor() as AnnotationCapableEditor
  const Components = useComponentsContext()!

  if (!onAnnotate || !editor.isEditable) return null

  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      data-test="annotate"
      onClick={() => createAnnotationFromEditor(editor, onAnnotate)}
      label="Comment"
      mainTooltip="Comment"
      icon={<MessageSquarePlus className="size-3.5" />}
    />
  )
}

function AnnotationFormattingToolbar({
  onAnnotate,
}: {
  onAnnotate?: (request: AnnotationCreateRequest) => void
}) {
  const items = getFormattingToolbarItems()
  return (
    <FormattingToolbar>
      {items.flatMap((item) => {
        if (
          item.key === "addCommentButton" ||
          item.key === "addTiptapCommentButton"
        ) {
          return []
        }
        if (item.key === "blockTypeSelect") {
          return [
            item,
            <AnnotationToolbarButton
              key="annotateButton"
              onAnnotate={onAnnotate}
            />,
          ]
        }
        return [item]
      })}
    </FormattingToolbar>
  )
}

function AnnotationDragHandleMenu({
  onAnnotate,
}: {
  onAnnotate?: (request: AnnotationCreateRequest) => void
}) {
  const editor = useBlockNoteEditor() as AnnotationCapableEditor
  const sideMenu = useExtension(SideMenuExtension)
  const Components = useComponentsContext()!

  return (
    <DragHandleMenu>
      {onAnnotate && (
        <Components.Generic.Menu.Item
          className="bn-menu-item"
          onClick={() => {
            const block = sideMenu.store?.state?.block
            sideMenu.unfreezeMenu()
            createAnnotationFromEditor(editor, onAnnotate, block)
          }}
        >
          Comment
        </Components.Generic.Menu.Item>
      )}
      <RemoveBlockItem>Delete</RemoveBlockItem>
      <BlockColorsItem>Colors</BlockColorsItem>
    </DragHandleMenu>
  )
}

function AnnotationSideMenu({
  onAnnotate,
}: {
  onAnnotate?: (request: AnnotationCreateRequest) => void
}) {
  return (
    <SideMenu>
      <AddBlockButton />
      <DragHandleButton
        dragHandleMenu={() => (
          <AnnotationDragHandleMenu onAnnotate={onAnnotate} />
        )}
      />
    </SideMenu>
  )
}

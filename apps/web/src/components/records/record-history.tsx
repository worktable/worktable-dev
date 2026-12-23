import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import type {
  DocumentListItem,
  RecordChange,
  RecordCollectionSchema,
  RecordFile,
  RecordValueChange,
} from "@worktable/types"
import { normalizeRecordFieldType } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { cn } from "@worktable/ui/lib/utils"
import { ArrowRight, RotateCcw } from "lucide-react"
import { canEditRecords } from "@/lib/api"
import { queryKeys, useActorName, useSpace } from "@/lib/queries"
import {
  columnLabel,
  formatRecordDate,
  formatRecordNumber,
  type RecordFieldColumn,
} from "@/lib/records"
import { readRecordHistory } from "@/lib/records-api"
import { useRecordMutations } from "@/lib/records-queries"
import { humanizeSegment } from "@/lib/tree"
import { groupByDay } from "@/lib/activity-format"
import {
  ActivityList,
  ActivityTimelineEntry,
} from "@/components/home/activity-feed"
import { aroundChanges, diffWords, type WordPart } from "@/lib/word-diff"
import {
  DocumentReferenceScope,
  FieldValue,
  type ExpandedRecords,
} from "./field-value"

const KIND_WORDS: Record<Exclude<RecordChange["kind"], "changed">, string> = {
  added: "Added",
  archived: "Archived",
  restored: "Restored",
}

function columnFor(
  key: string,
  schema: RecordCollectionSchema | undefined
): RecordFieldColumn {
  const field = schema?.fields[key] ?? null
  return {
    key,
    field,
    type: field ? normalizeRecordFieldType(field.type) : "unknown",
  }
}

/** Values that are a list: a change to one shows only with every entry. */
const LIST_TYPES = new Set(["multi_select", "relation", "document", "file"])

/** Every document a kept value names, to look them all up in one request. */
function documentPaths(
  changes: readonly RecordChange[],
  schema: RecordCollectionSchema | undefined
): string[] {
  const paths = new Set<string>()
  for (const change of changes) {
    for (const [key, value] of Object.entries(change.fields ?? {})) {
      if (columnFor(key, schema).type !== "document") continue
      for (const side of [value.before, value.after]) {
        for (const entry of Array.isArray(side) ? side : [side]) {
          if (typeof entry === "string" && entry) paths.add(entry)
        }
      }
    }
  }
  return [...paths]
}

/** `children`, with every document the changes name looked up in one request. */
export function RecordChangesDocuments({
  spaceId,
  schema,
  changes,
  children,
}: {
  spaceId: string
  schema: RecordCollectionSchema | undefined
  changes: readonly RecordChange[]
  children: ReactNode
}) {
  const paths = useMemo(() => documentPaths(changes, schema), [changes, schema])
  return (
    <DocumentReferenceScope spaceId={spaceId} paths={paths}>
      {children}
    </DocumentReferenceScope>
  )
}

/**
 * Whether two values that differ read the same the way a cell shows them: a
 * number past its fourth decimal place, a time within the same minute.
 */
function readTheSame(type: string, before: unknown, after: unknown): boolean {
  if (type === "number") {
    return (
      typeof before === "number" &&
      typeof after === "number" &&
      formatRecordNumber(before) === formatRecordNumber(after)
    )
  }
  if (type === "date" || type === "datetime") {
    const withTime = type === "datetime"
    return (
      formatRecordDate(String(before), withTime) ===
      formatRecordDate(String(after), withTime)
    )
  }
  return false
}

const MARK: Record<WordPart["kind"], string> = {
  same: "",
  added: "rounded-sm bg-success/10 text-foreground",
  removed:
    "rounded-sm bg-destructive/10 text-foreground line-through decoration-destructive/40",
}

/**
 * A text's change shown as the change: the words removed and added, marked in
 * place with a few words around each, at most three lines until it is opened.
 * A text that was empty shows as itself, and one cleared shows struck.
 */
function TextChange({ before, after }: { before?: string; after?: string }) {
  const [open, setOpen] = useState(false)
  const parts = useMemo<WordPart[]>(
    () =>
      before === undefined
        ? [{ kind: "same", text: after ?? "" }]
        : after === undefined
          ? [{ kind: "removed", text: before }]
          : diffWords(before, after),
    [before, after]
  )
  const shown = open ? parts : aroundChanges(parts)
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className={cn(
        "block w-full min-w-0 cursor-pointer text-left break-words text-foreground/90 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        // Closed, line breaks fold into spaces so the three lines hold words.
        open ? "whitespace-pre-wrap" : "line-clamp-3"
      )}
    >
      {shown.map((part, index) =>
        part.kind === "same" ? (
          <span key={index}>{part.text}</span>
        ) : (
          <span key={index}>
            {/* Old and new words that replace each other stay apart. */}
            {part.kind === "added" && shown[index - 1]?.kind === "removed" && " "}
            <span className={MARK[part.kind]}>
              <span className="sr-only">{part.kind === "added" ? "Added: " : "Removed: "}</span>
              {part.text}
            </span>
          </span>
        )
      )}
    </button>
  )
}

/** One value as it was and as it became; a side with no value shows nothing. */
function ValueChange({
  label,
  column,
  change,
  spaceId,
  expanded,
  onPick,
}: {
  label: ReactNode
  column: RecordFieldColumn
  change: RecordValueChange
  spaceId: string
  expanded?: ExpandedRecords
  /** Shows only this field's changes. */
  onPick?: () => void
}) {
  // The field's name above its change, as the record's own fields read.
  const row = "grid min-w-0 gap-1"
  const filled = (side: unknown) => side !== undefined && side !== null && side !== ""
  const had = change.beforeTooLarge === true || filled(change.before)
  const has = change.afterTooLarge === true || filled(change.after)
  // A value too large to have been kept has nothing to show.
  const tooLarge = <span className="text-muted-foreground">Too large to show</span>
  // A kept change is two values that differ, so a row never shows them
  // reading the same: where a cell's short form would, each shows as written.
  const exact = had && has && readTheSame(column.type, change.before, change.after)
  const name = onPick ? (
    <button
      type="button"
      onClick={onPick}
      className="max-w-full truncate text-left rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {label}
    </button>
  ) : (
    label
  )
  // Text, kept whole on both sides it has, shows as its change.
  const text = (side: unknown) => side === undefined || side === null || side === "" || typeof side === "string"
  if (
    (column.type === "string" || column.type === "text") &&
    !change.beforeTooLarge &&
    !change.afterTooLarge &&
    text(change.before) &&
    text(change.after) &&
    (had || has)
  ) {
    return (
      <div className={row}>
        <dt className="truncate text-xs text-muted-foreground">{name}</dt>
        <dd className="min-w-0">
          <TextChange
            before={had ? (change.before as string) : undefined}
            after={has ? (change.after as string) : undefined}
          />
        </dd>
      </div>
    )
  }
  const [before, after] = [change.before, change.after]
  const value = (side: unknown) =>
    exact ? (
      <span className="font-mono text-[13px] tabular-nums">
        {String(side)}
        {column.field?.unit ? (
          <span className="ml-1 text-muted-foreground">{column.field.unit}</span>
        ) : null}
      </span>
    ) : (
      <FieldValue
        column={column}
        value={side}
        spaceId={spaceId}
        expanded={expanded}
        linksDisabled
        rowHeight={LIST_TYPES.has(column.type) ? "full" : undefined}
      />
    )
  return (
    <div className={row}>
      <dt className="truncate text-xs text-muted-foreground">{name}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground/90">
        {had && (
          <span className="min-w-0 text-muted-foreground line-through decoration-muted-foreground">
            {change.beforeTooLarge ? tooLarge : value(before)}
          </span>
        )}
        {has ? (
          // The arrow stays with the value it points at when the line breaks.
          <span className="flex min-w-0 items-center gap-1.5">
            {had && (
              <ArrowRight
                aria-label="changed to"
                className="size-3 shrink-0 text-muted-foreground"
              />
            )}
            <span className="min-w-0">
              {change.afterTooLarge ? tooLarge : value(after)}
            </span>
          </span>
        ) : (
          <span className="text-muted-foreground">Cleared</span>
        )}
      </dd>
    </div>
  )
}

/** A change's rows: each field it changed, then each other value it changed. */
function changeRows(change: RecordChange, schema: RecordCollectionSchema | undefined) {
  return [
    ...Object.entries(change.fields ?? {}).map(([key, value]) => {
      const column = columnFor(key, schema)
      return { id: `field:${key}`, label: columnLabel(column) as ReactNode, name: columnLabel(column), column, value }
    }),
    // A field and one of the record's other values can share a name, so each
    // keeps its own row: a field under its name, the other as written.
    ...Object.entries(change.metadata ?? {}).map(([key, value]) => ({
      id: `metadata:${key}`,
      label: <span className="font-mono">{key}</span> as ReactNode,
      name: key,
      column: { key, field: null, type: "unknown" } as RecordFieldColumn,
      value,
    })),
  ]
}

/** One change as History shows it: each value it changed, as the change. */
export function RecordChangeRows({
  change,
  schema,
  spaceId,
}: {
  change: RecordChange
  schema: RecordCollectionSchema | undefined
  spaceId: string
}) {
  const rows = changeRows(change, schema)
  return (
    <>
      {change.kind !== "changed" && (
        <p className="text-muted-foreground">{KIND_WORDS[change.kind]}</p>
      )}
      {change.reason && <p className="break-words text-foreground/90">{change.reason}</p>}
      {change.detailTooLarge && (
        <p className="text-muted-foreground">Too many fields changed to show</p>
      )}
      {rows.length > 0 && (
        <dl className="space-y-3">
          {rows.map((row) => (
            <ValueChange key={row.id} label={row.label} column={row.column} change={row.value} spaceId={spaceId} />
          ))}
        </dl>
      )}
    </>
  )
}

/** Whether any value of a change was too large to keep, so it can't go back. */
const keptWhole = (change: RecordChange) =>
  !change.detailTooLarge &&
  [...Object.values(change.fields ?? {}), ...Object.values(change.metadata ?? {})].every(
    (value) => !value.beforeTooLarge && !value.afterTooLarge
  )

/**
 * The changes that can be undone: those nothing newer has touched since. An
 * added record can't be undone yet. Changes outside Worktable are caught when
 * the undo is asked for.
 */
function undoableChanges(changes: readonly RecordChange[]): Set<string> {
  const undoable = new Set<string>()
  const fields = new Set<string>()
  const metadata = new Set<string>()
  let archive = false
  let everything = false
  // Newest first: what each change touched counts against the older ones.
  for (const change of changes) {
    const keys = (values: RecordChange["fields"]) => Object.keys(values ?? {})
    if (change.kind === "changed") {
      if (
        !everything &&
        keptWhole(change) &&
        !keys(change.fields).some((key) => fields.has(key)) &&
        !keys(change.metadata).some((key) => metadata.has(key))
      ) {
        undoable.add(change.id)
      }
      if (change.detailTooLarge) everything = true
      for (const key of keys(change.fields)) fields.add(key)
      for (const key of keys(change.metadata)) metadata.add(key)
    } else if (change.kind === "archived" || change.kind === "restored") {
      if (!archive) undoable.add(change.id)
      archive = true
    }
  }
  return undoable
}

/** A change turned around: what undoing it will set. */
function reversed(change: RecordChange): RecordChange {
  const flip = (values: RecordChange["fields"]) =>
    values &&
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        {
          ...(Object.hasOwn(value, "after") ? { before: value.after } : {}),
          ...(Object.hasOwn(value, "before") ? { after: value.before } : {}),
        },
      ])
    )
  return {
    ...change,
    // An archive's reason is not part of what goes back.
    reason: undefined,
    kind: change.kind === "archived" ? "restored" : change.kind === "restored" ? "archived" : change.kind,
    fields: flip(change.fields),
    metadata: flip(change.metadata),
  }
}

/** Changes shown at first, and how many more each Show Older adds. */
const SHOWN = 20

/**
 * A record's changes, newest first, the way Activity reads: by day, each with
 * its time, who made it on the line joining them, and the change itself. Read
 * when it first scrolls into view, and again only after the record changes.
 */
export function RecordHistory({
  spaceId,
  schema,
  record,
  expanded,
  documents,
  onSeen,
}: {
  spaceId: string
  schema: RecordCollectionSchema | undefined
  record: RecordFile
  expanded?: ExpandedRecords
  /** The Space's documents, to name a page a change was made through. */
  documents?: readonly DocumentListItem[]
  /** Called once, when History first comes into view. */
  onSeen?: () => void
}) {
  const nameOf = useActorName()
  const { data: space } = useSpace(spaceId)
  const editable = canEditRecords(space?.space)
  const { undo } = useRecordMutations(spaceId, record.collectionId)
  const [undoing, setUndoing] = useState<RecordChange | null>(null)
  // One field's changes only, picked from the menu or a field's name.
  const [only, setOnly] = useState<string | null>(null)
  const [limit, setLimit] = useState(SHOWN)
  const [seen, setSeen] = useState(false)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const element = section.current
    if (!element || seen) return
    const watch = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      watch.disconnect()
      setSeen(true)
      onSeen?.()
    })
    watch.observe(element)
    return () => watch.disconnect()
  }, [seen, onSeen])
  const { data, isPending, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: [
        ...queryKeys.records(spaceId, record.collectionId),
        "history",
        record.id,
        record.updatedAt,
      ],
      queryFn: ({ pageParam }) =>
        readRecordHistory(spaceId, record.collectionId, record.id, pageParam),
      initialPageParam: undefined as string | undefined,
      // Older changes are asked for from the last one shown, while any remain.
      getNextPageParam: (last, pages) =>
        pages.reduce((shown, page) => shown + page.changes.length, 0) < last.total
          ? last.changes.at(-1)?.id
          : undefined,
      // History for one state of the record never changes.
      staleTime: Number.POSITIVE_INFINITY,
      enabled: seen,
    })
  const changes = useMemo(
    () => data?.pages.flatMap((page) => page.changes) ?? [],
    [data]
  )
  const paths = useMemo(() => documentPaths(changes, schema), [changes, schema])
  const undoable = useMemo(() => undoableChanges(changes), [changes])
  const rowsOf = (change: RecordChange) => changeRows(change, schema)
  // The fields these changes touched, each with how many changed it.
  const touched = new Map<string, { name: string; count: number }>()
  for (const change of changes) {
    for (const row of rowsOf(change)) {
      const seenRow = touched.get(row.id)
      touched.set(row.id, { name: row.name, count: (seenRow?.count ?? 0) + 1 })
    }
  }
  const picking = touched.size > 1
  const field = only !== null && touched.has(only) ? only : null
  const pageTitle = (path: string) => {
    const page = documents?.find(
      (item) => item.kind === "document" && item.path === path
    )
    return page?.kind === "document"
      ? page.title
      : humanizeSegment(path.split("/").at(-1) ?? path)
  }
  // The changes shown: all of them, or those that touched the picked field.
  const matching = changes.flatMap((change) => {
    const all = rowsOf(change)
    const rows = field === null ? all : all.filter((row) => row.id === field)
    return field !== null && rows.length === 0 ? [] : [{ at: change.at, change, rows }]
  })
  const visible = matching.slice(0, limit)
  const more = matching.length > limit || hasNextPage
  const showOlder = () => {
    setLimit(limit + SHOWN)
    if (matching.length <= limit + SHOWN && hasNextPage) void fetchNextPage()
  }
  const picker = picking && (
    <Select
      value={field ?? "all"}
      onValueChange={(next) => setOnly(next === "all" || next === null ? null : String(next))}
    >
      <SelectTrigger
        aria-label="Field"
        className="h-7 w-auto gap-1 border-transparent bg-transparent px-2 text-xs text-muted-foreground shadow-none hover:text-foreground"
      >
        <SelectValue>{field === null ? "All Fields" : touched.get(field)?.name}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value="all">All Fields</SelectItem>
        {[...touched].map(([id, { name, count }]) => (
          <SelectItem key={id} value={id}>
            <span className="flex w-full items-baseline justify-between gap-4">
              <span className="truncate">{name}</span>
              <span className="text-muted-foreground tabular-nums">{count}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
  const body = isPending ? (
    <div aria-hidden className="space-y-4 pt-4">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex gap-3">
          <div className="h-3 w-15 shrink-0 animate-pulse rounded bg-muted" />
          <div className="size-6 shrink-0 animate-pulse rounded-full bg-muted" />
          <div className="h-9 flex-1 animate-pulse rounded-md bg-muted" />
        </div>
      ))}
    </div>
  ) : !data ? (
    // Changes already shown stay when older ones fail to load: Show Older
    // asks for them again.
    <p className="pt-3 text-sm text-muted-foreground">Couldn’t load the history.</p>
  ) : changes.length === 0 ? (
    <p className="pt-3 text-sm text-muted-foreground">No changes yet.</p>
  ) : (
    <>
      {groupByDay(visible).map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h3 className="mt-6 mb-1 flex items-center gap-3 text-xs font-semibold text-foreground after:h-px after:flex-1 after:bg-border">
            {group.label}
          </h3>
          <ActivityList>
            {group.items.map(({ change, rows }, index) => (
              <ActivityTimelineEntry
                key={change.id}
                at={change.at}
                actor={change.by}
                last={index === group.items.length - 1}
              >
                <div className="flex items-center justify-between gap-3">
                  <p className="min-w-0 break-words">
                    <span className="font-medium text-foreground">{nameOf(change.by)}</span>
                    {change.page && <> on {pageTitle(change.page)}</>}
                    {change.kind !== "changed" && field === null && (
                      <> · {KIND_WORDS[change.kind]}</>
                    )}
                    {change.undoes && change.kind === "changed" && <> · Reverted</>}
                  </p>
                  {editable && undoable.has(change.id) && (
                    <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setUndoing(change)}>
                      Undo
                    </Button>
                  )}
                </div>
                {change.reason && field === null && (
                  <p className="mt-1.5 break-words text-foreground/90">{change.reason}</p>
                )}
                {change.detailTooLarge && field === null && (
                  <p className="mt-1.5 text-muted-foreground">Too many fields changed to show</p>
                )}
                {rows.length > 0 && (
                  <dl className="mt-2 space-y-3">
                    {rows.map((row) => (
                      <ValueChange
                        key={row.id}
                        label={row.label}
                        column={row.column}
                        change={row.value}
                        spaceId={spaceId}
                        expanded={expanded}
                        onPick={picking && field === null ? () => setOnly(row.id) : undefined}
                      />
                    ))}
                  </dl>
                )}
              </ActivityTimelineEntry>
            ))}
          </ActivityList>
        </section>
      ))}
      {more && (
        <Button
          variant="ghost"
          size="xs"
          className="mt-4"
          disabled={isFetchingNextPage}
          onClick={showOlder}
        >
          Show Older
        </Button>
      )}
    </>
  )
  const content = (
    <section ref={section} aria-label="History">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.11em] text-muted-foreground">
          History
        </h2>
        {picker}
      </div>
      {body}
      <ConfirmDialog
        open={undoing !== null}
        onOpenChange={(open) => !open && setUndoing(null)}
        title="Undo change"
        icon={<RotateCcw className="size-5 text-primary" />}
        description="The record goes back to how it was before this change."
        confirmLabel="Undo"
        loading={undo.isPending}
        onConfirm={async () => {
          if (!undoing) return
          await undo.mutateAsync({ recordId: record.id, changeId: undoing.id }).catch(() => undefined)
          setUndoing(null)
        }}
      >
        {undoing && (
          <div className="space-y-3 text-sm">
            <RecordChangeRows change={reversed(undoing)} schema={schema} spaceId={spaceId} />
          </div>
        )}
      </ConfirmDialog>
    </section>
  )
  return paths.length > 0 ? (
    <DocumentReferenceScope spaceId={spaceId} paths={paths}>
      {content}
    </DocumentReferenceScope>
  ) : (
    content
  )
}

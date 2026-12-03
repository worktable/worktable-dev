import { useMemo, useState, type ReactNode } from "react"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { cn } from "@worktable/ui/lib/utils"
import { ArrowRight } from "lucide-react"
import { queryKeys, useActorName } from "@/lib/queries"
import {
  columnLabel,
  formatRecordDate,
  formatRecordNumber,
  type RecordFieldColumn,
} from "@/lib/records"
import { readRecordHistory } from "@/lib/records-api"
import { RelativeTime } from "@/lib/time"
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
  stack = false,
}: {
  label: ReactNode
  column: RecordFieldColumn
  change: RecordValueChange
  spaceId: string
  expanded?: ExpandedRecords
  /** Shows only this field's changes. */
  onPick?: () => void
  /** On a narrow screen, the field's name above its change. */
  stack?: boolean
}) {
  const row = stack
    ? "grid items-start gap-1 sm:grid-cols-[minmax(6.5rem,0.38fr)_minmax(0,1fr)] sm:gap-3"
    : "grid grid-cols-[minmax(6.5rem,0.38fr)_minmax(0,1fr)] items-start gap-3"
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
        <dt className="truncate text-muted-foreground">{name}</dt>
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
      <dt className="truncate text-muted-foreground">{name}</dt>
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

/**
 * A record's changes, newest first: who changed what, and what it replaced.
 * Read when it is shown, and again only after the record changes.
 */
export function RecordHistory({
  spaceId,
  schema,
  record,
  expanded,
  documents,
  layout = "panel",
}: {
  spaceId: string
  schema: RecordCollectionSchema | undefined
  record: RecordFile
  expanded?: ExpandedRecords
  /** The Space's documents, to name a page a change was made through. */
  documents?: readonly DocumentListItem[]
  /** On a full page the changes read as Activity does: by day, on a timeline. */
  layout?: "panel" | "page"
}) {
  const nameOf = useActorName()
  // One field's changes only, picked from the menu or a field's name.
  const [only, setOnly] = useState<string | null>(null)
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
    })
  const changes = useMemo(
    () => data?.pages.flatMap((page) => page.changes) ?? [],
    [data]
  )
  const paths = useMemo(() => documentPaths(changes, schema), [changes, schema])
  if (isPending) {
    return (
      <div aria-hidden className="space-y-2 pt-1">
        <div className="h-3 w-2/3 rounded bg-surface-inset" />
        <div className="h-3 w-1/2 rounded bg-surface-inset" />
      </div>
    )
  }
  // Changes already shown stay when older ones fail to load: Show Older
  // asks for them again.
  if (!data) return <p>Couldn’t load the history.</p>
  if (changes.length === 0) return <p>No changes kept yet.</p>
  const rowsOf = (change: RecordChange) => [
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
  // The fields these changes touched, each with how many changed it.
  const touched = new Map<string, { name: string; count: number }>()
  for (const change of changes) {
    for (const row of rowsOf(change)) {
      const seen = touched.get(row.id)
      touched.set(row.id, { name: row.name, count: (seen?.count ?? 0) + 1 })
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
  const visible = changes.flatMap((change) => {
    const all = rowsOf(change)
    const rows = field === null ? all : all.filter((row) => row.id === field)
    return field !== null && rows.length === 0 ? [] : [{ change, rows }]
  })
  const who = (change: RecordChange) => (
    <>
      <span className="font-medium text-foreground">{nameOf(change.by)}</span>
      {change.page && <> on {pageTitle(change.page)}</>}
      {change.kind !== "changed" && field === null && (
        <> · {KIND_WORDS[change.kind]}</>
      )}
    </>
  )
  const what = (change: RecordChange, rows: ReturnType<typeof rowsOf>) => (
    <>
      {change.reason && field === null && <p>{change.reason}</p>}
      {rows.length > 0 && (
        <dl className="space-y-1.5">
          {rows.map((row) => (
            <ValueChange
              key={row.id}
              label={row.label}
              column={row.column}
              change={row.value}
              spaceId={spaceId}
              expanded={expanded}
              onPick={picking && field === null ? () => setOnly(row.id) : undefined}
              stack={layout === "page"}
            />
          ))}
        </dl>
      )}
    </>
  )
  const older = hasNextPage && (
    <Button
      variant="ghost"
      size="xs"
      disabled={isFetchingNextPage}
      onClick={() => void fetchNextPage()}
    >
      Show Older
    </Button>
  )
  const list =
    layout === "page" ? (
      <div>
        {groupByDay(visible.map(({ change, rows }) => ({ at: change.at, change, rows }))).map((group) => (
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
                  <p className="break-words">{who(change)}</p>
                  <div className="mt-1.5 space-y-2">{what(change, rows)}</div>
                </ActivityTimelineEntry>
              ))}
            </ActivityList>
          </section>
        ))}
        {older && <div className="mt-6">{older}</div>}
      </div>
    ) : (
      <ol className="divide-y divide-border/60">
        {visible.map(({ change, rows }) => (
          <li key={change.id} className="space-y-2 py-3 first:pt-1 last:pb-0">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0">{who(change)}</span>
              <RelativeTime iso={change.at} />
            </div>
            {what(change, rows)}
          </li>
        ))}
        {older && <li className="pt-2">{older}</li>}
      </ol>
    )
  const shown = (
    <>
      {picking && (
        <Select
          value={field ?? "all"}
          onValueChange={(next) => setOnly(next === "all" || next === null ? null : String(next))}
        >
          <SelectTrigger aria-label="Field" className="mt-1 mb-1 h-7 w-auto max-w-full text-xs">
            <SelectValue>{field === null ? "All Fields" : touched.get(field)?.name}</SelectValue>
          </SelectTrigger>
          <SelectContent>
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
      )}
      {list}
    </>
  )
  return paths.length > 0 ? (
    <DocumentReferenceScope spaceId={spaceId} paths={paths}>
      {shown}
    </DocumentReferenceScope>
  ) : (
    shown
  )
}

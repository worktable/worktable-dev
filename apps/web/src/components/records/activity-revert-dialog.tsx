import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import { toast } from "@worktable/ui/components/sonner"
import { RotateCcw } from "lucide-react"
import { activityQueryKeys } from "@/lib/activity"
import { queryKeys, useRecordCollectionSchema } from "@/lib/queries"
import { recordTitle } from "@/lib/records"
import { revertRecords, type RecordRevert } from "@/lib/records-api"
import { RecordChangeRows, RecordChangesDocuments } from "./record-history"

/** The records picked in one collection, each with the calls whose changes go back. */
export interface RevertGroup {
  spaceId: string
  collectionId: string
  records: { id: string; calls: string[] }[]
}

const changes = (n: number) => (n === 1 ? "a change" : `${n} changes`)

/**
 * Undo what was picked in Activity: first what each record goes back to and
 * what is left as it is, asked of the server without writing; then the
 * records that can go back, as one change by the person for each collection.
 */
/** Most records one revert request takes; more go in further requests. */
const BATCH = 50

export default function ActivityRevertDialog({
  groups: picked,
  onOpenChange,
  onDone,
}: {
  groups: RevertGroup[]
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const groups = picked.flatMap((group) =>
    Array.from({ length: Math.ceil(group.records.length / BATCH) }, (_, index) => ({
      ...group,
      records: group.records.slice(index * BATCH, (index + 1) * BATCH),
    }))
  )
  const total = groups.reduce((n, group) => n + group.records.length, 0)
  const preview = useQuery({
    queryKey: ["activity-revert-preview", groups],
    queryFn: () =>
      Promise.all(
        groups.map((group) =>
          revertRecords(group.spaceId, group.collectionId, group.records, true)
        )
      ),
    // Asked again each time it opens: someone may have changed them since.
    gcTime: 0,
  })
  const goes = (results: RecordRevert[]) =>
    results.filter((item) => !item.left && item.changes.length > 0)
  const count = (preview.data ?? []).reduce((n, results) => n + goes(results).length, 0)
  const revert = useMutation({
    // Exactly the changes shown: one no longer kept leaves its record as it is.
    mutationFn: () =>
      Promise.allSettled(
        groups.map((group, index) => {
          const records = goes(preview.data?.[index] ?? []).map((item) => ({
            id: item.id,
            changes: item.undoes ?? [],
          }))
          return records.length > 0
            ? revertRecords(group.spaceId, group.collectionId, records, false)
            : Promise.resolve([])
        })
      ),
    onSuccess: (outcomes) => {
      for (const group of groups) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.records(group.spaceId, group.collectionId),
        })
      }
      void queryClient.invalidateQueries({ queryKey: activityQueryKeys.all })
      // Each collection's outcome stands on its own; anything changed between
      // asking and confirming is left, and says why.
      outcomes.forEach((outcome, index) => {
        if (outcome.status === "rejected") {
          const error = outcome.reason
          toast.error(error instanceof Error && error.message ? error.message : "Couldn't undo the changes")
          return
        }
        for (const item of outcome.value) {
          if (!item.left) continue
          const before = preview.data?.[index]?.find((shown) => shown.id === item.id)?.record
          toast.error(before ? `${recordTitle(before, undefined)}: ${item.left}` : item.left)
        }
      })
      onDone()
    },
  })
  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      title={`Undo ${changes(total)}`}
      icon={<RotateCcw className="size-5 text-primary" />}
      description="These go back to how they were before."
      confirmLabel={count > 0 ? `Undo ${count}` : "Undo"}
      confirmDisabled={preview.isPending || count === 0}
      loading={revert.isPending}
      onConfirm={() => revert.mutateAsync().then(() => undefined, () => undefined)}
    >
      {preview.isPending ? (
        <div aria-hidden className="space-y-2">
          <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
        </div>
      ) : preview.isError ? (
        <p className="text-sm text-muted-foreground">Couldn’t check what would go back.</p>
      ) : (
        <div className="max-h-[50vh] space-y-4 overflow-y-auto text-sm">
          {groups.map((group, index) => (
            <RevertPreview
              key={`${group.spaceId}/${group.collectionId}/${group.records[0]?.id}`}
              group={group}
              results={preview.data?.[index] ?? []}
            />
          ))}
        </div>
      )}
    </ConfirmDialog>
  )
}

function RevertPreview({ group, results }: { group: RevertGroup; results: RecordRevert[] }) {
  const schema = useRecordCollectionSchema(group.spaceId, group.collectionId)
  const going = results.filter((item) => !item.left && item.changes.length > 0)
  const left = results.filter((item) => item.left)
  const title = (item: RecordRevert) => (item.record ? recordTitle(item.record, schema) : item.id)
  return (
    <RecordChangesDocuments
      spaceId={group.spaceId}
      schema={schema}
      changes={going.flatMap((item) => item.changes)}
    >
      {going.map((item) => (
        <div key={item.id} className="space-y-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
          <p className="truncate font-medium text-foreground">{title(item)}</p>
          {item.changes.map((change) => (
            <RecordChangeRows key={change.id} change={change} schema={schema} spaceId={group.spaceId} />
          ))}
        </div>
      ))}
      {left.length > 0 && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">Left as is</p>
          {left.map((item) => (
            <div key={item.id}>
              <p className="truncate font-medium text-foreground">{title(item)}</p>
              <p className="text-muted-foreground">{item.left}</p>
            </div>
          ))}
        </div>
      )}
    </RecordChangesDocuments>
  )
}

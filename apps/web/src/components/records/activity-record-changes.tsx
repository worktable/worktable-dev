import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { clockTime } from "@/lib/activity-format"
import { useRecordCollectionSchema } from "@/lib/queries"
import { recordTitle } from "@/lib/records"
import { readActivityChanges } from "@/lib/records-api"
import { RecordChangeRows } from "./record-history"

/**
 * What one Activity line covers, read when it is opened: each record it
 * touched, linked, with the changes the line's calls made in it, shown as
 * History shows them. Loaded only when a line is opened.
 */
export default function ActivityRecordChanges({
  spaceId,
  collectionId,
  records,
  calls,
}: {
  spaceId: string
  collectionId: string
  records: readonly string[]
  calls: readonly string[]
}) {
  const schema = useRecordCollectionSchema(spaceId, collectionId)
  const { data, isPending } = useQuery({
    queryKey: ["activity-record-changes", spaceId, collectionId, [...calls].sort(), [...records].sort()],
    queryFn: () => readActivityChanges(spaceId, collectionId, records, calls),
    // What a set of calls changed never changes.
    staleTime: Number.POSITIVE_INFINITY,
  })
  if (isPending) {
    return (
      <div aria-hidden className="mt-2 space-y-2">
        <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
        <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
      </div>
    )
  }
  const shown = (data?.records ?? []).filter((entry) => entry.changes.length > 0)
  if (shown.length === 0) {
    return <p className="mt-2 text-muted-foreground">No changes kept.</p>
  }
  return (
    <ul className="mt-2 space-y-4">
      {shown.map(({ id, record, changes }) => (
        <li key={id} className="space-y-2">
          <Link
            to="/spaces/$spaceId/records/$collectionId/$recordId"
            params={{ spaceId, collectionId, recordId: id }}
            className="block truncate font-medium text-foreground hover:underline"
          >
            {recordTitle(record, schema)}
          </Link>
          {changes.map((change) => (
            <div key={change.id} className="space-y-2">
              {changes.length > 1 && (
                <p className="text-xs text-muted-foreground tabular-nums">{clockTime(change.at)}</p>
              )}
              <RecordChangeRows change={change} schema={schema} spaceId={spaceId} />
            </div>
          ))}
        </li>
      ))}
    </ul>
  )
}

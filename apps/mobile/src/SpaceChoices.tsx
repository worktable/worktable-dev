import { Fragment } from "react"
import Layers from "lucide-react-native/icons/layers"
import { useArrangement } from "./arrange"
import { arranged, type Row } from "./model"
import { useSpaces } from "./session"
import { Busy, Failure } from "./states"
import { Empty, Option, SectionTitle, SpaceIcon } from "./ui"

/** Every Space to choose from, grouped as the Spaces tab groups them. */
export function SpaceChoices({
  pick,
  chosen,
  editable = false,
}: {
  pick: (row: Row) => void
  chosen?: string
  /** Only the ones someone can add to. */
  editable?: boolean
}) {
  const q = useSpaces()
  const { arrangement } = useArrangement()
  if (!q.data)
    return q.isError ? <Failure retry={() => void q.refetch()} /> : <Busy />
  const rows = editable ? q.rows.filter((row) => !row.readOnly) : q.rows
  if (!rows.length) return <Empty title="No Spaces yet" icon={Layers} />
  return arranged(rows, arrangement).map(({ title, data }) => (
    <Fragment key={title}>
      {!!title && <SectionTitle title={title} />}
      {data.map((row) => (
        <Option
          key={row.path}
          leading={<SpaceIcon row={row} />}
          label={row.title}
          on={row.spaceId === chosen}
          onPress={() => pick(row)}
        />
      ))}
    </Fragment>
  ))
}

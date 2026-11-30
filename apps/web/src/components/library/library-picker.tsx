import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import {
  DEFAULT_LIBRARY_VALUE,
  type LibraryChoice,
} from "@/lib/library-choice"

/** The Library field both dialogs share. */
export function LibrarySelect({
  id,
  choice,
  onChange,
}: {
  id: string
  choice: LibraryChoice
  onChange?: () => void
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium">
        Library
      </label>
      <Select
        value={choice.value}
        onValueChange={(value) => {
          choice.setValue(String(value ?? DEFAULT_LIBRARY_VALUE))
          onChange?.()
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue>{(value: string) => choice.labelOf(value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choice.options.map((option) => (
            <SelectItem key={option} value={option}>
              {choice.labelOf(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {choice.outsideLine && (
        <p className="text-xs text-muted-foreground">{choice.outsideLine}</p>
      )}
    </div>
  )
}

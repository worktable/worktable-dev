import { useState } from "react"
import { setStringAsync } from "expo-clipboard"
import House from "lucide-react-native/icons/house"
import LinkIcon from "lucide-react-native/icons/link"
import PinOff from "lucide-react-native/icons/pin-off"
import { useHomePins } from "./arrange"
import type { Row } from "./model"
import { useSession } from "./session"
import { Choice, Sheet } from "./ui"

/** Long-press on a Doc anywhere it is listed. */
export function useDocMenu() {
  const [row, pick] = useState<Row>()
  const { origin } = useSession()
  const pins = useHomePins()
  const close = () => pick(undefined)
  const pinned = !!row && pins.pinned(row)
  return {
    menu: pick,
    sheet: row ? (
      <Sheet title={row.title} close={close}>
        {pins.available && (pinned || !pins.full) && (
          <Choice
            icon={pinned ? PinOff : House}
            label={pinned ? "Unpin From Home" : "Pin To Home"}
            onPress={() => {
              close()
              void pins.toggle(row)
            }}
          />
        )}
        <Choice
          icon={LinkIcon}
          label="Copy Link"
          onPress={() => {
            close()
            void setStringAsync(origin + row.path)
          }}
        />
      </Sheet>
    ) : null,
  }
}

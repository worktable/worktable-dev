import { useContext, useState, type ComponentProps } from "react"
import { viewableImage } from "@/lib/viewable-images"
import { InLink } from "./markdown-link-context"

/**
 * A Doc's image, which opens in the viewer. Once it has loaded as one the
 * viewer shows, it takes focus too, so the keyboard can open it.
 */
export function ViewableImage({ onLoad, ...props }: ComponentProps<"img">) {
  const inLink = useContext(InLink)
  const [openable, setOpenable] = useState(false)
  return (
    <img
      {...props}
      data-viewable=""
      tabIndex={openable && !inLink ? 0 : undefined}
      onLoad={(event) => {
        onLoad?.(event)
        setOpenable(viewableImage(event.currentTarget) !== null)
      }}
    />
  )
}

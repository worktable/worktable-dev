import type { ComponentProps } from "react"
import { ViewableImage } from "@/components/document/viewable-image"
import { useThreadBlocks } from "@/lib/thread-blocks"

/** An image in a thread, which brings in its Full screen control. */
export function ThreadImage(props: ComponentProps<"img">) {
  useThreadBlocks()
  return <ViewableImage {...props} />
}

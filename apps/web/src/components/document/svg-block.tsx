import { useMemo, useState } from "react"
import { svgPictureAlt } from "@worktable/types/markdown"
import { svgPicture } from "@worktable/ui/lib/svg-picture"
import { useTheme } from "@/components/theme-provider"
import { CodeBlock } from "./code-block"
import { ViewableImage } from "./viewable-image"

/** An `svg` code block, drawn. One that isn't a drawing shows as its code. */
export function SvgBlock({ source }: { source: string }) {
  const { resolvedTheme } = useTheme()
  const picture = useMemo(
    () => svgPicture(source, resolvedTheme),
    [source, resolvedTheme]
  )
  const [broken, setBroken] = useState<string>()
  if (!picture || broken === source)
    return (
      <CodeBlock language="svg">
        <code>{source}</code>
      </CodeBlock>
    )
  return (
    <ViewableImage
      className="worktable-picture"
      src={picture.src}
      alt={svgPictureAlt(source)}
      width={picture.width}
      height={picture.height}
      onError={() => setBroken(source)}
    />
  )
}

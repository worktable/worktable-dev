import { useCallback, useEffect, useRef, useState } from "react"

import { copyLink, copyText } from "@worktable/ui/lib/clipboard"

/**
 * Shared "click to copy, flash a check for ~1.5s" behavior for CopyField,
 * Snippet, and SecretReveal. `onCopied` fires only on a successful write (call
 * sites use it to toast); a failed copy is a silent no-op. The flash timer is
 * cleared on unmount.
 */
export function useCopy(onCopied?: () => void) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )

  const copy = useCallback(
    /** With `linkTitle`, `text` is a link that pastes as that title where it can. */
    async (text: string, linkTitle?: string | null) => {
      try {
        await (linkTitle ? copyLink(text, linkTitle) : copyText(text))
      } catch {
        return
      }
      setCopied(true)
      onCopied?.()
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    },
    [onCopied]
  )

  return { copied, copy }
}

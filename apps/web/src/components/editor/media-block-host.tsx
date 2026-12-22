import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { EmbeddedMedia } from "@/components/viewer/media-preview"
import type { SourceFile } from "@/lib/file-source-url"

type Register = (key: string, file: SourceFile, slot: HTMLElement) => () => void
const Host = createContext<Register | null>(null)

interface Block {
  file: SourceFile
  container: HTMLElement
  slots: Set<HTMLElement>
}

/** During hydration the saved block and the live block coexist. Keep one
 * player per block, in the first slot until the editor replaces the preview.
 * A portal into the same container preserves the dialog and native element. */
export function MediaBlockHost({ children }: { children: ReactNode }) {
  const blocks = useRef(new Map<string, Block>())
  const [visible, setVisible] = useState<[string, Block][]>([])
  const scheduled = useRef(false)
  const parking = useRef<HTMLSpanElement>(null)
  const register = useCallback<Register>((key, file, slot) => {
    const entries = blocks.current
    // Snapshot one batch of mounted or removed blocks at a time.
    function refresh() {
      if (scheduled.current) return
      scheduled.current = true
      queueMicrotask(() => {
        scheduled.current = false
        setVisible([...entries])
      })
    }
    let block = entries.get(key)
    if (!block) {
      block = {
        file,
        container: document.createElement("span"),
        slots: new Set(),
      }
      entries.set(key, block)
      refresh()
    }
    const { container, slots } = block
    if (!slots.size) slot.appendChild(container)
    slots.add(slot)
    return () => {
      slots.delete(slot)
      const next = slots.values().next().value
      if (!next) {
        // React detaches the preview before BlockNote commits its node
        // views. Keep the element connected through that layout pass.
        parking.current?.appendChild(container)
        requestAnimationFrame(() => {
          if (slots.size || entries.get(key) !== block) return
          entries.delete(key)
          container.remove()
          refresh()
        })
      } else if (container.parentElement === slot) {
        next.appendChild(container)
      }
    }
  }, [])
  return (
    <Host value={register}>
      {children}
      <span hidden ref={parking} />
      {visible.map(([key, block]) =>
        createPortal(<EmbeddedMedia file={block.file} />, block.container, key)
      )}
    </Host>
  )
}

export function MediaBlock({ id, file }: { id?: string; file: SourceFile }) {
  const register = useContext(Host)
  const slot = useRef<HTMLSpanElement>(null)
  const { spaceId, path, version, at } = file
  useLayoutEffect(() => {
    if (!id || !register || !slot.current) return
    const source = { spaceId, path, version, at }
    return register(JSON.stringify([id, source]), source, slot.current)
  }, [register, id, spaceId, path, version, at])
  return !register || !id ? (
    <EmbeddedMedia file={file} />
  ) : (
    <span ref={slot} className="block w-full" contentEditable={false} />
  )
}

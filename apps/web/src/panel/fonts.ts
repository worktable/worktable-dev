// Worktable's fonts. Some chat apps let no style load a font, not even one
// written into it, so each is added from its bytes.

import fraunces from "../../../desktop/ui/fonts/fraunces-variable-latin.woff2?inline"
import jetBrainsMono from "../../../desktop/ui/fonts/jetbrains-mono-variable-latin.woff2?inline"
import { provideDrawingFonts } from "@/lib/drawing-font-sheet"
import { loader } from "./host"
import { fromBase64 } from "./wire"

export interface PanelFont {
  family: string
  weight: string
  bytes: ArrayBuffer
}

const font = (family: string, weight: string, data: string): PanelFont => ({
  family,
  weight,
  bytes: fromBase64(data.slice(data.indexOf(",") + 1)).buffer,
})

let fonts: Promise<PanelFont[]> | undefined

export function panelFonts(): Promise<PanelFont[]> {
  // The last is the Worktable's own, empty when it has none (panel/page.ts
  // on the server).
  return (fonts ??= loader.part("product-font.js").then(({ default: own }) => [
    font("Fraunces", "100 900", fraunces),
    font("JetBrains Mono", "400 800", jetBrainsMono),
    ...(own ? [font("General Sans", "200 700", own as string)] : []),
  ]))
}

function add({ family, weight, bytes }: PanelFont): void {
  document.fonts.add(new FontFace(family, bytes, { weight }))
}

export function installFonts(): void {
  void panelFonts().then((loaded) => loaded.forEach(add))
  let drawing: Promise<void> | undefined
  provideDrawingFonts(
    () =>
      (drawing ??= import("./drawing-font").then(({ default: caveat }) =>
        add(font("Caveat", "500", caveat))
      ))
  )
}

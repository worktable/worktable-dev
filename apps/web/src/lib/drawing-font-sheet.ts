let sheet: Promise<void> | undefined

/** Resolves when the stylesheet that names every drawing font has loaded. */
function addSheet(): Promise<void> {
  return (sheet ??= new Promise((resolve) => {
    const link = document.createElement("link")
    link.rel = "stylesheet"
    link.href = "/worktable-preview/fonts.css"
    // Keep even a stalled stylesheet outside the page's render-blocking path.
    link.media = "print"
    link.addEventListener("load", () => {
      link.media = "all"
      resolve()
    })
    link.addEventListener("error", () => {
      link.remove()
      sheet = undefined
    })
    document.head.appendChild(link)
  }))
}

let add = addSheet

/** A page that can't load the stylesheet brings the fonts its own way. */
export function provideDrawingFonts(provide: () => Promise<void>): void {
  add = provide
}

export function addDrawingFonts(): Promise<void> {
  return add()
}

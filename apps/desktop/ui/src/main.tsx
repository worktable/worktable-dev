import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./app"
import { followAppearance } from "./appearance"
import "./shell.css"
// Its own stylesheet, not imported through Tailwind, so development can
// substitute the publisher's copy when the local file isn't provisioned.
import "../fonts/general-sans.css"

followAppearance()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

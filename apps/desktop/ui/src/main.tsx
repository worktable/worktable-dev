import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./app"
import { followAppearance } from "./appearance"
import "./shell.css"

followAppearance()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

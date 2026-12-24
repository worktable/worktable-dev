// The app's own pictures, which it otherwise loads by address.

import appIcon from "../../public/favicon.svg?inline"

const logos = import.meta.glob<string>(
  "../../public/agent-logos/*.{svg,png}",
  { query: "?inline", import: "default" }
)

/** Reads one of them as a data address, or null for any other address. */
export function appPicture(address: string): (() => Promise<string>) | null {
  if (address === "/favicon.svg") return () => Promise.resolve(appIcon)
  return address.startsWith("/agent-logos/")
    ? (logos[`../../public${address}`] ?? null)
    : null
}

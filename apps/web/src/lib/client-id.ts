const ID_BYTES = 16

/**
 * Generate an opaque browser-side identifier without requiring a secure
 * context. `crypto.getRandomValues()` is available on the LAN HTTP origins
 * supported by local Worktable installs, while `crypto.randomUUID()` is not.
 */
export function createClientId(prefix: string): string {
  const normalizedPrefix = prefix.trim()
  if (!/^[a-z][a-z0-9-]*$/i.test(normalizedPrefix)) {
    throw new Error("Client ID prefix must contain only letters, digits, or -")
  }

  const bytes = new Uint8Array(ID_BYTES)
  globalThis.crypto.getRandomValues(bytes)
  const value = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")
  return `${normalizedPrefix}_${value}`
}

/**
 * What `crypto.randomUUID()` answers, where that function is missing: a
 * Worktable reached over plain LAN HTTP, and the panel in chat apps whose
 * frame isn't a secure context (T3 Code's phone app).
 */
export function randomUUID(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(ID_BYTES))
  // Version 4, and the variant every UUID library checks.
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
}

/**
 * Open an address in the person's browser, best effort: the address is also
 * printed. No shell reads it, so an `&` in a sign-in address stays part of
 * the address on Windows too.
 */
export function openUrl(url: string): void {
  const command =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url]
  try {
    Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref()
  } catch {
    // Opening it is a convenience.
  }
}

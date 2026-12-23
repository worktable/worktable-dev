// The few web APIs the router uses. Bun, browsers and Cloudflare Workers all
// have them; Node's own modules and globals are left out on purpose.
declare function atob(data: string): string
declare function setTimeout(handler: () => void, ms: number): unknown
declare function clearTimeout(id: unknown): void
declare const crypto: { randomUUID(): string }

interface AbortSignal {
  readonly aborted: boolean
  readonly reason: unknown
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: "abort", listener: () => void): void
}
declare class AbortController {
  readonly signal: AbortSignal
  abort(reason?: unknown): void
}

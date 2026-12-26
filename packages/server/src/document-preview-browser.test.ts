import { describe, expect, test } from "bun:test"
import type { Browser, BrowserServer, Page } from "playwright-core"
import {
  PreviewBrowserPool,
} from "./document-preview-browser"

function fakeWorkers() {
  const events: string[] = []
  let contexts = 0
  return {
    events,
    launch: async (kind: string) => {
      events.push(`launch:${kind}`)
      let connected = true
      return {
        server: {
          kill: async () => {
            connected = false
            events.push(`kill:${kind}`)
          },
        } as unknown as BrowserServer,
        browser: {
          isConnected: () => connected,
          close: async () => {},
          newContext: async (options: Record<string, unknown>) => {
            expect(options.serviceWorkers).toBe("allow")
            expect(options.acceptDownloads).toBe(false)
            const id = ++contexts
            events.push(`context:${id}`)
            return {
              route: async (
                _pattern: string,
                handler: (route: { abort: (reason: string) => void }) => void
              ) =>
                handler({
                  abort: (reason) => {
                    expect(reason).toBe("blockedbyclient")
                  },
                }),
              routeWebSocket: async (
                _pattern: string,
                handler: (socket: { close: () => void }) => void
              ) =>
                handler({
                  close: () => {
                    events.push("socket-blocked")
                  },
                }),
              addInitScript: async () => {},
              on: () => {},
              newPage: async () =>
                ({
                  id,
                  setDefaultTimeout: () => {},
                  setDefaultNavigationTimeout: () => {},
                  on: () => {},
                }) as unknown as Page,
              close: async () => {
                await delay(2)
                events.push(`closed:${id}`)
              },
            }
          },
        } as unknown as Browser,
      }
    },
  }
}
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("isolated preview browser lifecycle", () => {

  test("bounds admission, cancels hung tasks, kills worker and allows queued recovery", async () => {
    const fake = fakeWorkers()
    const pool = new PreviewBrowserPool({
      launch: fake.launch,
      deadlineMs: 500,
      queueLimit: 1,
    })
    const controller = new AbortController()
    const first = pool.run("html", async () => new Promise<never>(() => {}), {
      signal: controller.signal,
    })
    const firstRejection = first.catch((error) => error)
    await delay(5)
    const next = pool.run("html", async () => "recovered")
    await expect(
      pool.run("drawing", async () => "overflow")
    ).rejects.toMatchObject({ code: "PREVIEW_BUSY" })
    controller.abort()
    expect(await firstRejection).toMatchObject({ code: "PREVIEW_CANCELLED" })
    expect(await next).toBe("recovered")
    expect(fake.events.filter((e) => e === "launch:html")).toHaveLength(2)
    await pool.close()
  })
})

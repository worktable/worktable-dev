import { describe, expect, it } from "bun:test"
import {
  parseManifest,
  publishChannel,
  publishDesktop,
  serializeManifest,
  setHeld,
} from "./release-channels.ts"
import { resolveChannelTarget } from "../packages/server/src/release-channels.ts"

const commit = (c: string) => c.repeat(40)
const at = "2026-10-15T00:00:00.000Z"

describe("release channel manifest", () => {
  const stable = publishChannel(parseManifest(null), {
    channel: "stable",
    version: "0.1.23",
    commit: commit("a"),
    publishedAt: at,
  }).manifest

  it("never points stable at a beta build", () => {
    expect(() =>
      publishChannel(stable, {
        channel: "stable",
        version: "0.1.24-dev.130+bbbbbbb",
        commit: commit("b"),
        publishedAt: at,
      })
    ).toThrow("release version")
  })

  it("offers a Mac on beta only a beta whose CLI was signed with Desktop", () => {
    const beta = (manifest: typeof stable, n: number, c: string) =>
      publishChannel(manifest, {
        channel: "beta",
        version: `0.1.24-dev.${n}+${c.repeat(7)}`,
        commit: commit(c),
        publishedAt: at,
      }).manifest
    const offered = (manifest: typeof stable, platform: string) =>
      resolveChannelTarget(JSON.parse(serializeManifest(manifest)), "beta", platform)?.version

    // A Desktop build from before Macs got a signed CLI carries none.
    const unsignedDesktop = publishDesktop(beta(stable, 130, "b"), {
      version: "0.1.24-dev.130+bbbbbbb",
      commit: commit("b"),
      publishedAt: at,
    }).manifest
    expect(offered(unsignedDesktop, "linux")).toBe("0.1.24-dev.130+bbbbbbb")
    expect(offered(unsignedDesktop, "darwin")).toBe("0.1.23")

    // Rebuilding that beta with its signed Mac CLI offers it to Macs.
    const signed = publishDesktop(unsignedDesktop, {
      version: "0.1.24-dev.130+bbbbbbb",
      commit: commit("b"),
      publishedAt: at,
      signedCli: true,
    })
    expect(signed.changed).toBe(true)
    expect(offered(signed.manifest, "darwin")).toBe("0.1.24-dev.130+bbbbbbb")

    // Later betas without a Desktop build reach Linux at once, Macs not at all.
    const moved = beta(signed.manifest, 131, "c")
    expect(offered(moved, "linux")).toBe("0.1.24-dev.131+ccccccc")
    expect(offered(moved, "darwin")).toBe("0.1.24-dev.130+bbbbbbb")
    // A held beta offers Macs nothing new either, also once another build lands.
    const held = beta(setHeld(moved, "beta", true).manifest, 132, "d")
    expect(resolveChannelTarget(JSON.parse(serializeManifest(held)), "beta", "darwin")).toEqual({
      version: "0.1.23",
      held: true,
    })
  })
})

// A disposable local workspace. No Desktop permissions, credentials or
// personal files. Run from the repository root with Node 24.
import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { startWebHarness } from "../../web/e2e/harness.ts"

const run = promisify(execFile)
const native =
  process.platform === "darwin" && !process.argv.includes("--transport-only")
const swift = fileURLToPath(new URL("./check-media.swift", import.meta.url))
const h = await startWebHarness("media-check", {
  storageVersion: 2,
  mediaPlayback: true,
})
try {
  const space = await fetch(h.apiUrl + "/api/spaces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "movies", name: "Movies" }),
  })
  if (!space.ok) throw new Error("Could not create the test Space")
  const target = (name) => h.workspacePath("spaces/movies/docs", name)
  const ffmpeg = (...args) =>
    run("ffmpeg", ["-loglevel", "error", "-nostdin", ...args])
  await ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=480x270:rate=12",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-t",
    "160",
    "-c:v",
    "libx264",
    "-threads",
    "2",
    "-preset",
    "ultrafast",
    "-b:v",
    "3800k",
    "-minrate",
    "3800k",
    "-maxrate",
    "3800k",
    "-bufsize",
    "7600k",
    "-x264-params",
    "nal-hrd=cbr",
    "-g",
    "24",
    "-c:a",
    "aac",
    target("tail.mp4")
  )
  await ffmpeg(
    "-i",
    target("tail.mp4"),
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    target("front.mp4")
  )
  const urls = []
  for (const name of ["front.mp4", "tail.mp4"]) {
    const size = (await stat(target(name))).size
    if (size <= 64 * 1024 ** 2) throw new Error("Recording too small")
    const route = "/api/spaces/movies/documents/file/playback"
    const source = await fetch(h.apiUrl + route + "/source?path=" + name)
    if (!source.ok) throw new Error(`Cannot resolve ${name} (${source.status})`)
    const { pin } = await source.json()
    for (const origin of [h.apiUrl, h.webUrl]) {
      const url =
        origin + route + "?" + new URLSearchParams({ path: name, pin })
      const direct = origin === h.apiUrl
      for (const range of [null, "bytes=-4096"]) {
        const res = await fetch(url, { headers: range ? { Range: range } : {} })
        const length = res.headers.get("content-length")
        console.log(
          name,
          direct ? "direct" : "proxy",
          res.status,
          length ?? "chunked"
        )
        await res.body?.cancel()
        if (
          res.status !== (range ? 206 : 200) ||
          (range &&
            res.headers.get("content-range") !==
              `bytes ${size - 4096}-${size - 1}/${size}`) ||
          ((!direct || length !== null) &&
            Number(length) !== (range ? 4096 : size))
        )
          throw new Error("Wrong playback response")
      }
      urls.push(url)
    }
  }
  if (native) {
    const result = await run("xcrun", ["swift", swift, ...urls]).catch(
      (error) => {
        console.log(error.stdout)
        throw error
      }
    )
    console.log(result.stdout)
  } else {
    console.log("Transport only. WKWebView and AVPlayer were not run.")
  }
} finally {
  await h.stop()
}

import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { APP_FOLDER_STORES, appFolderStoreFor } from "./app-folder-stores.ts"

const REPO = resolve(import.meta.dir, "../../..")
const SCANNED = ["packages/server/src", "apps/cli/src"]

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : []
  })
}

const ROOT_CALL = String.raw`(?:ensureAppDir|getAppDir)\(\)`
const IDENT = String.raw`[A-Za-z_$][\w$]*`

/**
 * The first name each file puts directly under the app folder: what it joins
 * onto `getAppDir()`, `ensureAppDir()` or a local that holds one of them. A
 * template part becomes `*`; a constant is read from the same file.
 */
function appFolderNames(source: string): string[] {
  const assigned = new Map<string, number>()
  for (const match of source.matchAll(
    new RegExp(
      String.raw`(?:const|let)\s+(${IDENT})\s*=\s*(?:(?:resolve|physicalPath)\(\s*)?${ROOT_CALL}|(${IDENT})\s*=\s*${ROOT_CALL}\s*[,)]|(${IDENT})\s*:\s*${ROOT_CALL}`,
      "g"
    )
  )) {
    const name = (match[1] ?? match[2] ?? match[3])!
    assigned.set(name, (assigned.get(name) ?? 0) + 1)
  }
  // A name that is also declared as something else (a workspace root, say)
  // is ambiguous in this file, so it does not count.
  const roots = new Set<string>()
  for (const [name, count] of assigned) {
    const declared =
      source.match(
        new RegExp(
          String.raw`\b(?:const|let|var)\s+${name}\b|[(,]\s*${name}\s*[:=](?!=)`,
          "g"
        )
      )?.length ?? 0
    if (declared <= count) roots.add(name)
  }
  // The backup worker is handed the app folder as `appDirectory`.
  roots.add(String.raw`resolve\(\s*tools\.appDirectory\s*\)`)
  const root = [ROOT_CALL, ...[...roots].map((name) =>
    name.includes("\\") ? name : `${name}\\b`
  )].join("|")
  const names: string[] = []
  for (const match of source.matchAll(
    new RegExp(
      String.raw`(?:join|resolve)\(\s*(?:${root})\s*,\s*(?:"([^"]+)"|\x60([^\x60]+)\x60|(${IDENT}))`,
      "g"
    )
  )) {
    let name = match[1] ?? match[2]?.replace(/\$\{[^}]*\}/g, "*")
    if (!name && match[3]) {
      const constant = new RegExp(
        String.raw`const\s+${match[3]}\s*=\s*"([^"]+)"`
      ).exec(source)
      name = constant?.[1] ?? `<${match[3]}>`
    }
    names.push(name!.split("/")[0]!)
  }
  return names
}

describe("app folder stores", () => {
  it("knows what everything the server and CLI keep in the app folder is", () => {
    const unlabelled: string[] = []
    const seen = new Set<string>()
    for (const dir of SCANNED)
      for (const file of sourceFiles(join(REPO, dir)))
        // The list's own path helper takes only names on the list.
        for (const name of file.endsWith("app-folder-stores.ts")
          ? []
          : appFolderNames(readFileSync(file, "utf8"))) {
          const store = appFolderStoreFor(name)
          if (store) seen.add(store.name)
          else unlabelled.push(`${relative(REPO, file)}: ${name}`)
        }
    // A new store names its label in app-folder-stores.ts.
    expect(unlabelled).toEqual([])
    // And the list holds nothing that no code writes any more.
    expect(
      APP_FOLDER_STORES.filter((store) => !seen.has(store.name)).map(
        (store) => store.name
      )
    ).toEqual([])
  })

  it("counts a sidecar named after a store as part of it", () => {
    // config.ts writes config.json.bak and config.json.corrupt beside it.
    expect(appFolderStoreFor("config.json.bak")?.name).toBe("config.json")
    expect(appFolderStoreFor("tokens.json.tmp-12-3")?.name).toBe("tokens.json")
    expect(appFolderStoreFor("tokens.jsonx")).toBeUndefined()
  })

  it("reads the names out of each way the code builds them", () => {
    expect(
      appFolderNames(`
        const a = join(ensureAppDir(), "tokens.json")
        const b = join(getAppDir(), "yjs", key, "epoch")
        const c = join(\n    ensureAppDir(),\n    "thread-deliveries",\n    x)
        function p(appDir = getAppDir()) { return join(appDir, "storage-pruned", k) }
        const dir = ensureAppDir(); join(dir, "mcp-task-secret")
        join(appDir, \`storage-upgrade-\${key}.lock\`)
        const LOCAL_FILE = "local-workspaces.json"; resolve(ensureAppDir(), LOCAL_FILE)
        join(resolve(tools.appDirectory), "operator-snapshots")
      `)
    ).toEqual([
      "tokens.json",
      "yjs",
      "thread-deliveries",
      "storage-pruned",
      "mcp-task-secret",
      "storage-upgrade-*.lock",
      "local-workspaces.json",
      "operator-snapshots",
    ])
  })
})

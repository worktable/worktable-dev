const { getDefaultConfig } = require("expo/metro-config")
const path = require("node:path")

// Written into .expo as modules, so they are in the app instead of being files
// it has to find and read while it runs.
const fs = require("node:fs")
function generate(name, source) {
  const file = path.join(__dirname, ".expo", name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== source)
    fs.writeFileSync(file, source)
}
// Bundle Worktable's existing Mermaid distribution as inert source. Evaluating
// it in Hermes would require the DOM and would give it access to phone APIs.
generate(
  "diagram-engine.js",
  "module.exports=" +
    JSON.stringify(
      fs
        .readFileSync(require.resolve("mermaid/dist/mermaid.min.js"), "utf8")
        .replace(/<\/script/gi, "<\\/script")
    )
)
const logos = path.resolve(__dirname, "../web/public/agent-logos")
generate(
  "agent-logos.js",
  "module.exports=" +
    JSON.stringify(
      Object.fromEntries(
        fs
          .readdirSync(logos)
          .filter((name) => name.endsWith(".svg"))
          .map((name) => [
            name,
            fs.readFileSync(path.join(logos, name), "utf8"),
          ])
      )
    )
)
// Someone can pick any Lucide icon. Each is loaded when it's first drawn.
const names = fs
  .readdirSync(
    path.join(path.dirname(require.resolve("lucide-react-native")), "icons")
  )
  .flatMap((file) => /^([a-z0-9-]+)\.js$/.exec(file)?.[1] ?? [])
  .filter((name) => name !== "index")
generate("icon-names.js", "module.exports=" + JSON.stringify(names))
generate(
  "icons.js",
  "module.exports={" +
    names
      .map(
        (name) =>
          JSON.stringify(name.replaceAll("-", "")) +
          ":()=>require(" +
          JSON.stringify("lucide-react-native/icons/" + name) +
          ").default"
      )
      .join(",\n") +
    "}"
)
const config = getDefaultConfig(__dirname)
// Use the product's brand and excerpt formatter without resolving web React.
config.watchFolders = [
  path.resolve(__dirname, "../web/public"),
  path.resolve(__dirname, "../web/src/lib"),
  path.resolve(__dirname, "../../packages/ui/src/theme"),
  path.resolve(__dirname, "../../packages/ui/src/lib"),
  path.resolve(__dirname, "../../packages/types/src"),
]
config.resolver.resolveRequest = (context, name, platform) =>
  context.resolveRequest(
    context,
    name === "zod" ? require.resolve("zod") : name,
    platform
  )
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")]
config.maxWorkers = 2
module.exports = config

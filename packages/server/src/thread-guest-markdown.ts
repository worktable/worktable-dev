import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { gfm } from "micromark-extension-gfm"
import { svgPicture } from "@worktable/ui/lib/svg-picture"
import {
  isSvgLanguage,
  MERMAID_LANGUAGE_ALIASES,
  threadFileFromHref,
  type GuestView,
} from "@worktable/types"
import { previewMermaid } from "./mermaid.ts"
import { digest } from "./thread-guest-store.ts"

type Part = string | { tag: string; children: Part[]; diagram?: string }
const tags: Record<string, string> = {
  paragraph: "p",
  heading: "h2",
  strong: "strong",
  emphasis: "em",
  delete: "del",
  table: "table",
  tableRow: "tr",
  tableCell: "td",
  list: "ul",
  listItem: "li",
  blockquote: "blockquote",
  inlineCode: "code",
  code: "pre",
  break: "br",
}
// Emit a tiny tree without author-supplied URLs or attributes. The share
// origin constructs DOM nodes from an independent allowlist, even for Link.
async function content(body: string, diagramsAllowed: boolean) {
  const tree = fromMarkdown(body, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  })
  let diagrams = 0
  let pictures = 0
  async function parts(
    nodes: typeof tree.children,
    depth = 0
  ): Promise<Part[]> {
    if (depth > 30) return []
    const result: Part[] = []
    for (const node of nodes) {
      if (node.type === "link" && threadFileFromHref(node.url)) continue
      if (node.type === "definition" || node.type === "html") continue
      if (node.type === "image") {
        result.push(node.alt ?? "")
        continue
      }
      const children =
        "children" in node
          ? await parts(node.children, depth + 1)
          : "value" in node
            ? [node.value]
            : []
      const tag = node.type === "list" && node.ordered ? "ol" : tags[node.type]
      if (node.type === "table") {
        const header = children[0]
        if (typeof header === "object")
          for (const cell of header.children)
            if (typeof cell === "object" && cell.tag === "td") cell.tag = "th"
      }
      if (!tag) {
        result.push(...children)
        continue
      }
      if (node.type === "code" && isSvgLanguage(node.lang) && pictures < 8) {
        const picture = svgPicture(node.value)
        if (picture) {
          pictures++
          result.push({ tag, children, diagram: picture.markup })
          continue
        }
      }
      if (
        diagramsAllowed &&
        node.type === "code" &&
        node.lang &&
        MERMAID_LANGUAGE_ALIASES.some((lang) => lang === node.lang) &&
        node.value.length <= 12000 &&
        diagrams++ < 4
      ) {
        const preview = await previewMermaid(node.value, "light").catch(
          () => null
        )
        if (preview?.svg && preview.svg.length < 150000) {
          result.push({ tag, children, diagram: preview.svg })
          continue
        }
      }
      result.push({ tag, children })
    }
    return result
  }
  return parts(tree.children)
}
const cache = new Map<string, Promise<Part[]>>()
export async function renderedGuestView(view: GuestView) {
  const posts = []
  for (const post of view.posts) {
    if (post.body.length > 100000) {
      posts.push(post)
      continue
    }
    const key = digest([post.kind, post.body])
    let rendered = cache.get(key)
    if (!rendered) {
      if (cache.size >= 32) cache.delete(cache.keys().next().value!)
      rendered = content(post.body, post.kind === "agent")
      cache.set(key, rendered)
    }
    posts.push({ ...post, content: await rendered.catch(() => undefined) })
  }
  return { ...view, posts }
}

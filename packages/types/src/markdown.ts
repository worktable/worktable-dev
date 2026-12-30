/** A code block in this language is drawn, not shown as code. */
export function isSvgLanguage(language: unknown): boolean {
  return typeof language === "string" && /^svg$/i.test(language.trim())
}

/** The words in a piece of SVG, without its markup. */
export function svgPictureWords(source: string): string {
  return source
    .replace(
      /<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/g,
      (_, words: string) => words.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    )
    .replace(
      /<style\b[\s\S]*?(?:<\/style>|$)|<!--[\s\S]*?(?:-->|$)|<[^>]*(?:>|$)/gi,
      " "
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
}

/** What an SVG shows, in words, from its own title or label. */
export function svgPictureAlt(source: string): string {
  const root = /<svg\b[^>]*/i.exec(source)?.[0] ?? ""
  const title = svgPictureWords(
    /<title\b[^>]*>?([\s\S]*?)(?:<\/title>|$)/i.exec(source)?.[1] ??
      /\baria-label\s*=\s*("[^"]*"|'[^']*')/i.exec(root)?.[1]!.slice(1, -1) ??
      ""
  )
  return title.slice(0, 200) || "Picture"
}

/**
 * Convert Markdown source to readable plain text for indexing and compact UI
 * excerpts. The function intentionally preserves content while removing the
 * syntax that would be noise outside a Markdown renderer.
 */
export function markdownPlainText(markdown: string): string {
  return markdown
    // A drawing reads as what it shows. Its source may be cut short.
    .replace(
      /^[ \t>]*(```+|~~~+)[ \t]*svg(?:[ \t].*)?\r?\n([\s\S]*?)(?:^[ \t>]*\1.*$|$(?![\s\S]))/gim,
      (_, _fence, source) => svgPictureAlt(source)
    )
    // Codes such as `&#62;` are themselves inside code, and back at the end.
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, (code) =>
      code.replaceAll("&#", "&\0#")
    )
    .replace(/^\s*```.*$/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:>\s*)+/gm, "")
    .replace(/^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "$1")
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, "")
    .replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\|/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|~~|\*)/g, "")
    .replace(/(^|\s)_+([^_\s])/g, "$1$2")
    .replace(/([^_\s])_+(\s|$)/g, "$1$2")
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, " ")
    // What a quote or a file's name was written with, so as not to be markup.
    .replace(/&#(38|64|91|93|92|42|95|96|60|62|126);/g, (_, code) =>
      String.fromCharCode(Number(code))
    )
    .replaceAll("&\0#", "&#")
}

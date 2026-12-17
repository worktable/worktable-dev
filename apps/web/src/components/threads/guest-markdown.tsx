import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"

// A visitor can format text but cannot embed resources or invoke the owner's
// Doc and attachment controls. Shared files have their own access checks.
export function GuestMarkdown({ body }: { body: string }) {
  return (
    <div className="typeset typeset-thread wrap-anywhere">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        allowedElements={[
          "p",
          "em",
          "strong",
          "del",
          "code",
          "pre",
          "blockquote",
          "ul",
          "ol",
          "li",
          "br",
          "h1",
          "h2",
          "h3",
          "h4",
          "h5",
          "h6",
          "table",
          "thead",
          "tbody",
          "th",
          "tr",
          "td",
          "hr",
        ]}
        unwrapDisallowed
      >
        {body}
      </Markdown>
    </div>
  )
}

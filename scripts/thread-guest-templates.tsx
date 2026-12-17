import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import {
  ArrowUp,
  Bot,
  CornerUpLeft,
  LockKeyhole,
  Plus,
  UserRound,
  X,
} from "lucide-react"
import { compile } from "tailwindcss"
import {
  ChatComposerLayout,
  ConversationMessage,
  MessageActions,
  TypingDots,
  chatSizing,
} from "../packages/ui/src/components/conversation"

// Shared links run outside the application, including on the gateway. Ship
// static slots and only their utilities, without an app bundle or React runtime.
function row(own: boolean) {
  return (
    <ConversationMessage
      own={own}
      avatar={
        <span className="grid size-7 place-items-center rounded-full bg-surface-tint text-muted-foreground">
          <UserRound className="size-4" />
          <Bot className="size-4" />
        </span>
      }
      author={own ? null : <span data-author="" />}
      time={
        <time className="message-reveal text-xs font-normal text-muted-foreground/75 tabular-nums" />
      }
      actions={
        <MessageActions
          className={
            own
              ? "max-sm:top-auto max-sm:bottom-full max-sm:-mb-2 sm:end-full sm:top-0.5 sm:me-1"
              : undefined
          }
        >
          {own && <time className="message-reveal ps-2" />}
          <button
            type="button"
            className="message-reveal"
            data-reply=""
            aria-label="Reply"
            title="Reply"
          >
            <CornerUpLeft size={14} />
          </button>
        </MessageActions>
      }
      footer={
        <small className="mt-1 text-xs text-muted-foreground" data-status="" />
      }
    >
      <button
        type="button"
        data-quote=""
        hidden
        className="quoted mb-2 block w-full text-left text-sm leading-5"
      >
        <span className="block truncate font-medium text-foreground/75 not-italic" />
        <span className="block truncate" />
      </button>
      <div
        className="typeset typeset-thread min-w-0 wrap-anywhere"
        data-body=""
      />
    </ConversationMessage>
  )
}

export async function threadGuestTemplates() {
  const templates = renderToStaticMarkup(
    <>
      <template id="received">{row(false)}</template>
      <template id="sent">{row(true)}</template>
      <template id="typing">
        <button type="button" data-progress="">
          <span className="grid size-7 place-items-center rounded-full bg-secondary text-primary-text">
            <Bot className="size-4" />
          </span>
          <TypingDots />
        </button>
      </template>
    </>
  )
  const composer = renderToStaticMarkup(
    <div id="field" className={chatSizing.box}>
      <div id="files" />
      <div
        id="context"
        hidden
        className="flex items-start gap-2.5 px-4 pt-3.5 text-sm text-muted-foreground"
      >
        <LockKeyhole className="mt-0.5 size-3.5 shrink-0" />
        <CornerUpLeft className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 leading-5">
          <span
            className="block truncate font-medium text-foreground"
            id="reply-name"
          />
          <span className="block truncate" id="excerpt" />
        </span>
        <button type="button" aria-label="Remove reply">
          <X size={14} />
        </button>
      </div>
      <ChatComposerLayout
        tools={
          <button
            type="button"
            id="attach"
            aria-label="Attach"
            title="Attach files"
          >
            <Plus size={20} />
          </button>
        }
        measure={
          <div
            id="measure"
            className={chatSizing.text + " break-words whitespace-pre-wrap"}
          />
        }
        send={
          <button type="submit" aria-label="Send" title="Send" disabled>
            <ArrowUp size={18} />
          </button>
        }
      >
        <textarea
          rows={1}
          aria-label="Message"
          placeholder="Write a message…"
          maxLength={12000}
          className={chatSizing.text}
        />
      </ChatComposerLayout>
    </div>
  )
  const classes = new Set(
    [...(templates + composer).matchAll(/class="([^"]+)"/g)].flatMap((m) =>
      m[1]!.split(/\s+/)
    )
  )
  const theme = readFileSync(
    new URL(import.meta.resolve("tailwindcss/theme.css")),
    "utf8"
  )
  const globals = readFileSync(
    new URL("../packages/ui/src/styles/globals.css", import.meta.url),
    "utf8"
  )
  const tokens = globals.match(/@theme inline \{[^}]+\}/)?.[0]
  if (!tokens) throw new Error("Missing UI theme tokens")
  const compiler = await compile(
    theme + "\n" + tokens + "\n@tailwind utilities;"
  )
  const shared = ["typeset", "conversation"].map((name) =>
    readFileSync(
      new URL("../packages/ui/src/styles/" + name + ".css", import.meta.url),
      "utf8"
    )
  )
  return {
    templates,
    composer,
    css: [compiler.build([...classes]), ...shared].join("\n"),
  }
}

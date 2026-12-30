import type { ComponentProps, ReactNode, Ref } from "react"
import { Bubble, BubbleContent } from "./bubble"
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from "./message"
import { cn } from "../lib/utils"

// These frames also render at build time for shared links. Keep all data,
// event handlers and privileged controls in the caller.
export function ConversationMessage({
  own,
  avatar,
  author,
  time,
  actions,
  footer,
  children,
  ...props
}: ComponentProps<"div"> & {
  own: boolean
  avatar?: ReactNode
  author?: ReactNode
  time?: ReactNode
  actions?: ReactNode
  footer?: ReactNode
}) {
  return (
    <Message
      {...props}
      align={own ? "end" : "start"}
      className={cn("gap-2.5", props.className)}
    >
      {!own && (
        <MessageAvatar className="size-7 min-w-7 self-start overflow-visible bg-transparent group-has-data-[slot=message-footer]/message:translate-y-0">
          {avatar}
        </MessageAvatar>
      )}
      <MessageContent
        className={cn(
          "relative gap-0",
          own ? "max-w-[85%] sm:max-w-[75%]" : "w-full"
        )}
      >
        {!own && actions}
        {own
          ? author
          : author != null && (
              <MessageHeader className="items-baseline gap-2 px-0">
                <span className="truncate text-[0.9375rem] leading-7 font-medium text-foreground">
                  {author}
                </span>
                {time}
              </MessageHeader>
            )}
        <div
          className={cn(
            "relative flex max-w-full min-w-0 flex-col",
            own && "self-end"
          )}
        >
          {own && actions}
          <Bubble
            align={own ? "end" : "start"}
            variant={own ? "secondary" : "ghost"}
            className={own ? "max-w-full" : "w-full max-w-full"}
          >
            <BubbleContent className={own ? "px-3.5 py-2" : "w-full"}>
              {children}
            </BubbleContent>
          </Bubble>
        </div>
        {footer}
      </MessageContent>
    </Message>
  )
}

export const chatSizing = {
  // Half the 44px controls row, plus padding and the border.
  box: "rounded-[calc(1.625rem+1px)]",
  text: "px-1 py-2.5 text-base leading-6 md:text-[0.9375rem]",
  toolbar: "",
}

export function ChatComposerLayout({
  children,
  tools,
  measure,
  send,
}: {
  children: ReactNode
  tools: ReactNode
  measure: ReactNode
  send: ReactNode
}) {
  return (
    <div className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center p-1 sm:px-2">
      {children}
      {/* With nothing in it, the words start clear of the round corner. */}
      <div className="col-start-1 row-start-2 flex min-h-11 items-center gap-1 empty:w-3">
        {tools}
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none invisible col-start-2 row-start-2 h-0 overflow-hidden"
      >
        {measure}
      </div>
      <div className="col-start-3 row-start-2 flex items-center">{send}</div>
    </div>
  )
}

/**
 * A message's actions float at its top end, on a pill while the message is
 * hovered or tapped, so they take no room from its name line or text.
 */
export function MessageActions({
  ref,
  className,
  children,
}: {
  ref?: Ref<HTMLSpanElement>
  className?: string
  children: ReactNode
}) {
  return (
    <span
      ref={ref}
      className={cn(
        "message-floating absolute end-0 top-0 z-10 flex w-max items-center gap-0.5 whitespace-nowrap",
        className
      )}
    >
      {children}
    </span>
  )
}

export function TypingDots(props: ComponentProps<"span">) {
  return (
    <span
      role="status"
      className="typing-dots flex h-7 items-center gap-1 text-muted-foreground"
      {...props}
    >
      <span className="size-1.5 rounded-full bg-current" />
      <span className="size-1.5 rounded-full bg-current" />
      <span className="size-1.5 rounded-full bg-current" />
    </span>
  )
}

import { Link } from "@tanstack/react-router"
import { ChevronRight, FileText } from "lucide-react"
import { lazy, Suspense, useRef, useState } from "react"
import {
  choiceOf,
  filePolicy,
  questionFiles,
  type QuestionFile,
  type ThreadFile,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { DeferredMount } from "@worktable/ui/components/deferred-mount"
import { cn } from "@worktable/ui/lib/utils"
import { Composer } from "@/components/composer"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { Choice } from "@/components/inbox/question-card"
import { ThreadAttachment } from "@/components/threads/thread-attachment"
import type { ViewerImage } from "@/components/viewer/image-viewer"
import { ViewerFoot } from "@/components/viewer/viewer-dialog"
import { ViewerFrame } from "@/components/viewer/viewer-frame"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { fileSourceUrl } from "@/lib/file-source-url"
import { BASE_URL } from "@/lib/http"
import { answerPlaceholder } from "@/lib/question-words"
import type { Questions } from "@/lib/questions"
import { threadBase } from "@/lib/threads-api"
import type { ViewSize } from "@/lib/zoom-view"

// Loads as a picture is pressed, so it opens at once.
const loadViewer = () => import("@/components/viewer/image-viewer")
const ImageViewer = lazy(() =>
  loadViewer().then((module) => ({ default: module.ImageViewer }))
)

const isPicture = (name: string) => filePolicy(name, "page") === "image"

/**
 * What an agent sent along to look at, under what it asks. All of it opens
 * together, with the answer under it.
 */
export default function QuestionFiles({
  questions,
  choose,
  compact,
}: {
  questions: Questions
  choose: (choice: number) => void
  compact: boolean
}) {
  const { question, location, threadId } = questions
  const { pictures, others } = questionFiles(question, isPicture)
  const viewer = useDeploymentInfo().data?.capabilities.pdfViewer
  const [at, setAt] = useState<number>()
  // Open until it has closed, so it goes the way it came.
  const [last, setLast] = useState(0)
  const [sizes, setSizes] = useState<Record<string, ViewSize>>({})
  const sent = (id: string) =>
    `${threadBase(location)}/${encodeURIComponent(threadId)}/files/${id}`
  const pdfs = others.filter(
    (file) => viewer && file.file && filePolicy(file.name, "page") === "pdf"
  )
  const open = (file: QuestionFile) => {
    const index = [...pictures, ...pdfs].indexOf(file)
    setLast(index)
    setAt(index)
  }
  const images = [...pictures, ...pdfs].map((file): ViewerImage => {
    if (file.space)
      return {
        src: fileSourceUrl(file.space, file.path),
        alt: file.name,
        size: sizes[file.href] ?? null,
        file: {
          spaceId: file.space,
          path: file.path,
          download: fileSourceUrl(file.space, file.path, null, {
            download: true,
          }),
        },
      }
    const src = BASE_URL + sent(file.file!.id)
    return {
      src,
      alt: file.name,
      size: sizes[file.href] ?? null,
      pdf: pdfs.includes(file),
      download: src + "?download=1",
    }
  })
  const shown = [...pictures, ...pdfs][last]
  const close = () => setAt(undefined)
  return (
    <div className={cn("flex flex-col gap-2", compact ? "mt-2.5" : "mt-4")}>
      {pictures.length > 0 && (
        <div
          className={cn(
            pictures.length > 1 && "grid gap-2",
            // One row of two or three, so the choices stay in sight.
            pictures.length === 2 && "grid-cols-2",
            pictures.length > 2 && "grid-cols-3"
          )}
        >
          {pictures.map((file, index) => (
            <Picture
              key={file.href}
              // What it stands for says more than what it is called.
              name={
                question.choices?.[choiceOf(question, file) ?? -1]?.label ??
                file.name
              }
              src={images[index]!.src}
              alone={pictures.length === 1}
              compact={compact}
              onOpen={() => open(file)}
              onSize={(size) =>
                setSizes((sizes) => ({ ...sizes, [file.href]: size }))
              }
            />
          ))}
        </div>
      )}
      {others.map((file) =>
        file.file ? (
          <Sent
            key={file.href}
            file={file.file}
            path={sent(file.file.id)}
            compact={compact}
            onOpen={pdfs.includes(file) ? () => open(file) : undefined}
          />
        ) : (
          <InSpace key={file.href} file={file} />
        )
      )}
      <DeferredMount active={at !== undefined}>
        <Suspense>
          <ImageViewer
            open={at !== undefined}
            onOpenChange={(open) => !open && close()}
            images={images}
            index={last}
            onIndexChange={setLast}
            footer={
              shown && (
                <Answers
                  questions={questions}
                  file={shown}
                  choose={(choice) => {
                    close()
                    choose(choice)
                  }}
                  // In a thread, the box to write in is the thread's own.
                  send={
                    compact
                      ? undefined
                      : () => {
                          close()
                          questions.answer({ text: questions.text.trim() })
                        }
                  }
                />
              )
            }
          />
        </Suspense>
      </DeferredMount>
    </div>
  )
}

/** The answers under an open file: its own one, when it stands for one. */
function Answers({
  questions: { question, asker, text, setText },
  file,
  choose,
  send,
}: {
  questions: Questions
  file: QuestionFile
  choose: (choice: number) => void
  send?: () => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  const choices = question.choices ?? []
  const own = choiceOf(question, file)
  const pick = (index: number) =>
    question.recommended === index ? `${asker}’s pick` : undefined
  const stands = own === undefined ? undefined : choices[own]
  if (!choices.length && !send) return null
  return (
    <ViewerFoot>
      {stands ? (
        <div className="flex min-h-11 items-center gap-3 px-1">
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[0.9375rem] leading-5 font-semibold break-words">
              {stands.label}
            </p>
            {[stands.note, pick(own!)].map(
              (line) =>
                line && (
                  <p
                    key={line}
                    className="line-clamp-2 text-[0.8125rem] leading-[1.125rem] break-words text-muted-foreground"
                  >
                    {line}
                  </p>
                )
            )}
          </div>
          <Button className="h-11 px-5" onClick={() => choose(own!)}>
            Choose
          </Button>
        </div>
      ) : choices.length === 1 ? (
        <Button size="lg" className="w-full" onClick={() => choose(0)}>
          {choices[0]!.label}
        </Button>
      ) : (
        choices.map(({ label }, index) => (
          <Choice
            key={index}
            compact
            label={label}
            badge={pick(index)}
            onChoose={() => choose(index)}
          />
        ))
      )}
      {send && (
        <Composer
          ref={box}
          layout="chat"
          placement="inline"
          value={text}
          onChange={setText}
          onSubmit={send}
          pending={false}
          maxLength={10_000}
          placeholder={answerPlaceholder(question)}
          label="Write your answer"
          sendLabel="Send answer"
        />
      )}
    </ViewerFoot>
  )
}

/** A picture, whole: alone as wide as it can be, or two beside each other. */
function Picture({
  name,
  src,
  alone,
  compact,
  onOpen,
  onSize,
}: {
  name: string
  src: string
  alone: boolean
  compact: boolean
  onOpen: () => void
  onSize: (size: ViewSize) => void
}) {
  const [failed, setFailed] = useState(false)
  if (failed)
    return (
      <p className="flex min-h-11 items-center gap-2 rounded-xl bg-surface-inset px-3 text-sm">
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
      </p>
    )
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      onClick={onOpen}
      onPointerDown={() => void loadViewer()}
      className="block w-full min-w-0 cursor-pointer rounded-2xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img
        src={src}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
          onSize({ width: naturalWidth, height: naturalHeight })
        }
        className={cn(
          "w-full rounded-2xl bg-surface-inset object-contain",
          alone
            ? compact
              ? "max-h-44"
              : "max-h-[min(24rem,38dvh)]"
            : compact
              ? "h-28"
              : "aspect-square"
        )}
      />
      {!alone && (
        <span className="mt-1 block truncate px-1 text-xs text-muted-foreground">
          {name}
        </span>
      )}
    </button>
  )
}

// The same as a picture that loads by itself on the phone.
const COVER_MAX_BYTES = 12 * 1024 * 1024

/** A file sent along. A PDF shows how it starts, and opens whole. */
function Sent({
  file,
  path,
  compact,
  onOpen,
}: {
  file: ThreadFile
  path: string
  compact: boolean
  /** When it is a PDF this Worktable shows. */
  onOpen?: () => void
}) {
  const [failed, setFailed] = useState(false)
  const [shown, setShown] = useState(false)
  if (failed || compact || !onOpen || file.size > COVER_MAX_BYTES)
    return <ThreadAttachment file={file} path={path} />
  const url = BASE_URL + path
  const fail = () => setFailed(true)
  return (
    <button
      type="button"
      onClick={onOpen}
      className="block w-full cursor-pointer overflow-hidden rounded-2xl card-surface-interactive card-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        inert
        className="pointer-events-none block h-52 overflow-hidden bg-surface-inset"
      >
        <ViewerFrame
          viewer="pdf"
          title={file.name}
          fileUrl={url}
          byteLength={file.size}
          className={cn("size-full transition-opacity", !shown && "opacity-0")}
          onShown={() => setShown(true)}
          onState={() => {}}
          onRefused={fail}
          onChanged={fail}
          onPassword={fail}
        />
      </span>
      <span className="flex min-h-11 items-center gap-2 border-t border-border/60 px-3 text-sm">
        <DocumentFormatIcon
          formatId="worktable.file"
          name={file.name}
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </span>
    </button>
  )
}

/** A file or Doc in a Space, which opens there. */
function InSpace({ file }: { file: QuestionFile }) {
  if (!file.space || !file.path) return null
  return (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId: file.space, _splat: file.path }}
      className="flex min-h-11 items-center gap-2 rounded-xl bg-surface-inset px-3 text-sm outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
    >
      <DocumentFormatIcon
        formatId="worktable.file"
        name={file.name}
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate">{file.name}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}

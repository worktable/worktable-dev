import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react"
import {
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react"
import { filePolicy, type MediaMoment } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Spinner } from "@worktable/ui/components/spinner"
import { authenticatedFetch } from "@/lib/http"
import {
  mediaName,
  mediaTime,
  pinnedUrl,
  PlaybackUnavailable,
  resolvePlayback,
  type MediaSource,
} from "@/lib/media-source"

export interface PlayerHandle {
  pause: () => number
}

type Failure =
  | "changed"
  | "unavailable"
  | "unsupported"
  | "interrupted"
  | "outside"
  | "unseekable"
const message = {
  changed: "There’s a newer version of this file.",
  unavailable: "This version is no longer available.",
  unsupported: "This browser couldn’t play the file.",
  interrupted: "Playback stopped.",
  outside: "That time is outside this recording.",
  unseekable: "This browser couldn’t seek to that time.",
}
const rates = [1, 1.25, 1.5, 1.75, 2, 0.75]
let active: (() => void) | null = null

/** A player owns its source until another player starts, or it unmounts.
 * A new version gets a new key. Never rebase a seek on the latest bytes. */
export default function MediaPlayer({
  source,
  cue,
  start = false,
  fullscreen = false,
  onTime,
  onChanged,
  ref,
}: {
  source: MediaSource
  cue?: MediaMoment | null
  start?: boolean
  fullscreen?: boolean
  onTime?: (seconds: number | null) => void
  onChanged?: () => void
  ref?: Ref<PlayerHandle>
}) {
  const name = mediaName(source)
  const video = filePolicy(name, "icon") === "video"
  const element = useRef<HTMLVideoElement | null>(null)
  const request = useRef<AbortController | null>(null)
  const resolved = useRef(source)
  const resume = useRef(0)
  const wanted = useRef<number | null>(null)
  const requestedSpeed = useRef(1)
  const [playing, setPlaying] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [audioOnly, setAudioOnly] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [muted, setMuted] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const release = useCallback(function release() {
    request.current?.abort()
    request.current = null
    if (active === release) active = null
    const media = element.current
    if (media?.hasAttribute("src")) {
      media.pause()
      media.removeAttribute("src")
      media.load()
    }
    setPending(false)
    setLoaded(false)
    setPlaying(false)
  }, [])

  function fail(reason: Failure) {
    release()
    setFailure(reason)
    onTime?.(null)
  }

  // The media element doesn't expose the HTTP status. Diagnose once, only
  // on failure, using the same URL and the app's normal identity checks.
  async function diagnose() {
    const media = element.current
    const signal = request.current?.signal
    if (!media?.error || !signal || signal.aborted) return
    const code = media.error.code
    const response = await authenticatedFetch(media.src, {
      method: "HEAD",
      signal,
    }).catch(() => null)
    if (signal.aborted) return
    if (
      response?.headers.get("X-Worktable-Playback-Error") === "REVISION_CHANGED"
    )
      fail("changed")
    else if (
      response?.status === 415 ||
      (response?.ok && (code === 3 || code === 4))
    )
      fail("unsupported")
    else if (response && [401, 403, 404, 409].includes(response.status))
      fail("unavailable")
    else fail("interrupted")
  }

  async function begin(play: boolean) {
    const media = element.current
    if (!media) return
    if (active !== release) active?.()
    active = release
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setPending(true)
    setFailure(null)
    try {
      if (!media.hasAttribute("src")) {
        let url = pinnedUrl(resolved.current)
        if (!url && "file" in resolved.current) {
          const result = await resolvePlayback(resolved.current.file, signal)
          if (signal.aborted) return
          resolved.current = result
          url = pinnedUrl(result)
        }
        if (!url) return fail("unavailable")
        media.preload = "metadata"
        media.src = url
        media.playbackRate = requestedSpeed.current
        setLoaded(true)
      }
      if (play) await media.play()
      else media.load()
    } catch (error) {
      if (signal.aborted || media.error) return
      if (
        error instanceof DOMException &&
        ["AbortError", "NotAllowedError"].includes(error.name)
      ) {
        setPending(false)
        return
      }
      fail(error instanceof PlaybackUnavailable ? "unavailable" : "interrupted")
    }
  }

  function seek(seconds: number) {
    const media = element.current
    if (!media) return
    wanted.current = seconds
    if (!media.hasAttribute("src")) return void begin(false)
    // A MediaRecorder WebM can have usable metadata but no duration.
    // Let the browser seek and check where it landed in the seeked event.
    if (media.readyState < 1) {
      setPending(true)
      return
    }
    if (
      !Number.isFinite(seconds) ||
      seconds < 0 ||
      (Number.isFinite(media.duration) && seconds > media.duration + 0.0005)
    )
      return fail("outside")
    media.currentTime = Number.isFinite(media.duration)
      ? Math.min(seconds, media.duration)
      : seconds
    setTime(seconds)
  }

  useImperativeHandle(ref, () => ({
    pause() {
      const media = element.current
      media?.pause()
      // currentTime can already be the requested time before the browser
      // confirms the seek. Keep links and comments at the reported position.
      if (!media?.readyState || media.seeking || wanted.current !== null)
        return resume.current
      return media.currentTime
    },
  }))

  useLayoutEffect(() => {
    const media = element.current!
    function position() {
      if (
        !media.hasAttribute("src") ||
        media.seeking ||
        media.readyState < 1 ||
        wanted.current !== null
      )
        return
      resume.current = media.currentTime
      setTime(media.currentTime)
      onTime?.(media.currentTime)
      if (video && media.currentTime > 0 && media.readyState >= 2) {
        setAudioOnly(!(media as HTMLVideoElement).videoWidth)
      }
    }
    function metadata() {
      if (!media.hasAttribute("src")) return
      if (Number.isFinite(media.duration)) setDuration(media.duration)
      const target = wanted.current ?? resume.current
      if (target > 0) seek(target)
      else {
        wanted.current = null
        position()
        if (media.paused) setPending(false)
      }
    }
    function waiting() {
      if (media.hasAttribute("src")) setPending(true)
    }
    function arrived() {
      if (media.seeking || !media.hasAttribute("src")) return
      const target = wanted.current
      if (target !== null && Math.abs(media.currentTime - target) > 0.5)
        return fail("unseekable")
      wanted.current = null
      if (!video && media.playbackRate !== requestedSpeed.current)
        media.playbackRate = requestedSpeed.current
      ready()
    }
    function ready() {
      if (
        !media.hasAttribute("src") ||
        media.seeking ||
        wanted.current !== null
      )
        return
      position()
      setPending(false)
      setPlaying(!media.paused)
    }
    function changed() {
      fail("unavailable")
    }
    const events = {
      loadedmetadata: metadata,
      durationchange: () => {
        if (!Number.isFinite(media.duration)) return
        setDuration(media.duration)
        if (wanted.current !== null && !media.seeking && media.readyState >= 1)
          seek(wanted.current)
      },
      timeupdate: position,
      playing: ready,
      pause: ready,
      ended: ready,
      seeking: waiting,
      seeked: arrived,
      waiting,
      error: diagnose,
    }
    for (const [event, handler] of Object.entries(events))
      media.addEventListener(event, handler)
    window.addEventListener("worktable:workspace-changed", changed)
    window.addEventListener("pagehide", release)
    let mounted = true
    // The editor may mount a preview and replace it in the same commit.
    if (start)
      queueMicrotask(() => {
        if (mounted) void begin(true)
      })
    return () => {
      mounted = false
      for (const [event, handler] of Object.entries(events))
        media.removeEventListener(event, handler)
      window.removeEventListener("worktable:workspace-changed", changed)
      window.removeEventListener("pagehide", release)
      release()
    }
    // A source lives for this mount. Remounting is the only version switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Handle both a newly mounted player and a second link to the same file.
  useEffect(() => {
    if (!cue) return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      element.current?.pause()
      seek(cue.atMs / 1000)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue])

  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => fail("interrupted"), 30_000)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending])

  const toggle = () => {
    if (playing) element.current?.pause()
    else void begin(true)
  }
  const playButton = (
    <Button
      type="button"
      size="icon-lg"
      className="rounded-full"
      onClick={toggle}
      aria-label={(playing ? "Pause " : "Play ") + name}
    >
      {playing ? (
        <Pause className="size-5 fill-current" />
      ) : (
        <Play className="size-5 fill-current" />
      )}
    </Button>
  )
  return (
    <span
      className="not-prose @container block w-full min-w-0 text-sm text-foreground"
      data-media-player=""
      contentEditable={false}
    >
      {video ? (
        <video
          ref={element}
          playsInline
          controls={loaded && !audioOnly}
          preload="none"
          aria-label={name}
          className={
            !loaded || audioOnly
              ? "hidden"
              : fullscreen
                ? "block max-h-[calc(100dvh-6rem)] w-full object-contain"
                : "block max-h-[65dvh] w-full rounded-xl bg-foreground/5 object-contain"
          }
        />
      ) : (
        <audio ref={element} preload="none" aria-label={name} />
      )}
      {failure ? (
        <span
          role="status"
          className="flex flex-wrap items-center gap-3 py-3 text-sm text-muted-foreground"
        >
          {message[failure]}
          {failure === "interrupted" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void begin(true)}
            >
              Retry
            </Button>
          )}
          {failure === "changed" && onChanged && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onChanged}
            >
              Open latest
            </Button>
          )}
          {(failure === "outside" || failure === "unseekable") && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                resume.current = 0
                wanted.current = null
                void begin(true)
              }}
            >
              Play from start
            </Button>
          )}
        </span>
      ) : video && !audioOnly ? (
        !loaded &&
        !pending && (
          <span className="flex aspect-video max-h-[50dvh] items-center justify-center rounded-xl bg-surface-inset">
            {playButton}
          </span>
        )
      ) : (
        <>
          {audioOnly && (
            <span className="mb-2 block text-xs text-muted-foreground">
              Audio only in this browser
            </span>
          )}
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {playButton}
            <span className="min-w-16 flex-1">
              <input
                type="range"
                className="block h-8 w-full cursor-pointer accent-primary focus-visible:ring-2 focus-visible:ring-ring"
                min={0}
                max={duration || 1}
                step={0.1}
                value={Math.min(time, duration)}
                disabled={!duration}
                aria-label={"Seek in " + name}
                aria-valuetext={mediaTime(time) + " of " + mediaTime(duration)}
                onChange={(event) => seek(event.target.valueAsNumber)}
              />
              <span className="flex justify-between text-xs text-muted-foreground tabular-nums">
                <span>{mediaTime(time)}</span>
                <span>{duration ? mediaTime(duration) : "–:––"}</span>
              </span>
            </span>
            <span className="flex w-full items-center justify-evenly @md:w-auto">
              {[-10, 10].map((offset) => {
                const Icon = offset < 0 ? RotateCcw : RotateCw
                const label =
                  offset < 0 ? "Back 10 seconds" : "Forward 10 seconds"
                return (
                  <Button
                    size="icon-lg"
                    variant="ghost"
                    type="button"
                    key={offset}
                    className="relative @md:size-9"
                    disabled={!duration}
                    title={label}
                    aria-label={label}
                    onClick={() =>
                      seek(Math.min(duration, Math.max(0, time + offset)))
                    }
                  >
                    <Icon className="size-6" strokeWidth={1.5} />
                    <span className="absolute text-[0.55rem] font-medium">
                      10
                    </span>
                  </Button>
                )
              })}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-11 w-14 tabular-nums @md:h-9"
                aria-label={`Playback speed, ${speed} times`}
                title="Playback speed"
                onClick={() => {
                  const next = rates[(rates.indexOf(speed) + 1) % rates.length]!
                  requestedSpeed.current = next
                  if (!element.current!.seeking)
                    element.current!.playbackRate = next
                  setSpeed(next)
                }}
              >
                {speed}×
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                className="@md:size-9"
                aria-label={muted ? "Unmute" : "Mute"}
                title={muted ? "Unmute" : "Mute"}
                onClick={() => {
                  element.current!.muted = !muted
                  setMuted(!muted)
                }}
              >
                {muted ? <VolumeX /> : <Volume2 />}
              </Button>
            </span>
          </span>
        </>
      )}
      {pending && (
        <span
          role="status"
          className="mt-1 flex items-center gap-2 text-xs text-muted-foreground"
        >
          <Spinner /> Loading…{" "}
          <Button
            variant="ghost"
            type="button"
            size="xs"
            onClick={() => {
              wanted.current = null
              release()
              onTime?.(null)
            }}
          >
            Cancel
          </Button>
        </span>
      )}
    </span>
  )
}

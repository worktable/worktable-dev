import { createContext, useContext, type ComponentProps } from "react"
import {
  audioParse,
  createAudioBlockConfig,
  createVideoBlockConfig,
  videoParse,
} from "@blocknote/core"
import {
  AudioBlock,
  AudioToExternalHTML,
  FileBlockWrapper,
  VideoBlock,
  VideoToExternalHTML,
  ResizableFileBlockWrapper,
  createReactBlockSpec,
} from "@blocknote/react"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { localMediaFile } from "@/lib/file-embeds"
import { MediaBlock } from "./media-block-host"

export const MediaResolver = createContext<
  ((ref: string) => string) | undefined
>(undefined)

// Keep BlockNote's stored props, parser, file panel, caption and external
// HTML. Only the local preview changes. The stock preview sets src eagerly.
function useLocalMedia(ref: string) {
  const resolve = useContext(MediaResolver)
  const deployment = useDeploymentInfo()
  // While the capability is loading, don't mount an eager stock player.
  // Older servers and an explicit rollback retain BlockNote's inline controls.
  if (!deployment.isPending && !deployment.data?.capabilities.mediaPlayer)
    return null
  return localMediaFile(ref, resolve)
}

export const WorktableAudioBlock = createReactBlockSpec(
  createAudioBlockConfig,
  (config) => ({
    meta: { fileBlockAccept: ["audio/*"] },
    parse: audioParse(config),
    toExternalHTML: AudioToExternalHTML,
    runsBefore: ["file"],
    render: function Audio(props) {
      const file = useLocalMedia(props.block.props.url)
      if (!file) return <AudioBlock {...props} />
      return (
        <FileBlockWrapper
          {...(props as unknown as ComponentProps<typeof FileBlockWrapper>)}
        >
          <MediaBlock id={props.block.id} file={file} />
        </FileBlockWrapper>
      )
    },
  })
)

export const WorktableVideoBlock = createReactBlockSpec(
  createVideoBlockConfig,
  (config) => ({
    meta: { fileBlockAccept: ["video/*"] },
    parse: videoParse(config),
    toExternalHTML: VideoToExternalHTML,
    runsBefore: ["file"],
    render: function Video(props) {
      const file = useLocalMedia(props.block.props.url)
      if (!file) return <VideoBlock {...props} />
      return (
        <ResizableFileBlockWrapper
          {...(props as unknown as ComponentProps<
            typeof ResizableFileBlockWrapper
          >)}
        >
          <MediaBlock id={props.block.id} file={file} />
        </ResizableFileBlockWrapper>
      )
    },
  })
)

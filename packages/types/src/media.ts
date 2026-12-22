import { z } from "zod"
import { DocumentIdSchema } from "./documents"
import { DocumentGenerationIdSchema } from "./document-storage-v2"

// A generation may coalesce several saves. Both identity and bytes must match.
export const MediaVersionSchema = z.object({
  fileId: DocumentIdSchema,
  generation: DocumentGenerationIdSchema,
  hash: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})
export type MediaVersion = z.infer<typeof MediaVersionSchema>

export const MEDIA_MOMENT_KEY = "worktable.media"
export const MediaMomentSchema = MediaVersionSchema.extend({
  v: z.literal(1),
  atMs: z.number().int().nonnegative().safe(),
})
export const MediaMomentInputSchema = MediaMomentSchema.pick({
  atMs: true,
}).extend({
  pin: z.string().min(1).max(256),
})
export type MediaMomentInput = z.infer<typeof MediaMomentInputSchema>
export type MediaMoment = z.infer<typeof MediaMomentSchema>

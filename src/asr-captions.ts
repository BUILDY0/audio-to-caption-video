import { captionSchema, type Caption } from './schema';
import { validateTimeline } from './caption-utils';
// Preserve ASR-adapter segment boundaries and times. Do not infer sentence cuts.
export function preserveAsrCaptions(captions: Caption[], durationMs: number): Caption[] {
  const validated = captionSchema.array().parse(captions);
  validateTimeline(validated, durationMs);
  return validated.map((c) => ({ ...c }));
}

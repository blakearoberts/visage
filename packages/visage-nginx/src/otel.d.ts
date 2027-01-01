import type { ReadableSpan } from './trace/TracerProvider.ts';

export function consumeSpans(batch: readonly ReadableSpan[]): number;

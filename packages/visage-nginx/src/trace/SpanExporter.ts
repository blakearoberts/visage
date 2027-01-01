import type { ReadableSpan } from './TracerProvider.ts';

export interface SpanExporter {
  export(batch: readonly ReadableSpan[]): boolean;
  forceFlush(): Promise<boolean>;
  shutdown(): Promise<void>;
}

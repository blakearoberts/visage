import type { Context } from './context.ts';
import type { ReadableSpan, Span } from './TracerProvider.ts';

export interface SpanProcessor {
  onStart(span: Span & ReadableSpan, parentContext: Context): void;
  onEnd(span: ReadableSpan): void;
  forceFlush(): Promise<boolean>;
  shutdown(): Promise<void>;
}

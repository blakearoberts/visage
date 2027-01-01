import { consumeSpans } from 'otel';

import type { SpanExporter } from './SpanExporter.ts';

export function createQuickJsSpanExporter(): SpanExporter {
  let stopped = false;

  return {
    export: (batch) => !stopped && consumeSpans(batch) === 0,
    forceFlush: () => Promise.resolve(true),
    async shutdown() {
      stopped = true;
    },
  };
}

import type { SpanExporter } from './SpanExporter.ts';
import type { SpanProcessor } from './SpanProcessor.ts';

export function createSimpleSpanProcessor(
  exporter: SpanExporter,
): SpanProcessor {
  let shutdown: Promise<void> | undefined;

  return {
    onStart() {},
    onEnd(span) {
      if (shutdown) return;
      try {
        if (exporter.export([span])) return;
      } catch {}
      ngx.log(ngx.WARN, 'Could not export span');
    },
    forceFlush: () => exporter.forceFlush(),
    shutdown() {
      return (shutdown ??= exporter.forceFlush().then(async (success) => {
        await exporter.shutdown();
        if (!success) throw new Error('Failed to export spans');
      }));
    },
  };
}

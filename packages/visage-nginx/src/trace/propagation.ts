import { type Context, SpanKey } from './context.ts';
import { isSpanContextValid, type SpanContext } from './TracerProvider.ts';

function traceState(value: string | null | undefined) {
  if (!value || /[^\x20-\x7e\t]/.test(value)) return;
  const keys = new Set<string>();
  for (const member of value.split(',')) {
    const entry = member.trim();
    if (!entry) continue;
    const match = /^([a-z0-9][a-z0-9_*/@-]{0,255})=[^=\t]{1,256}$/.exec(entry);
    if (!match || keys.has(match[1]) || keys.size === 32) return;
    keys.add(match[1]);
  }
  if (keys.size) return value;
}

/** W3C Trace Context propagation for HTTP headers. */
export function extract(context: Context, request: NginxHTTPRequest): Context {
  const value = request.headersIn?.traceparent;
  if (!value) return context;
  const match =
    /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/.exec(
      value,
    );
  if (!match) return context;
  const [, version, traceId, spanId, flags, extra] = match;
  if (
    version === 'ff' ||
    (version === '00' && extra) ||
    traceId === '00000000000000000000000000000000' ||
    spanId === '0000000000000000'
  ) {
    return context;
  }
  const parent: SpanContext = {
    traceId,
    spanId,
    traceFlags: Number.parseInt(flags, 16) & 3,
    traceState: traceState(request.headersIn.tracestate),
    isRemote: true,
  };
  return { ...context, [SpanKey]: { spanContext: () => parent } };
}

export function inject(context: Context, headers: Headers): void {
  const span = context[SpanKey]?.spanContext();
  if (!isSpanContextValid(span)) return;
  const { traceId, spanId, traceFlags, traceState } = span;
  const flags = traceFlags.toString(16).padStart(2, '0');
  headers.set('traceparent', `00-${traceId}-${spanId}-${flags}`);
  if (traceState) headers.set('tracestate', traceState);
  else headers.delete('tracestate');
}

import { type Context, SpanKey } from './context.ts';
import type { SpanProcessor } from './SpanProcessor.ts';

export type Attributes = Record<string, string | number>;
export type InstrumentationScope = { readonly name: string };
export type SpanContext = {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags: number;
  readonly traceState?: string;
  readonly isRemote: boolean;
};
type SpanOptions = { readonly kind?: number; readonly attributes?: Attributes };

export const SpanKind = {
  INTERNAL: 0,
  SERVER: 1,
  CLIENT: 2,
  PRODUCER: 3,
  CONSUMER: 4,
} as const;
export const SpanStatusCode = { UNSET: 0, OK: 1, ERROR: 2 } as const;
export type SpanStatus = { code: number };

export type ReadableSpan = {
  readonly resource: Readonly<Attributes>;
  readonly instrumentationScope: InstrumentationScope;
  readonly kind: number;
  readonly attributes: Attributes;
  name: string;
  context: SpanContext;
  parentSpanId?: string;
  startTimeUnixNano: string;
  endTimeUnixNano?: string;
  status?: SpanStatus;
};

export type Span = {
  spanContext(): SpanContext;
  updateName(name: string): Span;
  setAttribute(key: string, value: string | number): Span;
  setStatus(value: SpanStatus): Span;
  end(): void;
};

export type Tracer = {
  readonly instrumentationScope: InstrumentationScope;
  startSpan(name: string, options?: SpanOptions, parentContext?: Context): Span;
};

export type TracerProvider = {
  addSpanProcessor(processor: SpanProcessor): TracerProvider;
  getTracer(name: string): Tracer;
};

export function isSpanContextValid(span?: SpanContext): span is SpanContext {
  return (
    typeof span?.traceId === 'string' &&
    typeof span.spanId === 'string' &&
    span.traceId !== '00000000000000000000000000000000' &&
    span.spanId !== '0000000000000000' &&
    /^[0-9a-f]{32}$/.test(span.traceId) &&
    /^[0-9a-f]{16}$/.test(span.spanId)
  );
}

function noopSpan(
  context: SpanContext = {
    traceId: '00000000000000000000000000000000',
    spanId: '0000000000000000',
    traceFlags: 0,
    isRemote: false,
  } as const,
): Span {
  return {
    spanContext: () => context,
    updateName() {
      return this;
    },
    setAttribute() {
      return this;
    },
    setStatus() {
      return this;
    },
    end() {},
  };
}

let globalProvider: TracerProvider = {
  addSpanProcessor() {
    return this;
  },
  getTracer(name) {
    return {
      instrumentationScope: { name },
      startSpan(_name, _options, parentContext) {
        return noopSpan(parentContext?.[SpanKey]?.spanContext());
      },
    };
  },
} as const;

export function getGlobalTracerProvider(): TracerProvider {
  return globalProvider;
}

export function setGlobalTracerProvider(provider: TracerProvider): void {
  globalProvider = provider;
}

function randomId(bytes: number) {
  const id = crypto.getRandomValues(new Uint8Array(bytes));
  return Buffer.from(id).toString('hex');
}

export function createTracerProvider(
  resource: Readonly<Attributes>,
): TracerProvider {
  const processors: SpanProcessor[] = [];

  function startSpan(
    this: Tracer,
    name: string,
    options: SpanOptions = {},
    parentContext: Context = {},
  ): Span {
    const candidate = parentContext[SpanKey]?.spanContext();
    const parent = isSpanContextValid(candidate) ? candidate : undefined;
    const context = {
      traceId: parent?.traceId ?? randomId(16),
      traceFlags: parent?.traceFlags ?? 1,
      traceState: parent?.traceState,
      spanId: randomId(8),
      isRemote: false,
    };
    if (!(context.traceFlags & 1)) return noopSpan(context);

    const span: Span & ReadableSpan = {
      resource,
      instrumentationScope: this.instrumentationScope,
      name,
      context,
      parentSpanId: parent?.spanId,
      kind: options.kind ?? SpanKind.INTERNAL,
      attributes: { ...options.attributes },
      startTimeUnixNano: Date.now() + '000000',
      spanContext: () => context,
      updateName(name) {
        if (!span.endTimeUnixNano) span.name = name;
        return this;
      },
      setAttribute(key, value) {
        if (!span.endTimeUnixNano) span.attributes[key] = value;
        return this;
      },
      setStatus(value) {
        if (!span.endTimeUnixNano) span.status = value;
        return this;
      },
      end() {
        if (span.endTimeUnixNano) return;
        span.endTimeUnixNano = Date.now() + '000000';
        for (const processor of processors) processor.onEnd(span);
      },
    };
    for (const processor of processors) processor.onStart(span, parentContext);
    return span;
  }

  return {
    addSpanProcessor(processor) {
      processors.push(processor);
      return this;
    },
    getTracer: (name) => ({ instrumentationScope: { name }, startSpan }),
  };
}

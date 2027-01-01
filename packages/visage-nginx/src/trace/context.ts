import type { SpanContext } from './TracerProvider.ts';

export const SpanKey = Symbol('span');

export type Context = {
  readonly [key: symbol]: unknown;
  readonly [SpanKey]?: { spanContext(): SpanContext };
};

// QuickJS reuses a context across successive NGINX requests.
let current: Context = {};

export function active(): Context {
  return current;
}

export function attach(context: Context): Context {
  const previous = current;
  current = context;
  return previous;
}

export function detach(previous: Context): void {
  current = previous;
}

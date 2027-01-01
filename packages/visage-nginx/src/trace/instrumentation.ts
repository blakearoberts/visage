import { active, SpanKey } from './context.ts';
import { inject } from './propagation.ts';
import {
  getGlobalTracerProvider,
  SpanKind,
  SpanStatusCode,
} from './TracerProvider.ts';

export function createFetchInstrumentation() {
  const tracer = getGlobalTracerProvider().getTracer(
    '@blakearoberts/visage-nginx',
  );

  const original = ngx.fetch;
  ngx.fetch = async (...args) => {
    const [input, init = {}] = args;
    if (typeof input !== 'string' && !(input instanceof Request)) {
      return original.call(ngx, ...args);
    }
    const headers = new Headers(
      init.headers ?? (typeof input === 'string' ? undefined : input.headers),
    );
    const url = typeof input === 'string' ? input : input.url;
    // QuickJS has no URL class. Skip userinfo and omit query and fragment.
    const endpoint =
      /^(https?):\/\/(\[[^\]]+\]|[^/?#:@]+)(?::(\d+))?(?:\/[^?#]*)?(?=[?#]|$)/.exec(
        url,
      );
    if (!endpoint) return original.call(ngx, ...args);
    const [full, scheme, host, port] = endpoint;
    const method =
      init.method ??
      (typeof input !== 'string' && 'method' in input
        ? String(input.method)
        : 'GET');
    const span = tracer.startSpan(
      method,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          'http.request.method': method,
          'url.full': full,
          'server.address': host,
          'server.port': port ? Number(port) : scheme === 'https' ? 443 : 80,
        },
      },
      active(),
    );

    try {
      inject({ [SpanKey]: span }, headers);
      const response = await original.call(ngx, input, { ...init, headers });
      span.setAttribute('http.response.status_code', response.status);
      if (response.status >= 400) {
        span.setAttribute('error.type', String(response.status));
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      return response;
    } catch (error) {
      span.setAttribute(
        'error.type',
        error instanceof Error ? error.name : '_OTHER',
      );
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  };
}

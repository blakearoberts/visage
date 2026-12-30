import { load } from 'bundle-loader';

type Render = (props: Record<string, unknown>) => string;

// Each reusable QuickJS context owns its renderer. Keep identity request-local.
let cache: { version: string; render: Render } | undefined;

export default async function render(ctx: NginxHTTPRequest) {
  // Retry immediately, then back off if the renderer keeps changing.
  for (const [attempt, delay] of [0, 0, 10, 20, 40].entries()) {
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    const req = await ctx.subrequest(
      '/index.html',
      attempt ? 'visage-retry' : '',
    );
    const html = req.responseText;
    if (req.status !== 200) return ctx.return(502);

    const version = html?.match(
      /<meta name="visage-ssr" content="([a-f0-9]{16})"/,
    )?.[1];
    if (!version) return ctx.return(502);

    if (cache && cache.version === version) {
      return respond(ctx, html, cache.render);
    }

    let render: Render;
    try {
      render = load<Render>(version);
    } catch (e: unknown) {
      if (e instanceof Error && e.name === 'BundleNotFoundError') continue;
      throw e;
    }

    cache = { version, render };
    return respond(ctx, html, render);
  }
  ctx.return(503);
}

function respond(r: NginxHTTPRequest, source: string, render: Render) {
  const identity = {
    user: r.variables.visage_claim_sub,
    email: r.variables.visage_claim_email,
  };
  const html = source
    .replace('<!--ssr-identity-->', () =>
      JSON.stringify(identity).replace(/</g, '\\u003c'),
    )
    .replace('<!--ssr-outlet-->', () => render(identity));
  r.headersOut['Cache-Control'] = 'no-store';
  r.headersOut['Content-Type'] = 'text/html; charset=utf-8';
  r.return(200, html);
}

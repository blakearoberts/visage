import { load } from 'bundles';

interface Renderer {
  render(props: Record<string, unknown>): string;
}

// Each reusable QuickJS context owns its renderer. Keep identity request-local.
let cached: { version: string; app: Renderer } | undefined;

export default async function render(r: NginxHTTPRequest) {
  const template = await r.subrequest('/index.html');
  const source = template.responseText;
  if (template.status !== 200 || !source) return r.return(502);

  const version = source.match(
    /<meta name="visage-ssr" content="([a-f0-9]{16})"/,
  )?.[1];
  if (!version) return r.return(502);

  if (cached?.version !== version) {
    cached = { version, app: load<Renderer>(version) };
  }
  const { app } = cached;
  const identity = {
    user: r.variables.visage_user,
    email: r.variables.visage_email,
  };
  const html = source
    .replace('<!--ssr-identity-->', () =>
      JSON.stringify(identity).replace(/</g, '\\u003c'),
    )
    .replace('<!--ssr-outlet-->', () => app.render(identity));
  r.headersOut['Cache-Control'] = 'no-store';
  r.headersOut['Content-Type'] = 'text/html; charset=utf-8';
  r.return(200, html);
}

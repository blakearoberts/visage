import { secretFromFile } from './secret.ts';
import type { Context } from './types.ts';

function key() {
  const secret = secretFromFile(
    '/run/secrets/VISAGE_COOKIE_SECRET',
    ngx.shared.client_secrets,
  );
  const bytes = Buffer.from(secret, 'base64url');
  if (bytes.length !== 32) throw new Error('Invalid session cookie secret');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

function attributes(ctx: Context, name: string) {
  const { session_cookie_name, session_cookie_path, session_cookie_domain } =
    ctx.variables;
  if (name !== session_cookie_name) return 'Path=/';
  const path = 'Path=' + (session_cookie_path ?? '/');
  return session_cookie_domain
    ? path + '; Domain=' + session_cookie_domain
    : path;
}

export function clearCookie(ctx: Context, name: string) {
  if (!Boolean(ctx.variables['cookie_' + name])) return;
  ctx.headersOut['Set-Cookie'] = [
    ...(ctx.headersOut['Set-Cookie'] ?? []),
    `${name}=; ${attributes(ctx, name)}; Max-Age=0; Secure; HttpOnly; SameSite=Lax`,
  ];
}

export async function writeCookie(
  ctx: Context,
  name: string,
  data: object,
  age = Number(ctx.variables.session_cookie_expire ?? 30 * 24 * 3600),
) {
  const { session_issuer, session_client_id } = ctx.variables;
  if (!session_issuer || !session_client_id) {
    throw new Error('Missing session issuer or client ID');
  }
  const iv = Buffer.alloc(12);
  crypto.getRandomValues(iv);
  const expires = age === 0 ? 0 : Date.now() + age * 1000;
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: Buffer.from(
        JSON.stringify([session_issuer, session_client_id, name]),
      ),
    },
    await key(),
    Buffer.from(JSON.stringify({ expires, data })),
  );
  const value = Buffer.concat([iv, Buffer.from(encrypted)]).toString(
    'base64url',
  );
  const maxAge = age === 0 ? '' : `; Max-Age=${age}`;
  ctx.headersOut['Set-Cookie'] = [
    ...(ctx.headersOut['Set-Cookie'] ?? []),
    `${name}=${value}; ${attributes(ctx, name)}${maxAge}; Secure; HttpOnly; SameSite=Lax`,
  ];
}

export async function readCookie<T>(
  ctx: Context,
  name: string,
): Promise<T | undefined> {
  const { session_issuer, session_client_id } = ctx.variables;
  if (!session_issuer || !session_client_id) {
    throw new Error('Missing session issuer or client ID');
  }
  const value = ctx.variables['cookie_' + name];
  if (!value) return;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length <= 28 || bytes.toString('base64url') !== value) return;
  const secret = await key();
  const decrypted = await crypto.subtle
    .decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.subarray(0, 12),
        additionalData: Buffer.from(
          JSON.stringify([session_issuer, session_client_id, name]),
        ),
      },
      secret,
      bytes.subarray(12),
    )
    .catch(() => undefined);
  if (!decrypted) return;
  const { expires, data } = JSON.parse(Buffer.from(decrypted).toString());
  if (expires === 0 || expires > Date.now()) return data;
}

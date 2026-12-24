import type { Credential } from './oauth.ts';

export type Context = Omit<NginxHTTPRequest, 'rawVariables' | 'variables'> & {
  readonly rawVariables: Readonly<NginxRawVariables>;
  readonly variables: Readonly<NginxVariables>;
  credential?: Credential;
  user?: string;
  email?: string;
  preferred_username?: string;
  groups?: string;
  sign_out_redirect?: string;
  session_cookie?: string;
};

export type Middleware = (
  ctx: Context,
  next: () => Promise<void>,
) => Promise<void>;

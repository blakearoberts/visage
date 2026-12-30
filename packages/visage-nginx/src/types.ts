import type { Claims } from './jwt.ts';
import type { Credential } from './oauth.ts';

export type Context = Omit<NginxHTTPRequest, 'rawVariables' | 'variables'> & {
  readonly rawVariables: Readonly<NginxRawVariables>;
  readonly variables: Readonly<NginxVariables>;
  credential?: Credential;
  claims?: Claims;
};

export type Middleware = (
  ctx: Context,
  next: () => Promise<void>,
) => Promise<void>;

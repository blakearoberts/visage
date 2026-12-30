import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import visage from '@blakearoberts/visage';

export default defineConfig({
  server: { port: 6174, strictPort: true },
  plugins: [
    react(),
    visage({
      port: 9002,
      client: { public: true, issuer: 'http://127.0.0.1:5557' },
      services: { whoami: { image: 'traefik/whoami' } },

      // Note: the following remotes.idp override is only required for this
      // example because the "external" IdP is a local container on the host
      // where nginx needs to reach the IdP without hitting its loopback.
      remotes: {
        idp: {
          host: 'host.docker.internal',
          http: `
            server {
                listen 127.0.0.1:5557;
                location / { proxy_pass http://idp; }
            }
          `,
        },
      },
    }),
  ],
});

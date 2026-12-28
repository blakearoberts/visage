import visage from '@blakearoberts/visage';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  environments: { quickjs: { input: './src/entry-server.tsx' } },
  server: { port: 6175, strictPort: true },
  plugins: [
    react(),
    visage({
      port: 9004,
      scopes: ['openid', 'offline_access', 'email'],
      services: { whoami: { image: 'traefik/whoami' } },
    }),
  ],
});

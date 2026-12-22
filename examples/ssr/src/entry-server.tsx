import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server.edge';

import { App } from './App.tsx';

export default function render(identity: Record<string, unknown>) {
  return renderToString(
    <StrictMode>
      <App identity={identity} />
    </StrictMode>,
  );
}

import { secretFromFile } from './secret.ts';

/** @deprecated Use {@link secretFromFile} instead. */
export default function value() {
  return secretFromFile('/run/secrets/VISAGE_EDGE_KEY', ngx.shared.edge_key);
}

import fs from 'fs';

export function secretFromFile(path: string, cache: NgxSharedDict) {
  const cached = cache.get(path);
  if (typeof cached === 'string') return cached;
  const secret = fs.readFileSync(path, 'utf8');
  cache.set(path, secret);
  return secret;
}

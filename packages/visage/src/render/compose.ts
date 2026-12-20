import { writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';

import { Document, stringify } from 'yaml';

import type { VisageConfig } from '../config.ts';

export function writeComposeConfig(config: VisageConfig): void {
  const file = join(config.cache, config.files.compose);
  const render = renderComposeConfig(config);
  writeFileSync(file, render, 'utf-8');
}

function renderComposeConfig(config: VisageConfig): string {
  const doc = new Document();
  const defaults = doc.createNode({
    stop_grace_period: '10s',
    restart: 'on-failure',
    security_opt: ['no-new-privileges:true'],
    cap_drop: ['ALL'],
  });
  const alias = doc.createAlias(defaults, 'default-service');
  const services = Object.fromEntries(
    Object.entries(config.services).map(
      ([
        name,
        { host: _host, upstream: _upstream, client: _client, ...service },
      ]) => [name, { '<<': alias, ...service }] as const,
    ),
  );
  const aliases = config.hosts.filter(
    (host) => host !== 'localhost' && isIP(host) === 0,
  );
  return stringify({
    'x-default-service': defaults,
    networks: Object.fromEntries(
      Object.values(config.services).flatMap((service) =>
        (service.networks ?? []).map((name) => [name, {}]),
      ),
    ),
    secrets: Object.fromEntries(
      Object.values(config.services).flatMap(
        ({ secrets }) =>
          secrets?.map((name) => [name, { environment: name }]) ?? [],
      ),
    ),
    volumes: Object.fromEntries(
      Object.values(config.services)
        .flatMap(({ volumes }) => volumes)
        .flatMap((volume) =>
          volume.type === 'volume' ? [[volume.source, {}]] : [],
        ),
    ),
    services: {
      ...services,
      nginx: {
        ...services.nginx,
        networks: Object.fromEntries(
          [
            ...(services.nginx.networks ?? []),
            ...Object.entries(config.services).flatMap(([name, service]) =>
              service.network_mode === undefined && service.upstream
                ? [name]
                : [],
            ),
          ].map((name) => [name, aliases.length ? { aliases } : {}]),
        ),
      },
    },
  });
}

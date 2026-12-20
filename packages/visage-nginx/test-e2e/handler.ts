import { load } from 'bundles';

export default {
  run(r: NginxHTTPRequest) {
    const bundle = load<{ version(): string }>(r.args.version);
    r.return(200, `${r.variables.pid} ${bundle.version()}`);
  },
};

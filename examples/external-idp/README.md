# External IdP Example

This example connects a public OIDC client to Dex running in a separate Compose
project. From this directory, run `npm run start:idp` before `npm run dev`.
After stopping the app, run `npm run stop:idp` to stop Dex.

```mermaid
flowchart LR
  browser(["Browser"]) --> idp["External IdP (Dex)"]
  subgraph Visage
    NGINX --> Whoami
  end
  browser --> NGINX
  NGINX --> idp
  NGINX ---> Vite
```

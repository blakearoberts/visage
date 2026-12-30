# Standalone Server Example

## System Block Diagram

```mermaid
flowchart LR
  Browser
  NGINX
  Vite
  Dex
  Whoami

  Browser --> NGINX
  NGINX --> Dex
  NGINX --> Vite
  NGINX --> Whoami
```

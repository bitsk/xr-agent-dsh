# xr-agent-dsh

Managed `@deepseek-ai/dsh` `xros` profile and typed Cordis plugins for openKylin XR 1.0 (Project Lumen / 知微 · Cortex).

## Scope & Architecture

- Runs strictly isolated inside `xr-cognitive.slice` (efficiency cores, bounded CPU/memory quota, no raw camera or boot partition access).
- Removes unconstrained `dsh-tool-bash`; communicates with the spatial desktop exclusively through `xr-agxrui-bridge` (A2XRUI / AG-XRUI v0.1) and authenticated local `.ctl` sockets (`xr-app-control.v1`).
- Specification & 6 flagship scenarios: see `../openkylin-xr-1.0-lumen/docs/ag-xrui-and-dsh.md`.

## Planned Plugin Workspace (`packages/`)

1. `@openkylin-xr/dsh-plugin-vultra-scene`
2. `@openkylin-xr/dsh-plugin-aether-theme`
3. `@openkylin-xr/dsh-plugin-synapse`
4. `@openkylin-xr/dsh-plugin-xros-session`
5. `@openkylin-xr/dsh-plugin-xros-doctor`

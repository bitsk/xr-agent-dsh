# xr-agent-dsh

Managed `@deepseek-ai/dsh` `xros` profile and typed Cordis plugins for openKylin XR 1.0 (Project Lumen / 知微 · Cortex).

The xros profile targets DSH `0.2.2-rc.3` and selects
`deepseek-official/deepseek-flash`. Its Cordis tree explicitly lists its core
services and seven XROS tools. The allowlist excludes shell, terminal,
filesystem, web, workflow, arbitrary Cordis tools, and local session
persistence. The bridge executable and Unix socket come from operator-supplied
`XROS_BRIDGE_EXECUTABLE` and `XROS_BRIDGE_SOCKET`. The child process receives
only a fixed bridge mode and socket argument, with an empty environment.

| Plugin | Mounted tools |
| --- | --- |
| `dsh-plugin-vultra-scene` | Reversible window arrangement, passive status card and data-model update |
| `dsh-plugin-aether-theme` | One-transaction official theme and layout changes, plus scene undo |
| `dsh-plugin-xros-session` | Anonymous window handles, focus, pointing candidates and current theme |
| `dsh-plugin-xros-doctor` | Read-only negotiated-display, window-count and focus status |

Model-facing observations exclude window titles, application identifiers,
native surface identifiers, pixel coordinates, raw bridge errors and
credentials. The desktop evaluates every mutation with its real constraints.
Widget updates use the owning connection and require a valid placement from
the active desktop. Disposing the Cordis tree closes that connection.

## Validate the managed profile

Use the shared NVMe host scratch directory and the installed DSH binary.

```sh
node tools/check-profile.mjs "$(command -v dsh)" "$LUMEN_BUILD_ROOT/host"
```

The check prepares a sterile `DSH_HOME` and runs actual config dump, help and
Cordis registration with only the model runner disabled for the last check.
The dump is held in memory. For an isolated real desktop, append the
absolute bridge executable and socket paths. Append `--widgets` as well
when the test desktop has a negotiated view and a real widget slot. Scratch
state is removed at completion.

```sh
node tools/prepare-profile.mjs "$LUMEN_BUILD_ROOT/host/xros-profile"
DSH_HOME="$LUMEN_BUILD_ROOT/host/xros-profile" dsh --profile xros --dump-config
```

The production launcher must own the private profile and its credential
reference. The `credentials` row uses DSH's native provider. Live evaluation
should use that provider directly, a separate disposable workspace, and an
isolated desktop socket. Keep credential paths in the launcher environment.

L5.4 remaining work includes the live Synapse provider, settings and native
application control, capsule HMR, cognitive slice deployment and controlled
`dsh-goal` diagnosis. The Synapse package remains unmounted until its real
provider exists. See the [L5.2 through L5.5 contract](../openkylin-xr-1.0-lumen/docs/ag-xrui-and-dsh.md).

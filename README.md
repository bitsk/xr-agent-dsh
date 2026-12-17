# xr-agent-dsh

Managed `@deepseek-ai/dsh` `xros` profile and typed Cordis plugins for openKylin XR 1.0 (Project Lumen / 知微 · Cortex).

The xros profile is verified with DSH `0.2.2-rc.3`. It defaults to
`deepseek-official/deepseek-flash`. The worker renders the requested model
and one provider plugin into a disposable profile. DeepSeek uses its native
adapter, OpenAI and Anthropic use the bundled pi-ai adapter. Keys stay out
of the profile. All three routes register 22 XROS tools and three native
goal controls. `xros_arrange_pointed` reads the current rays and focus,
validates target counts and requests a reversible layout from the WM.
The allowlist excludes shell, terminal,
filesystem, web, workflow, arbitrary Cordis tools, and local session
persistence. The bridge executable and Unix socket come from operator-supplied
`XROS_BRIDGE_EXECUTABLE` and `XROS_BRIDGE_SOCKET`. The child process receives
only a fixed bridge mode and socket argument, with an empty environment.

| Plugin | Mounted tools |
| --- | --- |
| `dsh-plugin-vultra-scene` | Window arrangement, companion state, passive and interactive cards, action consumption and data-model deltas |
| `dsh-plugin-aether-theme` | Standalone preset switching, combined layout and theme changes, procedural synthesis and scene undo |
| `dsh-plugin-xros-session` | Anonymous focus and ray observations, native status discovery, live capsule switching and protected snapshot requests |
| `dsh-plugin-synapse` | Five-realm census, enrolled session scheduling and request-only physical gate for an opaque provider offer |
| `dsh-plugin-xros-doctor` | Negotiated display and focus diagnosis with read-only recovery advice |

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

## Isolated desktop evaluation

Build the `cognitive_fixture` example in the hyperspace-wm crate, the
`xr-agxrui-bridge`, `xr-system-ui` and `xr-dock` executables into the shared debug target.
The system shell joins an isolated session bus. The fixture uses three real sealed SHM surfaces and a private controller seat.
The XR process receives operator input on inherited stdin. DSH only has its
normal bridge socket. Fullscreen and field-of-view changes advance after
scene observations so the model can see each transition.

```sh
/usr/bin/python3 tools/eval-desktop.py "$LUMEN_BUILD_ROOT" --scenario offline --repeats 1
/usr/bin/python3 tools/eval-desktop.py "$LUMEN_BUILD_ROOT" --scenario multisurface_deixis --repeats 3
```

Use `--help` for the full scenario list. The cloud runner uses DSH's own
credential loader, a private disposable profile and a ten-minute deadline per
trial. It retains only classifications, tool names and event timings. The
headless events expose step start and tool completion. Token TTFT is unavailable.
Latency observations do not affect trial outcomes.

A capsule stores window aliases and an official preset for the lifetime of the
profile. Switching submits a single reversible desktop transaction. The native
status probes disclose only the available application and operation. Snapshot
requests can create a protected prompt and observe the operator's decision.
The Synapse plugin starts its private seqpacket client on its first tool call.
The client uses the local default socket or the operator's absolute
`XROS_SYNAPSE_SOCKET`. The profile relays only fixed realm names, states,
anonymous offer handles and counts. It can request a protected operation.
Physical decisions remain on the WM's separate inherited channel.

Run `python3 tools/eval-synapse.py XR_SYNAPSE NVME_SCRATCH` to check all five
plugins with a real local broker. Add `--cloud` to evaluate the configured
`deepseek-flash` provider against a five-realm inventory and an unissued export
handle. The output records classifications, tool names and elapsed wall time.

The installed 知微 capsule opens from the Dock, the rendered companion or a
half-second hold of the controller Back button. The four intent chips and
text entry submit tasks through the user settings broker. Closing the capsule
detaches the view. Reopening follows the last unfinished turn while the
broker retains it. Use the cancel action to stop the task. Progress and the reply
stay in the capsule. A separate agent card appears only on request.

The starry sky shortcut and explicit commands such as “切换到星野天象” work
offline. They use the same `AG_XRUI_THEME_PRESET` operation as the model's
`xros_set_theme`. No application window, focus or layout change is needed.
The WM decides which presets the active renderer supports.

Hold the microphone to record through PipeWire. Local recognition needs
`pw-record`, `wpctl` and the optional `xr-zhiwei-speech` package with sherpa-onnx
and a quantized Mandarin Paraformer model. The capsule preloads it in a
background thread when opened. Recognition runs on one CPU thread. Up to 15 seconds of mono PCM stay in memory.
Release over the microphone to send the transcript immediately. Releasing
outside or losing capture cancels. A timeout, existing draft or sensitive
command leaves text for review. Missing
speech components leave text and chips available.
`xr-zhiwei --status` reports capability and current listening/working state
without opening a window or recording audio.

By default dictation follows the system microphone. A board integrator can
map a specific processed source to one calibrated physical input channel for
dictation and conversation in `/etc/xr/zhiwei-microphone.json`. Use a JSON object keyed by
the default PipeWire node name. Each entry holds the physical `target`
(an ALSA input node name) and `channel` (`FL` or `FR`). Use this only after
testing the channels separately. This route skips playback echo processing
for dictation, so keep other media quiet. The capsule checks the default
source and mute state before capture and before decoding. Other default
sources continue to use their own routing. No global audio state changes.

### Continuous conversation

With the optional `xr-zhiwei-dialog` package, press 连续对话 and confirm
确认开麦 to submit transcribed phrases automatically. Speech is segmented
locally by Silero VAD. The capsule keeps two exchanges in memory for follow-up
questions, with no audio saved. Close the capsule, press 结束对话 or say
“结束对话” to stop listening. Thirty-five idle seconds, five minutes per session
and a detected worn-to-removed transition also end capture. Sensitive commands
require review, and voice cannot grant a Trusted Gate approval.

The assistant reads replies through a local Piper voice. Interrupt with speech
during conversation or use 停止播报. Speech temporarily pauses the audio stream.
If the user continues speaking, the player stops and a new turn begins.
Echo and unconfirmed fragments resume the paused audio. Short fragments
near playback never start another task. Stop controls remain
local and sensitive requests require manual review. 朗读回复 also works after a text task
without opening the microphone. The private WebRTC echo canceller routes
only the assistant player to its reference sink. If the graph is unavailable
conversation stops. Between replies, recognition uses the same unprocessed audio as dictation.
During playback and its short tail it uses the echo-cancelled signal.
Automatic gain is applied only to detection, with a bounded audio buffer
for the original phrase and its quiet leading syllables.
Homophone corrections apply only to recognized spatial phrases, before the
reviewable draft or the next conversation turn. Keyboard input is unchanged.

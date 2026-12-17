// SPDX-License-Identifier: GPL-3.0-or-later
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    env,
    io::{self, BufRead},
    os::fd::AsFd,
    path::PathBuf,
    sync::mpsc,
    thread,
    time::Duration,
};
use xr_component_ipc::{Client, SeqPacket};
use xr_spatial_kit::{Action, InteractionState, Phase, PointerEvent, Scene, Widget, controls};

const PANEL: &str = "capsule";
const CHIPS: [(&str, &str); 4] = [
    ("切换星野天象", "weather-clear-night"),
    ("并排整理窗口", "view-dual-symbolic"),
    ("环境调节面板", "preferences-system"),
    ("系统状态自检", "ukui-xr-status-settings"),
];
use xr_spatial_kit::page::{self, Reader, wrap as lines};

fn route(reading: bool) -> xr_component_ipc::PanelRoute {
    use xr_component_ipc::{PanelLayer, PanelRoute};
    PanelRoute::new(
        PanelLayer::Task,
        if reading { &["reply"] } else { &[] },
        false,
    )
}

fn model(state: &Value, reader: Option<&Reader>, pulse: bool) -> Scene {
    let logical = [640., 360.];
    let size = [0.79, 0.444375];
    let mut s = Scene::new(
        logical,
        size,
        [0., 1.45, -controls::DISTANCE_M],
        "world_locked",
    );
    controls::panel(
        &mut s,
        Widget::horizon_panel(PANEL, logical, size, 0., -3., controls::DISTANCE_M),
        "zhiwei",
        "background",
        route(reader.is_some()),
    );
    if let Some(reader) = reader {
        let page = page::Page::new(logical);
        page.header(
            &mut s,
            PANEL,
            ("reply-back", "reply-back"),
            ("title", "知微 · 回复"),
            350.,
        );
        // A long reply must not hide the active microphone or speech stop controls.
        for (active, id, x, text) in [
            (state["conversation"] == true, "dialog", 266., "结束对话"),
            (state["speaking"] == true, "read", 412., "停止播报"),
        ] {
            if active {
                s.push(
                    Widget::button(id, [x, 16., 136., 56.], text, id, "dock.pill-on").parent(PANEL),
                );
            }
        }
        controls::icon_button(
            &mut s,
            PANEL,
            "close",
            [560., 16., 56., 56.],
            "ukui-xr-close",
            "close",
            true,
        );
        reader.draw(&mut s, PANEL, page, "reply", "line");
        return s;
    }
    s.push(
        Widget::icon(
            "crystal",
            [24., 15., 36., 36.],
            "xr-zhiwei-crystal-symbolic",
            "tile.surface",
        )
        .parent(PANEL),
    );
    s.push(Widget::text("title", [67., 8., 60., 52.], "知微", "text.primary").parent(PANEL));
    let listening = state["listening"] == true;
    let busy = state["working"] == true;
    let dialog = state["conversation"] == true;
    let speaking = state["speaking"] == true;
    let status = if listening && !dialog {
        "聆听中"
    } else {
        state["label"].as_str().unwrap_or("待命中")
    };
    s.push(
        Widget::card(
            "status",
            [126., 15., 122., 38.],
            if busy { "dock.pill-on" } else { "dock.pill" },
        )
        .parent(PANEL),
    );
    s.push(
        Widget::text("status-text", [0., 0., 122., 38.], status, "label.center").parent("status"),
    );
    let clean = state["entry"].as_str().is_none_or(str::is_empty)
        && state["preedit"].as_str().is_none_or(str::is_empty);
    if state["dialog_available"] == true {
        let label = if dialog {
            "结束对话"
        } else if state["confirming"] == true {
            "确认开麦"
        } else {
            "连续对话"
        };
        s.push(
            Widget::button(
                "dialog",
                [256., 7., 142., 52.],
                label,
                "dialog",
                if dialog || state["confirming"] == true {
                    "button.primary"
                } else {
                    "dock.pill"
                },
            )
            .enabled(dialog || (!busy && clean))
            .parent(PANEL),
        );
    }
    if speaking || state["readable"] == true {
        s.push(
            Widget::button(
                "read",
                [406., 7., 150., 52.],
                if speaking {
                    "停止播报"
                } else {
                    "朗读回复"
                },
                "read",
                "dock.pill",
            )
            .enabled(!busy || speaking)
            .parent(PANEL),
        );
    }
    controls::icon_button(
        &mut s,
        PANEL,
        "close",
        [564., 8., 52., 52.],
        "ukui-xr-close",
        "close",
        true,
    );
    let reply = lines(state["summary"].as_str().unwrap_or(""), 48);
    s.push(Widget::card("reply", [24., 66., 592., 76.], "tile.surface").parent(PANEL));
    for (i, text) in reply.iter().take(2).enumerate() {
        s.push(
            Widget::text(
                &format!("line-{i}"),
                [16., 5. + i as f32 * 27., 508., 27.],
                text,
                "text.primary",
            )
            .parent("reply"),
        );
    }
    if reply.len() > 2 {
        controls::icon_button(
            &mut s,
            "reply",
            "more",
            [536., 5., 52., 52.],
            "go-next-symbolic",
            "more",
            true,
        );
    }
    let stage = state["stage"].as_u64().unwrap_or(0).min(3);
    if stage > 0 {
        s.push(Widget::card("progress-track", [16., 65., 560., 5.], "dock.pill").parent("reply"));
        s.push(
            Widget::card(
                "progress-fill",
                [0., 0., 560. * stage as f32 / 3., 5.],
                "button.primary",
            )
            .parent("progress-track"),
        );
    }
    for (i, (name, icon)) in CHIPS.iter().enumerate() {
        let id = format!("chip-{i}");
        s.push(
            Widget::button(
                &id,
                [
                    24. + (i % 2) as f32 * 302.,
                    150. + (i / 2) as f32 * 60.,
                    290.,
                    52.,
                ],
                name,
                &format!("chip:{i}"),
                "dock.pill",
            )
            .with_icon(icon)
            .enabled(!busy && !dialog)
            .parent(PANEL),
        );
    }
    s.push(Widget::card("input-tray", [24., 280., 592., 60.], "dock.volume-track").parent(PANEL));
    if listening {
        s.push(
            Widget::card(
                "voice-ring",
                [0., 0., 60., 60.],
                if pulse {
                    "cover.selected"
                } else {
                    "tile.active"
                },
            )
            .parent("input-tray"),
        );
    }
    controls::icon_button(
        &mut s,
        "input-tray",
        "voice",
        [4., 4., 52., 52.],
        "audio-input-microphone-symbolic",
        if state["speech"] == true {
            "voice"
        } else {
            "entry"
        },
        !dialog && (!busy || listening),
    );
    s.push(
        Widget::button("entry", [64., 4., 462., 52.], "", "entry", "dock.pill")
            .enabled(!busy && !dialog)
            .parent("input-tray"),
    );
    let draft = format!(
        "{}{}",
        state["entry"].as_str().unwrap_or(""),
        state["preedit"].as_str().unwrap_or("")
    );
    let parts = lines(&draft, 51);
    let text = if dialog {
        if speaking {
            "开麦中 · 直接说话可打断"
        } else {
            "开麦中 · 停顿后自动发送文字"
        }
    } else if draft.is_empty() {
        if state["speech"] == true {
            "按住说话，松开发送 · 点此打字"
        } else {
            "输入空间指令 · 离线语音未安装"
        }
    } else {
        parts.last().map(String::as_str).unwrap_or("")
    };
    s.push(Widget::text("draft", [16., 0., 436., 52.], text, "taskbar.tile-title").parent("entry"));
    controls::icon_button(
        &mut s,
        "input-tray",
        "send",
        [536., 4., 52., 52.],
        if state["cancellable"] == true {
            "ukui-xr-close"
        } else {
            "mail-send-symbolic"
        },
        if state["cancellable"] == true {
            "cancel"
        } else {
            "send"
        },
        state["cancellable"] == true || !dialog && !busy && !draft.trim().is_empty(),
    );
    s
}

enum Event {
    State(Value),
    Desktop(Value),
    End,
}
fn main() -> Result<()> {
    let socket = PathBuf::from(env::var_os("XDG_RUNTIME_DIR").context("missing runtime")?)
        .join("xr-desktop/shell.sock");
    let mut client = Client::connect_capabilities(
        &socket,
        "xr-zhiwei",
        xr_protocols::Role::SpatialApplet,
        &[
            "core.v1",
            "input.v1",
            "scene.v1",
            "scene.horizon-spawn.v1",
            "scene.spatial-policy.v1",
            "scene.spherical-placement.v1",
        ],
        &[],
    )?;
    let reader = SeqPacket::from_connected_fd(client.as_fd().try_clone_to_owned()?)?;
    let (tx, rx) = mpsc::channel::<Result<Event>>();
    let incoming = tx.clone();
    thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let event = (|| Ok(Event::State(serde_json::from_str(&line?)?)))();
            if incoming.send(event).is_err() {
                return;
            }
        }
        drop(incoming.send(Ok(Event::End)));
    });
    thread::spawn(move || {
        loop {
            let packet = (|| {
                let p = reader.recv(-1)?.context("WM closed")?;
                ensure!(p.fds.is_empty(), "unexpected descriptors");
                Ok(Event::Desktop(p.message))
            })();
            let failed = packet.is_err();
            if tx.send(packet).is_err() || failed {
                break;
            }
        }
    });
    let mut state = Value::Null;
    let mut revision = 0u64;
    let (mut dirty, mut pending, mut pulse) = (false, false, false);
    let mut reader: Option<Reader> = None;
    let mut accepted = BTreeMap::new();
    let mut widgets = BTreeMap::<String, Widget>::new();
    let mut pressed = BTreeMap::<String, InteractionState>::new();
    loop {
        if dirty && !pending {
            let scene = model(&state, reader.as_ref(), pulse);
            let (ops, next) = scene.delta(&accepted);
            if !ops.is_empty() {
                client.send("SceneTransaction",json!({"base_revision":revision.to_string(),"revision":(revision+1).to_string(),"operations":ops}),&[])?;
                pending = true;
                accepted = next;
            }
            widgets = scene
                .widgets
                .into_iter()
                .map(|w| (w.id.clone(), w))
                .collect();
            dirty = false;
        }
        let event = if state["listening"] == true {
            match rx.recv_timeout(Duration::from_millis(320)) {
                Ok(v) => v?,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    pulse = !pulse;
                    dirty = true;
                    continue;
                }
                Err(e) => return Err(e.into()),
            }
        } else {
            rx.recv()??
        };
        match event {
            Event::End => break,
            Event::State(fresh) => {
                if state["summary"] != fresh["summary"] {
                    reader = None;
                }
                state = fresh;
                dirty = true;
            }
            Event::Desktop(msg) => {
                let p = &msg["payload"];
                match msg["type"].as_str() {
                    Some("SceneApplied") => {
                        revision = p["revision"].as_str().context("revision")?.parse()?;
                        pending = false;
                    }
                    Some("Error" | "SceneRejected") => bail!("capsule scene rejected: {p}"),
                    Some("ComponentCommand")
                        if p["panel"] == "zhiwei" && route(reader.is_some()).accepts(p) =>
                    {
                        match p["intent"].as_str() {
                            Some("back") if reader.is_some() => {
                                reader = None;
                                pressed.clear();
                                dirty = true;
                            }
                            Some("hide") => break,
                            _ => {}
                        }
                    }
                    Some("SessionEnding") => break,
                    Some("Cancel") => {
                        if pressed.remove("voice").is_some_and(|s| s.pressed) {
                            println!("{}", json!({"action":"voice-cancel"}));
                        }
                        pressed.clear();
                    }
                    Some("InputEvent") => {
                        let phase = p["phase"].as_str().context("phase")?;
                        if phase == "keyboard" {
                            let mut command = p.clone();
                            command["action"] = json!("keyboard");
                            println!("{command}");
                            continue;
                        }
                        let Some(w) = p["target_node_id"]
                            .as_str()
                            .and_then(|id| widgets.get_mut(id))
                        else {
                            continue;
                        };
                        let phase = match phase {
                            "press" => Phase::Press,
                            "drag" => Phase::Drag,
                            "release" => Phase::Release,
                            _ => continue,
                        };
                        let event = PointerEvent {
                            phase,
                            local: [
                                p["local_x"].as_f64().context("x")? as f32,
                                p["local_y"].as_f64().context("y")? as f32,
                            ],
                            interaction_id: p["interaction_id"]
                                .as_str()
                                .context("capture")?
                                .to_owned(),
                        };
                        let interaction = pressed.entry(w.id.clone()).or_default();
                        let was = interaction.pressed;
                        let action = interaction.apply(w, &event);
                        if w.action_id == "voice" {
                            if was != interaction.pressed {
                                let command = if interaction.pressed {
                                    "voice-start"
                                } else if matches!(action, Some(Action::Activated(_))) {
                                    "voice-stop"
                                } else {
                                    "voice-cancel"
                                };
                                println!("{}", json!({"action":command}));
                            }
                        } else if let Some(Action::ValueChanged { action_id, value }) = action {
                            if let Some(view) = &mut reader {
                                dirty |= view.scroll(&action_id, Some(value));
                            }
                        } else if let Some(Action::Activated(action)) = action {
                            match action.as_str() {
                                "close" => break,
                                "more" => {
                                    let summary = state["summary"].as_str().unwrap_or("");
                                    reader = Some(Reader::new(summary, 50, 5));
                                    dirty = true;
                                }
                                "reply-back" => {
                                    reader = None;
                                    dirty = true;
                                }
                                page::NEXT | page::PREV => {
                                    if let Some(view) = &mut reader {
                                        dirty |= view.scroll(&action, None);
                                    }
                                }
                                _ => println!("{}", json!({"action":action})),
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    if pressed.get("voice").is_some_and(|s| s.pressed) {
        println!("{}", json!({"action":"voice-cancel"}));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dialog_keeps_stop_controls_while_listening() {
        let state = json!({"conversation":true,"speaking":true,"listening":true,
                           "speech":true,"dialog_available":true,"entry":"draft"});
        let scene = model(&state, None, false);
        let get = |id: &str| scene.widgets.iter().find(|w| w.id == id).unwrap();
        for id in ["entry", "voice", "send", "chip-0"] {
            assert!(!get(id).enabled);
        }
        assert!(get("dialog").enabled && get("read").enabled);
        assert_eq!(get("dialog").text, "结束对话");
        assert_eq!(get("read").text, "停止播报");
    }

    #[test]
    fn capsule_uses_readable_pages_and_captured_actions() {
        let ready = json!({"summary":"晴".repeat(200)+"终","entry":"测试","speech":false});
        let first = model(&ready, None, false);
        let get = |id: &str| first.widgets.iter().find(|w| w.id == id).unwrap();
        assert_eq!(get("background").rect, [0., 0., 640., 360.]);
        assert_eq!(get("input-tray").rect[3], 60.);
        assert!(get("send").enabled);
        assert_eq!(get("more").action_id, "more");
        assert_eq!(get("line-0").text.chars().count(), 24);
        let mut reader = Reader::new(ready["summary"].as_str().unwrap(), 50, 5);
        let next = model(&ready, Some(&reader), false);
        assert!(!route(false).accepts(&json!({"route":route(true)})));
        assert!(!route(true).accepts(&json!({"route":route(false)})));
        assert_eq!(route(true).path, ["reply"]);
        assert!(
            next.widgets
                .iter()
                .any(|w| w.action_id == "reply-back" && w.rect[0] == 24.)
        );
        assert!(!next.widgets.iter().any(|w| w.action_id == "more"));
        assert!(reader.scroll(page::SEEK, Some(900.)));
        let end = model(&ready, Some(&reader), false);
        assert_eq!(
            end.widgets.iter().find(|w| w.id == "line-4").unwrap().text,
            "终"
        );
        let talking = model(
            &json!({"conversation":true,"speaking":true}),
            Some(&reader),
            false,
        );
        for id in ["dialog", "read"] {
            assert!(talking.widgets.iter().any(|w| w.id == id && w.enabled));
        }
        let active = model(&json!({"working":true,"listening":true}), None, true);
        assert!(
            active
                .widgets
                .iter()
                .find(|w| w.id == "voice")
                .unwrap()
                .enabled
        );
        assert!(
            !active
                .widgets
                .iter()
                .find(|w| w.id == "chip-0")
                .unwrap()
                .enabled
        );
    }
}

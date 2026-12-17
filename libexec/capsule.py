#!/usr/bin/python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""The headset's on-demand command capsule. Speech is transcribed locally."""
import array
from concurrent.futures import Future
import fcntl
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
from gi.repository import GLib, Gio
import voice

MODEL = Path('/usr/share/xr-zhiwei-speech')
CHIPS = (
    ('星野夜间阅读', '切换星野天象，将我的阅读窗口调整到舒适位置。'),
    ('并排整理窗口', '观察当前工作区，将两个应用窗口并排整理。'),
    ('环境调节面板', '用 A2XRUI 打开阅读环境调节面板。'),
    ('系统状态自检', '运行空间桌面状态自检，用中文简短报告。'),
)
READY = '我在。点选一项，或输入你的空间指令。'
NO_ASR = '此设备未安装离线中文语音识别，可直接输入文字或点选上方指令。'


def runtime():
    return Path(os.environ['XDG_RUNTIME_DIR'])


def can_listen():
    return ((MODEL / 'model.int8.onnx').is_file() and (MODEL / 'tokens.txt').is_file()
            and importlib.util.find_spec('sherpa_onnx') is not None
            and all(shutil.which(cmd) for cmd in ('pw-record', 'wpctl')))


def microphone():
    """Select a calibrated physical channel only for its configured default source."""
    default = voice.default_node('@DEFAULT_AUDIO_SOURCE@')
    volume = subprocess.check_output(['wpctl', 'get-volume', '@DEFAULT_AUDIO_SOURCE@'],
                                     env=dict(os.environ, LC_ALL='C'), text=True, timeout=1)
    if '[MUTED]' in volume:
        raise PermissionError('default microphone muted')
    try:
        routes = json.loads(Path('/etc/xr/zhiwei-microphone.json').read_text())
    except FileNotFoundError:
        routes = {}
    route = routes.get(default)
    if route is None:
        return [], default
    target, channel = route['target'], route['channel']
    if not target.startswith('alsa_input.') or channel not in ('FL', 'FR'):
        raise ValueError('invalid physical capture route')
    return ['--target', target, '--channel-map=' + channel,
            '--properties', '{ node.dont-fallback = true node.dont-reconnect = true }'], default


def load_recognizer(model):
    try:
        import sherpa_onnx
        model.set_result(sherpa_onnx.OfflineRecognizer.from_paraformer(
            paraformer=str(MODEL / 'model.int8.onnx'), tokens=str(MODEL / 'tokens.txt'),
            num_threads=1, provider='cpu'))
    except (ImportError, OSError, RuntimeError, ValueError, TypeError, AttributeError) as error:
        model.set_exception(error)


def current_status():
    state = {'listening': False, 'working': False, 'asr_available': can_listen()}
    try:
        with (runtime() / 'xr-zhiwei.lock').open() as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                saved = json.loads((runtime() / 'xr-zhiwei.json').read_text())
                for key in ('listening', 'working', 'conversation', 'speaking'):
                    state[key] = saved.get(key) is True
    except (OSError, ValueError, KeyError):
        pass
    return state


def task_request(**value):
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as peer:
        peer.settimeout(35)
        peer.connect(str(runtime() / 'xr-settings/control.sock'))
        peer.sendall(json.dumps(dict(action='zhiwei_task', value=value), ensure_ascii=False).encode())
        reply = json.loads(peer.recv(65536))
        if reply.get('ok') is not True:
            raise ValueError('task unavailable')
        return reply['result']


def play_cue():
    if not shutil.which('pw-play'):
        return
    samples = [int(1000 * math.sin(2 * math.pi * 660 * i / 24000)
                   * math.sin(math.pi * i / 1680) ** 2) for i in range(1680)]
    try:
        subprocess.run(['pw-play', '--raw', '--rate=24000', '--channels=1', '--format=s16', '-'],
                       input=struct.pack('<1680h', *samples), timeout=3,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    except (subprocess.TimeoutExpired, OSError):
        pass


class Aura:
    """The A2XRUI peer owns both its card lifetime and its working gauge."""
    def __init__(self):
        self.peer = None
        self.stage = None

    def close(self):
        if self.peer is not None:
            try:
                self.peer.stdin.close()
            except BrokenPipeError:
                pass
            self.peer.terminate()
            self.peer.wait()
            self.peer = None
        self.stage = None

    @staticmethod
    def observe(pipe):
        with pipe:
            for line in pipe:
                try:
                    applied = json.loads(line).get('applied') is True
                except (ValueError, AttributeError):
                    applied = False
                print('ZHIWEI_AURA applied=' + str(applied).lower(), file=sys.stderr, flush=True)

    def show(self, text, stage):
        try:
            if self.peer is None or self.peer.poll() is not None or stage is None or self.stage is None:
                self.close()
                self.peer = subprocess.Popen(['/usr/bin/xr-agxrui-bridge', 'agent'],
                                             stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                             stderr=subprocess.DEVNULL)
                threading.Thread(target=self.observe, args=(self.peer.stdout,), daemon=True).start()
                widgets = [{'kind': 'status_chip', 'binding': 'text'}]
                model = {'text': text[:55]}
                if stage is not None:
                    widgets.append({'kind': 'metric_gauge', 'label': '执行进度', 'binding': 'stage',
                                    'min': 0, 'max': 3})
                    model['stage'] = stage
                msg = {'type': 'AG_XRUI_SURFACE_UPSERT', 'payload': {'surface_id': 'zhiwei-status',
                       'material': 'lumen.mist_card', 'size_preset': 'glance_card',
                       'anchor': {'kind': 'avatar_aura'}, 'ttl_ms': 120000 if stage is not None else 8000,
                       'container': 'spatial_toast', 'widgets': widgets, 'data_model': model}}
            else:
                patch = [{'op': 'replace', 'path': '/data_model/text', 'value': text[:55]}]
                if stage is not None:
                    patch.append({'op': 'replace', 'path': '/data_model/stage', 'value': stage})
                msg = {'type': 'AG_XRUI_DATA_MODEL_DELTA', 'payload': {'surface_id': 'zhiwei-status', 'patch': patch}}
            self.peer.stdin.write(json.dumps(msg, ensure_ascii=False).encode() + b'\n')
            self.peer.stdin.flush()
            self.stage = stage
        except (OSError, ValueError):
            self.close()


class Capsule:
    def __init__(self):
        self.loop = GLib.MainLoop()
        self.aura = Aura()
        self.busy = self.closed = False
        self.task_id = self.recorder = self.record_timer = self.voice_model = None
        self.entry = self.preedit = ''
        self.shift = self.control = False
        self.ime = None
        self.summary = READY
        self.stage = 0
        self.label = '待命中'
        self.speech = can_listen()
        self.playback = self.dialog = self.confirm = self.turn = None
        self.answer = ''
        self.conversation_available = self.speech and voice.can_converse()
        self.tts = voice.can_speak()
        self.discard_voice = False

    def publish(self):
        if self.closed:
            return
        if self.summary.startswith('核对后发送 · '):
            self.summary = ('核对后发送 · ' + self.entry) if self.entry else READY
        state = dict(listening=self.recorder is not None or bool(self.dialog and self.dialog.listening),
                     working=self.busy, conversation=bool(self.dialog), speaking=bool(self.playback))
        tmp = runtime() / 'xr-zhiwei.new'
        tmp.write_text(json.dumps(state))
        tmp.replace(runtime() / 'xr-zhiwei.json')
        print(json.dumps(dict(**state, speech=self.speech, dialog_available=self.conversation_available,
              confirming=bool(self.confirm), readable=self.tts and bool(self.answer), entry=self.entry, preedit=self.preedit,
              summary=self.summary, stage=self.stage, label=self.label, cancellable=bool(self.task_id)),ensure_ascii=False),
              file=self.view.stdin, flush=True)

    def status(self):
        self.publish()

    def message(self, text, stage):
        if not self.closed:
            self.summary = text
            self.stage = 3 if stage is None else stage
            self.aura.show(text, stage)
            self.publish()
        return False

    def input_route(self):
        try:
            return microphone()
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, AttributeError, KeyError):
            return None

    def talk(self):
        if self.dialog:
            self.end_dialog('连续对话已结束。')
            return
        if self.busy or self.entry or self.preedit or not self.speech or not voice.can_converse():
            return
        if not self.confirm:
            self.stop_playback()
            self.confirm = GLib.timeout_add_seconds(10, self.dismiss)
            self.previous = self.summary
            self.message('将持续开麦，停顿后自动发送文字给当前模型并朗读回复。再次点按确认，静默 35 秒自动结束。', None)
            return
        self.dismiss()
        route = self.input_route()
        if route is None:
            self.message('请检查系统麦克风与静音设置。', None)
            return
        self.prepare_voice()
        self.dialog = voice.Conversation(self)
        self.label = '准备中'
        self.message('正在准备离线语音和回声消除…', 1)
        self.dialog.start(route)

    def dismiss(self):
        if self.confirm:
            GLib.source_remove(self.confirm)
            self.confirm = None
            self.message(self.previous, None)
        return False

    def end_dialog(self, reason):
        if self.dialog:
            self.dialog.stop()
            self.dialog = None
        self.stop_playback()
        self.label = '执行中' if self.busy else '待命中'
        self.message(reason, None)

    def voice_event(self, dialog, event, words):
        if self.closed or dialog is not self.dialog:
            return False
        ended = {
            'error': '连续语音服务不可用，请检查麦克风、音频服务和模型。',
            'muted': '输入源已更改或静音，已关闭对话。',
            'removed': '已摘下头显，连续对话已结束。',
            'timeout': '连续对话已超时，麦克风已关闭。',
            'too_long': '单次语音过长，已停止对话，请分段说话。',
        }
        if event in ended:
            self.end_dialog(ended[event])
        elif event == 'ready' and self.resume_playback():
            return False
        elif event == 'ready' and not self.busy:
            self.label = '连续聆听'
            self.message('请说话，停顿后自动发送。说“结束对话”即可关麦。', None)
        elif event == 'onset':
            if self.playback:
                self.playback.paused.set()
                dialog.tail_until = time.monotonic() + .4
                dialog.echo_until = time.monotonic() + 2
                dialog.speaking = False
            self.label = '正在听'
            self.publish()
        elif event == 'decoding':
            self.label = '本机识别'
            self.publish()
        elif event in ('words', 'brief'):
            command = words.strip(' ，。！？.!?')
            if command in ('结束', '关麦', '结束对话', '退出对话', '关闭麦克风', '停止对话', '结束连续对话', '停止聆听'):
                self.end_dialog('连续对话已结束。')
            elif command in ('停止', '停一下', '请停一下', '停止播放', '停止朗读', '停止播报', '别说了'):
                self.stop_playback()
                dialog.pending = ''
                self.label = '连续聆听'
                self.message('已停播。继续说话，或说“结束对话”。', None)
            elif voice.needs_review(command):
                self.end_dialog('此操作需要核对。已关麦，请检查草稿后手动发送。')
                self.entry = words
                self.publish()
            elif event == 'brief':
                if not self.resume_playback():
                    self.label = '连续聆听'
                    self.message('插话不清晰，未发送。请再说一次。', None)
            elif self.busy:
                dialog.pending = words
                self.label = '等待下一轮'
                self.publish()
            else:
                self.stop_playback()
                self.send(words)
        return False

    def resume_playback(self):
        if not self.playback or not self.playback.paused.is_set():
            return False
        self.dialog.speaking = True
        self.playback.paused.clear()
        self.label = '播报中'
        self.publish()
        return True

    def stop_playback(self):
        if self.playback:
            self.playback.stop()
            self.playback = None
            if self.dialog:
                self.dialog.tail_until = time.monotonic() + 1.
                self.dialog.echo_until = time.monotonic() + 2
                self.dialog.speaking = False
                self.dialog.activity = time.monotonic()
            self.label = '连续聆听' if self.dialog else '待命中'
            self.publish()

    def spoken(self, playback, ok):
        if playback is self.playback and not self.closed:
            self.stop_playback()
            if not ok:
                self.label = '播报失败'
                self.publish()
        return False

    def speak(self):
        if not self.answer or self.busy or self.closed or not voice.can_speak():
            return
        self.stop_playback()
        if self.dialog:
            self.dialog.speaking = True
            self.dialog.reply = self.answer
        self.playback = voice.Playback(self.answer, self.dialog.sink if self.dialog else None, self.spoken)
        self.label = '播报中'
        self.publish()
        self.playback.start()

    def finish(self, text, ok):
        self.busy = False
        self.task_id = None
        self.answer = text if ok else ''
        turn, self.turn = self.turn, None
        if self.dialog and self.dialog is turn:
            turn.activity = time.monotonic()
            if not ok:
                self.end_dialog(text + ' 连续对话已关闭。')
                return False
            turn.history.append({'user': turn.prompt[:220], 'assistant': text[:300]})
            turn.history = turn.history[-2:]
            if turn.pending:
                pending, turn.pending = turn.pending, ''
                self.send(pending)
                return False
            self.message(text, None)
            self.speak()
            return False
        self.label = '已完成' if ok else '指令未完成'
        self.message(text, None)
        return False

    def send(self, prompt):
        prompt = prompt.strip()
        if not prompt or len(prompt.encode()) > 6000 or self.busy or self.closed:
            return
        self.stop_playback()
        self.answer = ''
        self.turn = self.dialog
        self.entry = self.preedit = ''
        if self.ime:
            self.ime.call_sync('Reset',None,0,1500,None)
        self.busy = True
        self.label = '执行中'
        self.message('正在执行 · ' + prompt[:42], 1)
        if self.turn:
            self.turn.prompt = prompt
            prompt = voice.conversation_prompt(self.turn, prompt)
        self.follow(prompt)

    def follow(self, prompt=None):
        marker = runtime() / 'xr-zhiwei-task'
        def progress(msg):
            self.label = '执行中'
            return self.message(msg, 2)
        def worker():
            try:
                if prompt is None:
                    task = task_request(op='read', id=marker.read_text())
                else:
                    task = task_request(op='start', prompt=prompt)
                    marker.write_text(task['id'])
                self.task_id = task['id']
                previous = None
                while task['status'] == 'running':
                    if self.closed:
                        return
                    events = task['events']
                    if events != previous:
                        previous = events
                        using_tool = events and events[-1]['type'] == 'tool_call'
                        GLib.idle_add(progress, '正在调用空间工具…' if using_tool else '正在处理任务…')
                    time.sleep(.3)
                    task = task_request(op='read', id=self.task_id)
                if self.closed:
                    return
                marker.unlink(missing_ok=True)
                ok = task['status'] == 'completed'
                result = (' '.join(task['text'].split())[:500] if ok else
                          '任务已取消。' if task['status'] == 'cancelled' else
                          '任务未完成，请检查知微设置中的模型、密钥和网络。')
            except (ValueError, OSError, TypeError, KeyError):
                if prompt is None:
                    marker.unlink(missing_ok=True)
                result, ok = '无法读取知微任务，请检查会话服务。', False
            GLib.idle_add(self.finish, result, ok)
        threading.Thread(target=worker, daemon=True).start()

    def focus_input(self):
        if self.ime is None:
            try:
                bus=Gio.bus_get_sync(Gio.BusType.SESSION,None)
                owner='org.fcitx.Fcitx5'
                path=bus.call_sync(owner,'/org/freedesktop/portal/inputmethod','org.fcitx.Fcitx.InputMethod1',
                    'CreateInputContext',GLib.Variant('(a(ss))',([('program','xr-zhiwei')],)),
                    None,0,1500,None).unpack()[0]
                self.ime=Gio.DBusProxy.new_sync(bus,0,None,owner,path,'org.fcitx.Fcitx.InputContext1',None)
                self.ime.connect('g-signal',self.ime_signal)
                self.ime.call_sync('SetCapability',GLib.Variant('(t)',(1<<1,)),0,1500,None)
            except GLib.Error as error:
                self.ime=None
                self.summary='中文预编辑暂不可用，可输入英文或选择快捷指令。'
                print('fcitx:',error.message,file=sys.stderr)
        if self.ime:
            self.ime.call_sync('FocusIn',None,0,1500,None)
        self.publish()

    def ime_signal(self,proxy,sender,signal,args):
        if self.dialog:
            return
        values=args.unpack()
        if signal=='CommitString':
            self.entry=(self.entry+values[0])[:1500]
            self.preedit=''
        elif signal=='UpdateFormattedPreedit':
            self.preedit=''.join(s for s,_ in values[0])
        else:
            return
        self.publish()

    def key(self,event):
        if self.busy:
            return
        if event['kind']=='text':
            self.entry=(self.entry+event['text'])[:1500]
            self.publish()
            return
        code,down=event['keycode'],event['pressed']
        if code in (42,54):
            self.shift=down
            return
        if code==29:
            self.control=down
            return
        rows=((2,'1234567890-=','!@#$%^&*()_+'),(16,'qwertyuiop[]','QWERTYUIOP{}'),
              (30,"asdfghjkl;'",'ASDFGHJKL:"'),(44,'zxcvbnm,./','ZXCVBNM<>?'))
        char=next((row[self.shift+1][code-row[0]] for row in rows if row[0]<=code<row[0]+len(row[1])), '')
        char={57:' ',43:'|' if self.shift else chr(92),41:'~' if self.shift else chr(96)}.get(code,char)
        sym=ord(char) if char else {14:0xff08,28:0xff0d}.get(code,0)
        if not sym:
            return
        if self.ime and self.ime.call_sync('ProcessKeyEvent',GLib.Variant('(uuubu)',
                (sym,code+8,int(self.shift)|int(self.control)*4,not down,0)),0,1500,None).unpack()[0]:
            return
        if not down or self.control:
            return
        if code==14:
            self.entry=self.entry[:-1]
        elif code==28:
            self.send(self.entry)
        else:
            self.entry=(self.entry+char)[:1500]
        self.publish()

    def action(self,event):
        action=event['action']
        if action == 'dialog':
            self.talk()
            return False
        if self.confirm:
            self.dismiss()
        if action == 'read':
            if self.playback:
                self.stop_playback()
            else:
                self.speak()
            return False
        if action == 'voice-start':
            self.stop_playback()
        if self.dialog and action != 'cancel':
            return False
        if action=='entry':
            self.focus_input()
        elif action=='keyboard':
            self.key(event)
        elif action=='cancel' and self.task_id:
            task_id = self.task_id
            def cancel():
                try:
                    task_request(op='cancel', id=task_id)
                except (OSError, ValueError):
                    GLib.idle_add(self.message, '取消请求未获确认。', None)
            threading.Thread(target=cancel, daemon=True).start()
        elif action=='send':
            self.send(self.entry)
        elif action.startswith('chip:'):
            self.send(CHIPS[int(action[5:])][1])
        elif action=='voice-start':
            self.record_start()
        elif action=='voice-cancel':
            self.discard_voice = True
            self.record_stop()
        elif action=='voice-stop':
            self.record_stop()
        return False

    def prepare_voice(self):
        if self.speech and self.voice_model is None:
            self.voice_model = Future()
            threading.Thread(target=load_recognizer, args=(self.voice_model,), daemon=True).start()

    def record_start(self, *_):
        if self.busy or self.recorder:
            return
        if not self.speech:
            self.message(NO_ASR, None)
            return
        try:
            self.prepare_voice()
            selection = microphone()
            route, default = selection
            if not route:
                route = ['--target', default, '--properties',
                         '{ node.dont-fallback = true node.dont-reconnect = true }']
            proc = subprocess.Popen(['pw-record', *route, '--raw', '--rate=16000', '--channels=1', '--format=s16', '-'],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except PermissionError:
            self.message('麦克风已静音，请检查系统输入。', None)
            return
        except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
            self.message('请检查麦克风与录音通道。', None)
            return
        self.discard_voice = False
        self.recorder = proc
        self.status()
        self.message('正在听，松开结束。', 1)
        self.record_timer = GLib.timeout_add_seconds(15, self.record_timeout)

        def recognize():
            try:
                # Bound PCM even if the main loop timer fires late.
                with proc.stdout:
                    pcm = proc.stdout.read(16_000 * 2 * 15)
                if proc.poll() is None:
                    proc.terminate()
                proc.wait()
                if self.discard_voice or self.closed or not pcm:
                    GLib.idle_add(self.recognized, '')
                    return
                if self.input_route() != selection:
                    GLib.idle_add(self.recognized, '')
                    return
                # Prewarm on capsule open. Never wait for the model on the UI thread.
                model = self.voice_model.result(timeout=30)
                if self.discard_voice or self.closed:
                    GLib.idle_add(self.recognized, '')
                    return
                words = voice.transcribe(model, [v / 32768 for v in array.array('h', pcm)])
            except (ImportError, OSError, RuntimeError, ValueError, TypeError, AttributeError) as error:
                print('ZHIWEI_ASR failure=' + type(error).__name__, file=sys.stderr)
                GLib.idle_add(self.voice_unavailable)
                return
            GLib.idle_add(self.recognized, words)
        self.busy = True
        self.status()
        threading.Thread(target=recognize, daemon=True).start()

    def voice_unavailable(self):
        if not self.closed:
            self.record_stop()
            self.speech = self.busy = False
            self.message('离线语音模型加载失败，请使用文字。', None)
        return False

    def record_timeout(self):
        self.record_timer = None
        self.record_stop()
        return False

    def record_stop(self):
        if self.record_timer:
            GLib.source_remove(self.record_timer)
            self.record_timer = None
        if self.recorder:
            self.recorder.terminate()
            self.recorder = None
            if not self.closed:
                self.status()
                self.message('正在本机识别…', 2)

    def recognized(self, words):
        if not self.closed:
            self.record_stop()
            self.busy = False
            self.label = '待命中'
            if self.discard_voice:
                self.message('已取消录音。', None)
            elif words:
                draft = self.entry + words
                if len(draft) > 1500 or len(draft.encode()) > 6000:
                    self.message('输入已满，请先缩短草稿。', None)
                    return False
                self.entry = draft
                self.aura.show('已转为文字，请核对后发送。', None)
                self.summary = '核对后发送 · ' + draft
                self.stage = 0
                self.publish()
            else:
                self.message('没有识别到语音，请重试或输入文字。', None)
        return False


    def run(self):
        with (runtime()/'xr-zhiwei.lock').open('a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return 0
            self.view=subprocess.Popen(['/usr/libexec/xr-agent-dsh/xr-zhiwei-applet'],
                stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
            def read_view():
                try:
                    for line in self.view.stdout:
                        GLib.idle_add(self.action,json.loads(line))
                finally:
                    GLib.idle_add(self.loop.quit)
            threading.Thread(target=read_view,daemon=True).start()
            try:
                if (runtime()/'xr-zhiwei-task').exists():
                    self.busy = True
                    self.label = '恢复任务'
                    self.follow()
                self.publish()
                self.prepare_voice()
                self.aura.show('知微已唤醒',None)
                threading.Thread(target=play_cue,daemon=True).start()
                self.loop.run()
            finally:
                self.closed=True
                if self.dialog:
                    self.dialog.stop()
                self.stop_playback()
                self.record_stop()
                if self.dialog:
                    self.dialog.thread.join(timeout=2)
                self.aura.close()
                self.view.stdin.close()
                self.view.wait()
                (runtime()/'xr-zhiwei.json').unlink(missing_ok=True)
            return self.view.returncode

if __name__=='__main__':
    os.umask(0o077)
    if sys.argv[1:]==['--status']:
        print(json.dumps(current_status()))
    else:
        sys.exit(Capsule().run())

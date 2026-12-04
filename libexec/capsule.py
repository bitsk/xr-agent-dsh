#!/usr/bin/python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""The headset's on-demand command capsule. Speech is transcribed locally."""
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
from gi.repository import GLib, Gio

MODEL = Path('/usr/share/vosk/models/cn')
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
    return (MODEL.is_dir() and importlib.util.find_spec('vosk') is not None
            and shutil.which('pw-record') is not None)


def current_status():
    state = {'listening': False, 'working': False, 'asr_available': can_listen()}
    try:
        with (runtime() / 'xr-zhiwei.lock').open() as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                saved = json.loads((runtime() / 'xr-zhiwei.json').read_text())
                for key in ('listening', 'working'):
                    state[key] = saved.get(key) is True
    except (OSError, ValueError, KeyError):
        pass
    return state


def stream_dsh(prompt, update, connected):
    final = None
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        peer.settimeout(180)
        peer.connect(str(runtime() / 'xr-cognitive/xr-agent-dsh.sock'))
        connected(peer)
        peer.sendall(json.dumps({'prompt': prompt}, ensure_ascii=False).encode() + b'\n')
        peer.shutdown(socket.SHUT_WR)
        with peer.makefile('rb') as source:
            while line := source.readline(131073):
                if len(line) > 131072 or not line.endswith(b'\n'):
                    raise ValueError('invalid event record')
                event = json.loads(line)
                if not isinstance(event, dict):
                    raise ValueError('invalid event')
                if event.get('ok') is False:
                    raise ValueError('request refused')
                if event.get('type') == 'tool_call':
                    update('正在调用空间工具…')
                elif event.get('type') == 'tool_result':
                    update('已收到工具结果，正在整理…')
                elif event.get('type') == 'final':
                    final = event.get('text') or ('指令已完成。' if event.get('reason') == 'stop' else None)
    if not isinstance(final, str) or not final.strip():
        raise ValueError('no final result')
    return ' '.join(final.split())[:500]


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
        self.peer = self.recorder = self.record_timer = self.voice_model = None
        self.entry = self.preedit = ''
        self.shift = self.control = False
        self.ime = None
        self.summary = READY
        self.stage = 0
        self.label = '待命中'
        self.speech = can_listen()

    def publish(self):
        if self.closed:
            return
        state = dict(listening=self.recorder is not None, working=self.busy)
        tmp = runtime() / 'xr-zhiwei.new'
        tmp.write_text(json.dumps(state))
        tmp.replace(runtime() / 'xr-zhiwei.json')
        print(json.dumps(dict(**state, speech=self.speech, entry=self.entry, preedit=self.preedit,
              summary=self.summary, stage=self.stage, label=self.label),ensure_ascii=False),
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

    def finish(self, text, ok):
        self.busy = False
        self.label = '已完成' if ok else '指令未完成'
        self.message(text, None)
        return False

    def send(self, prompt):
        prompt = prompt.strip()
        if not prompt or len(prompt.encode()) > 6000 or self.busy:
            return
        self.entry = self.preedit = ''
        if self.ime:
            self.ime.call_sync('Reset',None,0,1500,None)
        self.busy = True
        self.label = '执行中'
        self.message('正在执行 · ' + prompt[:42], 1)
        def progress(msg):
            self.label = '正在调用工具'
            return self.message(msg, 2)
        def worker():
            try:
                result = stream_dsh(prompt,lambda m: GLib.idle_add(progress,m),self.connected)
                ok = True
            except (ValueError,OSError,TypeError) as error:
                print('DSH:',type(error).__name__,file=sys.stderr)
                result, ok = '指令未完成，请检查受管知微服务与网络后重试。', False
            finally:
                self.peer = None
            GLib.idle_add(self.finish,result,ok)
        threading.Thread(target=worker,daemon=True).start()

    def connected(self, peer):
        self.peer = peer
        if self.closed:
            raise OSError('closed')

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
        if action=='entry':
            self.focus_input()
        elif action=='keyboard':
            self.key(event)
        elif action=='send':
            self.send(self.entry)
        elif action.startswith('chip:'):
            self.send(CHIPS[int(action[5:])][1])
        elif action=='voice-start':
            self.record_start()
        elif action=='voice-stop':
            self.record_stop()
        return False

    def record_start(self, *_):
        if self.busy or self.recorder:
            return
        if not can_listen():
            self.message(NO_ASR, None)
            return
        try:
            import vosk
            proc = subprocess.Popen(['pw-record', '--raw', '--rate=16000', '--channels=1', '--format=s16', '-'],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except (ImportError, OSError):
            self.message('语音输入暂不可用，请使用文字。', None)
            return
        self.recorder = proc
        self.status()
        self.message('正在听，松开结束。', 1)
        self.record_timer = GLib.timeout_add_seconds(15, self.record_timeout)

        def recognize():
            try:
                # Capture immediately while the model loads. Maximum 15 s, memory only.
                with proc.stdout:
                    pcm = proc.stdout.read(16_000 * 2 * 16)
                proc.wait()
                if self.voice_model is None:
                    self.voice_model = vosk.Model(str(MODEL))
                rec = vosk.KaldiRecognizer(self.voice_model, 16000)
                rec.AcceptWaveform(pcm)
                words = json.loads(rec.FinalResult()).get('text', '').strip()
            except (OSError, RuntimeError, ValueError):
                words = ''
            GLib.idle_add(self.recognized, words)
        self.busy = True
        self.status()
        threading.Thread(target=recognize, daemon=True).start()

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
            self.status()
            if words:
                self.send(words)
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
                self.publish()
                self.aura.show('知微已唤醒',None)
                threading.Thread(target=play_cue,daemon=True).start()
                self.loop.run()
            finally:
                self.closed=True
                self.record_stop()
                if self.peer:
                    try: self.peer.shutdown(socket.SHUT_RDWR)
                    except OSError: pass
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

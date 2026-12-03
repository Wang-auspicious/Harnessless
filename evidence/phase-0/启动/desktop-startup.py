"""Windows-only external observer. Run from the repository root with psutil and websocket-client."""
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from urllib.request import urlopen

import psutil
import websocket

ROOT = Path.cwd()
OUT = Path(__file__).resolve().parent
MAIN = ROOT / 'dist/electron/main.cjs'
EXE = ROOT / 'node_modules/electron/dist/electron.exe'
u = C.WinDLL('user32', use_last_error=True)
k = C.WinDLL('kernel32', use_last_error=True)
k.GetTickCount64.restype = C.c_ulonglong
u.GetAncestor.argtypes = [W.HWND, W.UINT]
u.GetAncestor.restype = W.HWND
u.GetClassNameW.argtypes = [W.HWND, W.LPWSTR, C.c_int]
u.GetWindowThreadProcessId.argtypes = [W.HWND, C.POINTER(W.DWORD)]
u.GetForegroundWindow.restype = W.HWND
u.SetForegroundWindow.argtypes = [W.HWND]
u.BringWindowToTop.argtypes = [W.HWND]
u.ShowWindow.argtypes = [W.HWND, C.c_int]
u.SetFocus.argtypes = [W.HWND]
u.SetActiveWindow.argtypes = [W.HWND]
PROC = C.WINFUNCTYPE(None, W.HANDLE, W.DWORD, W.HWND, W.LONG, W.LONG, W.DWORD, W.DWORD)
u.SetWinEventHook.argtypes = [W.DWORD, W.DWORD, W.HMODULE, PROC, W.DWORD, W.DWORD, W.DWORD]
u.SetWinEventHook.restype = W.HANDLE
u.UnhookWinEvent.argtypes = [W.HANDLE]


def epoch():
    return time.time_ns() / 1e6


def host_load():
    gates, watched, full = [], {}, []
    for proc in psutil.process_iter(['name','cmdline']):
        if (proc.info['name'] or '').lower() != 'node.exe':
            continue
        command = ' '.join(proc.info['cmdline'] or [])
        if re.search(r'npm-cli\.js.*\brun (verify|lint|typecheck|build)\b|--test.*verify[/\\]|[/\\]bin[/\\](tsc|eslint)\b',command):
            gates.append(proc.pid)
            if (proc.info['cmdline'] or [])[-2:] == ['run','verify']:
                full.append(proc.pid)
            try:
                for child in [proc,*proc.children(recursive=True)]:
                    if child.pid not in watched:
                        child.cpu_percent();watched[child.pid]=child
            except psutil.Error: pass
    cpu=psutil.cpu_percent(interval=.4)
    busy=[]
    for pid,child in watched.items():
        try:
            if child.cpu_percent()>=2:busy.append(pid)
        except psutil.Error:pass
    return dict(cpuPercent=cpu,availableMiB=round(psutil.virtual_memory().available/2**20),
                activeGateNodePids=gates,fullVerifyNpmPids=full,busyValidationPids=busy)


def watch(windows, ready, end, on_show=None):
    @PROC
    def shown(hook, event, hwnd, obj, child, tid, tick):
        if obj != 0 or child != 0 or hwnd != u.GetAncestor(hwnd, 2):
            return
        name = C.create_unicode_buffer(128)
        u.GetClassNameW(hwnd, name, len(name))
        pid = W.DWORD()
        u.GetWindowThreadProcessId(hwnd, C.byref(pid))
        # Keep no titles or content from other desktop windows.
        now = epoch()
        lag = (k.GetTickCount64() - tick) % 2**32
        windows.append((pid.value, name.value, now - lag, lag, hwnd))
        if on_show:
            on_show(pid.value, name.value, hwnd)

    hook = u.SetWinEventHook(0x8002, 0x8002, None, shown, 0, 0, 0)
    assert hook, C.get_last_error()
    ready.set()
    msg = W.MSG()
    try:
        while not end.is_set():
            while u.PeekMessageW(C.byref(msg), None, 0, 0, 1):
                u.TranslateMessage(C.byref(msg))
                u.DispatchMessageW(C.byref(msg))
            end.wait(.002)
    finally:
        u.UnhookWinEvent(hook)


PROBE = """
if (!window.__startupProbe) {
  const s = window.__startupProbe = {installed:performance.now()};
  const find = () => {
    const e = document.querySelector('[data-testid="v4-composer-input"]');
    if (!e || e.disabled || e.readOnly || !e.getClientRects().length || s.editable !== undefined) return;
    s.editable = performance.now();
    e.focus();
    e.addEventListener('input', ev => {
      s.input = performance.now(); s.trusted = ev.isTrusted; s.value = e.value;
    }, {once:true});
  };
  new MutationObserver(find).observe(document,{childList:true,subtree:true,attributes:true});
  find();
}
"""


def sample(number, diagnostic=False, entry_path=MAIN, audit=False):
    scratch = Path(tempfile.mkdtemp(prefix='forge-desktop-startup-'))
    profile = scratch / 'profile'
    env = dict(os.environ)
    for key in tuple(env):
        if key.startswith(('ELECTRON_', 'HARNESSLESS_')) or key == 'NODE_OPTIONS':
            del env[key]
    env['HARNESSLESS_DATA_DIR'] = str(scratch / 'data')
    load = host_load()
    entry = entry_path
    marks = scratch / 'main-marks.json'
    audit_log = scratch/'main-process-calls.jsonl'
    if audit:
        copy_dir = scratch/'dist/electron'
        copy_dir.mkdir(parents=True)
        shutil.copytree(entry.parent.parent/'renderer',scratch/'dist/renderer')
        shutil.copy2(entry.parent/'preload.cjs',copy_dir/'preload.cjs')
        env['NODE_PATH'] = str(ROOT/'node_modules')
        source = entry.read_text(encoding='utf-8')
        entry = copy_dir/'main.cjs'
        audit_log.write_text('',encoding='utf-8')
        injection = """;(() => {
          const cp=require('node:child_process'), fs=require('node:fs');
          for (const method of ['spawnSync','execFileSync','execSync','spawn','exec','execFile']) {
            const orig=cp[method];
            cp[method]=function(...args) {
              const options=args.find(arg=>arg && typeof arg==='object' && !Array.isArray(arg));
              fs.appendFileSync(LOG,JSON.stringify({method,windowsHide:options?.windowsHide??null,atEpochMs:Date.now()})+'\\n');
              return Reflect.apply(orig,this,args);
            };
          }
        })();"""
        entry.write_text(injection.replace('LOG',json.dumps(str(audit_log)))+'\n'+source,encoding='utf-8')
    if diagnostic:
        # Only the diagnostic run uses a disposable bundle copy. Production files stay untouched.
        copy_dir = scratch / 'dist/electron'
        copy_dir.mkdir(parents=True)
        entry = copy_dir / MAIN.name
        shutil.copytree(ROOT / 'dist/renderer', scratch / 'dist/renderer')
        shutil.copy2(MAIN.parent / 'preload.cjs', copy_dir / 'preload.cjs')
        env['NODE_PATH'] = str(ROOT / 'node_modules')
        bundle = MAIN.read_text(encoding='utf-8')
        positions = [
            ('void import_electron.app.whenReady().then(() => {', 'main-module-evaluated'),
            ('async function bootstrapDesktop() {', None),
            ('runtime = new ForgeRuntime({', 'runtime-constructor-start'),
            ('runSchemaMigrations(this.db);', 'database-schema-start'),
            ('initV4Schema(this.db);', 'v4-schema-start'),
            ('await runtime.start();', 'runtime-constructor-end'),
            ("const devUrl = import_node_process", 'runtime-start-end'),
            ('mainWindow = new import_electron.BrowserWindow({', 'before-BrowserWindow'),
            ('if (!isSmoke && savedBounds.isMaximized)', 'after-BrowserWindow'),
            ('await mainWindow.loadFile(', 'before-loadFile'),
        ]
        for anchor, label in positions:
            assert bundle.count(anchor) == 1, anchor
            if label:
                replacement = '__stamp(' + json.dumps(label) + ');\n' + anchor
            else:
                replacement = anchor + '\n__stamp("electron-ready");'
            bundle = bundle.replace(anchor, replacement)
        # Accumulate in memory. Write only after the first renderer load begins.
        prefix = 'var __marks=[];var __stamp=x=>__marks.push([x,performance.timeOrigin+performance.now()]);__stamp("first-main-js");\n'
        bundle = bundle.replace('__stamp("before-loadFile");', '__stamp("before-loadFile");setTimeout(()=>require("node:fs").writeFileSync(' +
            json.dumps(str(marks)) + ',JSON.stringify(__marks)),1000);')
        entry.write_text(prefix + bundle, encoding='utf-8')
    events, ready, end = [], threading.Event(), threading.Event()
    observer = threading.Thread(target=watch, args=(events, ready, end), daemon=True)
    observer.start()
    assert ready.wait(3)
    launched = epoch()
    proc = subprocess.Popen([str(EXE), str(entry), '--remote-debugging-port=0',
                             '--user-data-dir=' + str(profile)], env=env, cwd=ROOT,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    born = psutil.Process(proc.pid).create_time() * 1000
    socket = None
    until = time.monotonic() + 40
    try:
        while time.monotonic() < until:
            try:
                port = (profile / 'DevToolsActivePort').read_text().splitlines()[0]
                with urlopen('http://127.0.0.1:' + port + '/json/list', timeout=.4) as resp:
                    pages = json.load(resp)
                target = next(p for p in pages if p['type'] == 'page' and p['url'].startswith('file:'))
                break
            except (FileNotFoundError, IndexError, OSError, StopIteration):
                assert proc.poll() is None, proc.returncode
                time.sleep(.005)
        else:
            raise RuntimeError('No Electron page')
        socket = websocket.create_connection(target['webSocketDebuggerUrl'], suppress_origin=True, timeout=25)
        idx = 0

        def cdp(method, params=None):
            nonlocal idx
            idx += 1
            socket.send(json.dumps(dict(id=idx, method=method, params=params or {})))
            while True:
                reply = json.loads(socket.recv())
                if reply.get('id') == idx:
                    assert 'error' not in reply, reply
                    return reply['result']

        def evaluate(script):
            result = cdp('Runtime.evaluate', dict(expression=script, returnByValue=True, awaitPromise=True))
            return result['result'].get('value')

        cdp('Page.enable')
        cdp('Page.addScriptToEvaluateOnNewDocument', {'source':PROBE})
        evaluate(PROBE)
        while time.monotonic() < until:
            if evaluate('window.__startupProbe?.editable !== undefined && location.protocol === "file:"'):
                break
            time.sleep(.003)
        else:
            raise RuntimeError('No visible editable composer')
        cdp('Input.dispatchKeyEvent', dict(type='keyDown', key='x', code='KeyX', text='x', windowsVirtualKeyCode=88))
        cdp('Input.dispatchKeyEvent', dict(type='keyUp', key='x', code='KeyX', windowsVirtualKeyCode=88))
        time.sleep(.1)
        page = evaluate("""({probe:window.__startupProbe, timeOrigin:performance.timeOrigin,
          firstContentfulPaint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
          domContentLoaded:performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd})""")
        assert page['probe']['value'] == 'x' and page['probe']['trusted'], page
        boot = evaluate("""(async () => {
          const bridge=window.harnessless;
          const response=await fetch(bridge.apiBaseUrl+'/api/v4/bootstrap', {
            headers:{Authorization:'Bearer '+bridge.sessionToken}
          });
          const body=await response.json();
          return {status:response.status,sessions:body.sessions?.length,kernels:body.kernels?.length};
        })()""")
        assert boot and boot['status'] == 200 and boot['sessions'] == 0 and boot['kernels'] > 0, boot
        cdp('Page.bringToFront')
        target_hwnd = next(item[4] for item in events if item[0] == proc.pid and item[1] == 'Chrome_WidgetWin_1')
        foreground = u.GetForegroundWindow()
        # AttachThreadInput requires a message queue on the calling thread.
        message = W.MSG()
        u.PeekMessageW(C.byref(message), None, 0, 0, 0)
        current_tid = k.GetCurrentThreadId()
        foreground_tid = u.GetWindowThreadProcessId(foreground,None)
        attached = bool(foreground_tid and u.AttachThreadInput(current_tid,foreground_tid,True))
        target_tid = u.GetWindowThreadProcessId(target_hwnd,None)
        attached_target = bool(target_tid != foreground_tid and u.AttachThreadInput(current_tid,target_tid,True))
        try:
            u.ShowWindow(target_hwnd,5)
            u.BringWindowToTop(target_hwnd)
            accepted_foreground = bool(u.SetForegroundWindow(target_hwnd))
            u.SetActiveWindow(target_hwnd)
        finally:
            if attached_target: u.AttachThreadInput(current_tid,target_tid,False)
            if attached: u.AttachThreadInput(current_tid,foreground_tid,False)
        time.sleep(.05)
        focus = evaluate("""(() => {
          const e=document.querySelector('[data-testid="v4-composer-input"]');
          e.focus(); e.addEventListener('input',ev => {
            window.__startupProbe.authenticatedKey={at:performance.now(),value:e.value,trusted:ev.isTrusted};
          },{once:true});
          return {activeEditor:document.activeElement === e, hasFocus:document.hasFocus()};
        })()""")
        cdp('Input.dispatchKeyEvent',dict(type='keyDown',key='y',code='KeyY',text='y',windowsVirtualKeyCode=89))
        cdp('Input.dispatchKeyEvent',dict(type='keyUp',key='y',code='KeyY',windowsVirtualKeyCode=89))
        key = evaluate('window.__startupProbe.authenticatedKey')
        assert focus['activeEditor'] and focus['hasFocus'] and key['value'] == 'xy' and key['trusted'], (focus,key)
        foreground_pid = W.DWORD()
        u.GetWindowThreadProcessId(u.GetForegroundWindow(),C.byref(foreground_pid))
        focus['nativeForegroundIsApp'] = foreground_pid.value == proc.pid
        focus['osAcceptedForegroundRequest'] = accepted_foreground
        focus['osReportsForegroundWindow'] = bool(foreground_pid.value)
        focus['observerAttachedToForegroundQueue'] = attached
        focus['observerAttachedToTargetQueue'] = attached_target
        focus['foregroundIsAppProcessTree'] = foreground_pid.value in [proc.pid,*[p.pid for p in psutil.Process(proc.pid).children(recursive=True)]]
        # Cover delayed launch probes for a further two seconds after keyboard input.
        time.sleep(2)
        observed_until = epoch()
        windows = sorted((cls, ts, delay) for pid, cls, ts, delay, hwnd in events
                         if pid == proc.pid and cls == 'Chrome_WidgetWin_1')
        assert windows, 'No EVENT_OBJECT_SHOW for a top-level native Chromium window'
        first = min(windows, key=lambda row: row[1])
        consoles = [(cls, round(ts - born, 2)) for _, cls, ts, _, hwnd in events
                    if cls in ('ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS', 'PseudoConsoleWindow')
                    and born <= ts <= observed_until]
        return dict(run=number, pid=proc.pid, processCreationEpochMs=born, launchCallEpochMs=launched,
                    diagnosticMainStagesFromCreationMs=({label:round(ts-born, 2) for label,ts in json.loads(marks.read_text())} if diagnostic else None),
                    nativeShowFromCreationMs=round(first[1] - born, 2), showCallbackLagMs=first[2],
                    navigationFromCreationMs=round(page['timeOrigin'] - born, 2),
                    editableFromCreationMs=round(page['timeOrigin'] + page['probe']['editable'] - born, 2),
                    acceptedInputFromCreationMs=round(page['timeOrigin'] + page['probe']['input'] - born, 2),
                    globalConsoleShowEvents=consoles, observationEndFromCreationMs=round(observed_until-born, 2),
                    page=page, authenticatedBootstrap=boot, focusedInput=focus, authenticatedKey=key, hostAtLaunch=load,
                    mainProcessChildCalls=([json.loads(line) for line in audit_log.read_text().splitlines()] if audit else None))
    finally:
        end.set()
        observer.join(2)
        if socket is not None:
            try:
                socket.send(json.dumps(dict(id=999999,method='Page.close')))
                socket.close(timeout=.5)
                proc.wait(4)
            except (OSError, subprocess.TimeoutExpired, websocket.WebSocketException):
                pass
        if proc.poll() is None:
            descendants = psutil.Process(proc.pid).children(recursive=True)
            for child in descendants:
                try:
                    child.terminate()
                except psutil.NoSuchProcess:
                    pass
            proc.terminate()
            proc.wait(30)
            psutil.wait_procs(descendants, timeout=5)
        shutil.rmtree(scratch)


if __name__ == '__main__':
    if '--child-audit' in sys.argv:
        main = Path(sys.argv[sys.argv.index('--child-audit')+1]).resolve()
        report=sample('child-process-audit',entry_path=main,audit=True)
        report['uninstrumentedMainSha256']=hashlib.sha256(main.read_bytes()).hexdigest()
        (OUT/'主进程子进程调用.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(len(report['mainProcessChildCalls']),'observed child process calls')
        sys.exit()
    if '--close' in sys.argv:
        main = Path(sys.argv[sys.argv.index('--close')+1]).resolve()
        with tempfile.TemporaryDirectory(prefix='forge-startup-close-') as temp:
            profile = Path(temp)/'profile'
            env = {k:v for k,v in os.environ.items() if not k.startswith(('HARNESSLESS_','ELECTRON_')) and k!='NODE_OPTIONS'}
            env['HARNESSLESS_DATA_DIR'] = str(Path(temp)/'data')
            pids = set()
            posted = []
            def close_early(pid, cls, hwnd):
                if pid in pids and cls == 'Chrome_WidgetWin_1' and pid not in posted:
                    posted.append(pid)
                    assert u.PostMessageW(hwnd, 0x0010, 0, 0)
            ready,end = threading.Event(),threading.Event()
            observer = threading.Thread(target=watch,args=([],ready,end,close_early),daemon=True)
            observer.start()
            assert ready.wait(3)
            exits, errors = [], []
            try:
                for _ in range(2):
                    with subprocess.Popen([str(EXE),str(main),'--user-data-dir='+str(profile)],env=env,
                                          stdout=subprocess.DEVNULL,stderr=subprocess.PIPE) as app:
                        pids.add(app.pid)
                        try:
                            exits.append(app.wait(30))
                            errors.append([line for line in app.stderr.read().decode(errors='replace').splitlines() if 'Fatal bootstrap' in line or 'ERR_' in line])
                        finally:
                            if app.poll() is None: app.kill()
            finally:
                end.set()
                observer.join(2)
            result = dict(postedOnNativeShow=posted,exitCodes=exits,errors=errors,sameDataDirectoryReopened=True)
            (OUT/'启动中关闭.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
            assert len(posted) == 2 and exits == [0,0],result
        sys.exit()
    if '--final' in sys.argv:
        main = Path(sys.argv[sys.argv.index('--final')+1]).resolve()
        if '--wait-for-idle' in sys.argv:
            for _ in range(720):
                load=host_load()
                if not load['fullVerifyNpmPids'] and not load['busyValidationPids'] and load['cpuPercent']<35: break
                time.sleep(5)
            else:
                raise RuntimeError('No quiet measurement window within one hour')
        out = OUT/'修改后实测.json'
        samples = json.loads(out.read_text(encoding='utf-8')) if out.exists() else []
        row = sample(len(samples)+1,entry_path=main)
        row.update(mainSha256=hashlib.sha256(main.read_bytes()).hexdigest(),entry=str(main.relative_to(ROOT)),
                   waitedForQuietHost='--wait-for-idle' in sys.argv)
        samples.append(row)
        out.write_text(json.dumps(samples,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(row['nativeShowFromCreationMs'],row['editableFromCreationMs'],row['acceptedInputFromCreationMs'],row['focusedInput'])
        sys.exit()
    if '--ab' in sys.argv:
        folder = ROOT / '.isolated/phase-0-startup-ab'
        result = []
        for run, arm in enumerate(('A', 'B', 'B', 'A', 'A', 'B'), 1):
            main = folder / arm / 'electron/main.cjs'
            row = sample(run, entry_path=main)
            row.update(arm=arm, mainSha256=hashlib.sha256(main.read_bytes()).hexdigest())
            result.append(row)
            (OUT/'窗口并行启动AB.json').write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
            print(arm, row['nativeShowFromCreationMs'], row['acceptedInputFromCreationMs'], flush=True)
        sys.exit()
    if '--diagnostic' in sys.argv:
        report = sample('diagnostic', diagnostic=True)
        (OUT/'窗口前分段.json').write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        print(report['diagnosticMainStagesFromCreationMs'])
        sys.exit()
    evidence = dict(entry=str(MAIN.relative_to(ROOT)), mainSha256=hashlib.sha256(MAIN.read_bytes()).hexdigest(),
                    runs=[])
    if '--resume' in sys.argv:
        previous = json.loads((OUT/'实际启动.json').read_text(encoding='utf-8'))
        assert evidence['mainSha256'] == previous['mainSha256']
        evidence['runs'] = previous['runs']
    for run in range(len(evidence['runs'])+1, 4):
        result = sample(run)
        evidence['runs'].append(result)
        (OUT/'实际启动.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        print(run, result['nativeShowFromCreationMs'], result['acceptedInputFromCreationMs'], flush=True)

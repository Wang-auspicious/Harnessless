"""包装版 Electron 两个真实仓库，控制 HTTP 响应顺序，记录窗口/数据库可见行为。"""
import argparse
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

opts = argparse.ArgumentParser()
opts.add_argument('app', type=Path)
opts.add_argument('receipt', type=Path)
args = opts.parse_args()
root = Path(tempfile.mkdtemp(prefix='forge-session-order-'))
app = args.app.resolve()
rows = []
def check(name, matched):
    rows.append({'场景': name, '通过': bool(matched)})
    print(name, matched, flush=True)

with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
env = dict(os.environ, HARNESSLESS_DATA_DIR=str(root/'data'), HARNESSLESS_SMOKE_EXIT='0',
           HARNESSLESS_OFFLINE_DETERMINISTIC='1')
os.environ.setdefault('PLAYWRIGHT_NODEJS_PATH', shutil.which('node'))
env.pop('ELECTRON_RUN_AS_NODE', None)
exe = app/'node_modules/electron/dist/electron.exe'
log = (root/'electron.log').open('w', encoding='utf8')
launcher=root/'probe.cjs'
launcher.write_text("const {app}=require('electron'); app.on('browser-window-created',(_,w)=>w.on('show',()=>w.hide())); require("+json.dumps(str(app/'dist/electron/main.cjs'))+");",encoding='utf8')
proc = subprocess.Popen([str(exe), str(launcher),
    '--user-data-dir='+str(root/'profile'), f'--remote-debugging-port={port}', '--remote-debugging-address=127.0.0.1',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding'],
    env=env, cwd=app, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)
try:
    with sync_playwright() as pw:
        deadline = time.monotonic()+50
        while True:
            try:
                match=re.search(r'ws://127\.0\.0\.1:\d+/devtools/browser/[a-f0-9-]+',(root/'electron.log').read_text(encoding='utf8',errors='replace'))
                if not match: raise RuntimeError('等待本机调试端口')
                browser = pw.chromium.connect_over_cdp(match.group(),timeout=3000)
                break
            except Exception:
                if time.monotonic()>deadline or proc.poll() is not None: raise
                time.sleep(.5)
        ctx = browser.contexts[0]
        page = ctx.pages[0] if ctx.pages else ctx.wait_for_event('page', timeout=30000)
        def wait_js(expression, arg=None, seconds=25):
            until=time.monotonic()+seconds
            while time.monotonic()<until:
                if page.evaluate(expression,arg): return
                page.wait_for_timeout(80)
            raise TimeoutError(expression)
        wait_js('()=>!!window.harnessless?.apiBaseUrl')
        def api(path, body=None):
            return page.evaluate("""async ([p,b]) => {
              const bridge=window.harnessless;
              const r=await (window.originalFetch??window.fetch)(bridge.apiBaseUrl+p,{
                method:b===null?'GET':'POST', headers:{Authorization:'Bearer '+bridge.sessionToken,'Content-Type':'application/json'},
                body:b===null?undefined:JSON.stringify(b)});
              if (!r.ok) throw Error('HTTP '+r.status); return r.json();}""",[path,body])
        ids = []
        for label in ['甲', '乙']:
            repo = root/('项目'+label)
            repo.mkdir()
            subprocess.run(['git','init','-q','-b','main',str(repo)],check=True)
            s=api('/api/v4/onboard-folder',{'folderPath':str(repo),'title':'切换验收'+label,'mode':'team','executionMode':'local'})
            ids.append(s['session']['id'])
        page.reload()
        buttons=[page.locator('.cds-wf-row',has_text='切换验收'+x).first for x in ['甲','乙']]
        title=page.locator('#chat-title')
        editor=page.get_by_role('textbox',name='Message input')
        def select(n):
            buttons[n].dispatch_event('click',timeout=12000)
        def wait_title(n):
            wait_js('x=>document.querySelector("#chat-title")?.textContent===x','切换验收'+['甲','乙'][n])
        select(0)
        wait_title(0)
        editor.fill('甲的待发草稿')
        select(1)
        wait_title(1)
        check('甲的草稿不出现在乙', editor.input_value()=='')
        editor.fill('乙的待发草稿')
        select(0)
        wait_title(0)
        check('返回甲恢复甲的草稿',editor.input_value()=='甲的待发草稿')
        page.evaluate("""() => {
          window.originalFetch=window.fetch.bind(window);
          window.gates=[]; window.held=0;
          window.fetch=async (...args)=>{
            const rule=window.gate;
            const url=new URL(typeof args[0]==='string'?args[0]:args[0].url);
            const matches=rule && url.pathname===rule.path && (args[1]?.method??'GET')===rule.method;
            const r=matches && rule.reject ? null : await window.originalFetch(...args);
            if(matches){
              window.held++; await new Promise(resolve=>window.gates.push(resolve));
              if(rule.reject) throw new TypeError('测试中的连接断开');
            }
            return r;
          }
        }""")
        def gate(p,method,reject=False):
            page.evaluate('rule=>{window.held=0;window.gate=rule}',{'path':p,'method':method,'reject':reject})
        def release():
            page.evaluate('()=>{window.gate=null;window.gates.splice(0).forEach(r=>r());}')
            page.wait_for_timeout(650)
        gate('/api/v4/sessions/'+ids[1],'GET')
        select(1)
        wait_js('()=>window.held>0')
        select(0)
        wait_title(0)
        release()
        check('乙的迟到详情不会覆盖已选甲',title.inner_text()=='切换验收甲')
        unique='我目前正在同步推进的项目有什么？ 验收-'+root.name[-6:]
        gate('/api/v4/sessions/'+ids[0]+'/collab/posts','POST')
        select(1)
        wait_title(1)
        select(0)
        wait_title(0)
        editor.fill(unique)
        editor.press('Enter')
        wait_js('()=>window.held>0',seconds=45)
        select(1)
        wait_title(1)
        editor.fill('乙在甲回复期间的新草稿')
        release()
        check('甲的发送回执不会抢回当前乙窗口',title.inner_text()=='切换验收乙')
        check('甲回复后乙正在输入的草稿不变',editor.input_value()=='乙在甲回复期间的新草稿')
        observed=[any(p.get('content')==unique for p in api('/api/v4/sessions/'+i)['posts']) for i in ids]
        check('实际消息只落在甲项目',observed==[True,False])
        select(0)
        wait_title(0)
        gate('/api/v4/sessions/'+ids[0]+'/collab/posts','POST',True)
        editor.fill('甲需要重试的消息')
        editor.press('Enter')
        wait_js('()=>window.held>0')
        select(1)
        wait_title(1)
        editor.fill('乙正在写的消息')
        release()
        check('甲发送失败时乙的草稿保持原样',editor.input_value()=='乙正在写的消息')
        check('甲的连接错误不出现在乙的窗口','测试中的连接断开' not in page.locator('body').inner_text())
        select(0)
        wait_title(0)
        check('回甲能找回发送失败的原文',editor.input_value()=='甲需要重试的消息')
        check('回甲可见原请求失败的具体原因','测试中的连接断开' in page.locator('body').inner_text())
        page.keyboard.press('Control+n')
        editor.fill('新对话进行中')
        api('/api/v4/onboard-folder',{'folderPath':str(root/'项目甲'),'title':'引发刷新','mode':'team','executionMode':'local'})
        page.wait_for_timeout(1250)
        check('后台刷新后保持新对话及草稿',page.locator('.cds-wf-row.is-active').count()==0 and editor.input_value()=='新对话进行中')
        page.keyboard.press('Control+n')
        gate('/api/v4/bot/inbox','POST')
        editor.fill('我目前正在同步推进的项目有什么？')
        editor.press('Enter')
        wait_js('()=>window.held>0')
        editor.fill('第一条仍在发送时输入的第二条')
        release()
        wait_js('()=>!!document.querySelector(".cds-wf-row.is-active")')
        check('新会话获得正式编号后保留正在输入的下一条',editor.input_value()=='第一条仍在发送时输入的第二条')
        browser.close()
except Exception as exc:
    rows.append({'场景':'探针执行','通过':False,'错误类型':type(exc).__name__,'详情':str(exc)[:400]})
finally:
    args.receipt.write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    if proc.poll() is None:
        proc.terminate()
        try: proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            print('当前测试 Electron 仍在退出', flush=True)
    log.close()
    print(json.dumps(rows,ensure_ascii=True))
raise SystemExit(0 if rows and all(r['通过'] for r in rows) else 1)

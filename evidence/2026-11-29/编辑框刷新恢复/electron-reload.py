"""包装版 Electron 两个真实仓库，控制 HTTP 响应顺序，记录窗口/数据库可见行为。"""
import argparse
import json
import os
import re
import shutil
import socket
import base64
import sqlite3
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
launcher.write_text("""const {app,BrowserWindow}=require('electron');
const {existsSync}=require('node:fs');
app.on('browser-window-created',(_,w)=>w.on('show',()=>w.hide()));
const timer=setInterval(()=>{
  if (!existsSync("""+json.dumps(str(root/'another.window'))+""")) return;
  clearInterval(timer);
  const first=BrowserWindow.getAllWindows()[0];
  const second=new BrowserWindow({show:false,webPreferences:{
    preload:"""+json.dumps(str(app/'dist/electron/preload.cjs'))+""",
    contextIsolation:true,sandbox:true,nodeIntegration:false,
  }});
  second.loadURL(first.webContents.getURL());
},100);
require("""+json.dumps(str(app/'dist/electron/main.cjs'))+");",encoding='utf8')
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
              if (!r.ok) throw Error('HTTP '+r.status+' '+p+' '+await r.text()); return r.json();}""",[path,body])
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
        detail = api('/api/v4/sessions/'+ids[0]+'/collab/channels', {'title':'刷新专用频道','slug':'reload-probe'})
        channel = detail['channel']['id']
        def open_channel(target):
            target.get_by_test_id('sidebar-needs-you-btn').dispatch_event('click')
            target.get_by_test_id('formal-decision-open-reload-decision').dispatch_event('click')
            target.get_by_text('用于定位刷新专用频道的原帖',exact=True).first.wait_for()
        route='/api/v4/sessions/'+ids[0]
        source=api(route+'/collab/posts', {'channelId':channel,'content':'用于定位刷新专用频道的原帖'})['post']
        def command(command_id, body):
            return api(route+'/commands/dispatch', {'commandId':command_id,'args':body,'confirmed':True})
        command('packet.create',{'packetId':'reload-packet','title':'刷新验收','rawIntent':'验收频道','originMode':'brownfield','estimatedModulesTouched':1})
        command('decision.item.open',{'packetId':'reload-packet','decisionId':'reload-decision','question':'保留哪个规格？',
                'options':[{'id':'old','label':'保留旧规格'},{'id':'new','label':'采用新规格'}],
                'reversibility':'one_way_door','recommendedOptionId':'old','sourcePostId':source['id'],'sourceChannelId':channel,'choiceKey':'reload-test'})
        open_channel(page)
        editor.fill('重载前正在编辑的中文文本')
        page.evaluate('() => window.reloadProof = true')
        editor.press('Control+r')
        page.wait_for_timeout(900)
        native = page.evaluate('()=>!window.reloadProof')
        check('Ctrl+R 进入新文档', native)
        if not native:
            page.reload()
            select(0)
            wait_title(0)
            open_channel(page)
            check('强制重载仍能恢复同一项目频道的中文草稿', editor.input_value() == '重载前正在编辑的中文文本')
            raise RuntimeError('本版缺少可用刷新；结束前检')
        wait_title(0)
        check('刷新自动恢复同一项目频道和中文草稿', editor.input_value() == '重载前正在编辑的中文文本')
        (root/'another.window').touch()
        second = ctx.wait_for_event('page', timeout=15000)
        second.get_by_role('textbox',name='Message input').wait_for()
        second.locator('.cds-wf-row',has_text='切换验收甲').first.click()
        open_channel(second)
        check('同配置第二 Electron 窗口没有前窗草稿或相同恢复域',
              second.get_by_role('textbox',name='Message input').input_value()=='' and
              second.evaluate('()=>window.harnessless.chatDraftScope') != page.evaluate('()=>window.harnessless.chatDraftScope'))
        select(1)
        wait_title(1)
        check('另一个项目不会读到前一项目草稿', editor.input_value()=='')
        select(0)
        wait_title(0)
        open_channel(page)

        path='/api/v4/sessions/'+ids[0]+'/collab/posts'
        page.evaluate("""p=>{
          window.seen=[]; window.originalFetch=window.fetch.bind(window);
          window.fetch=async (...a)=>{
            if(new URL(a[0]).pathname!==p || a[1]?.method!=='POST') return window.originalFetch(...a);
            window.seen.push(JSON.parse(a[1].body).requestId);
            if(window.failBeforeDelivery) throw new TypeError('模拟传输中断');
            const result = await window.originalFetch(...a);
            window.accepted=true;
            return new Promise(()=>{});
          }
        }""",path)
        first='先问一个已送达的问题'
        editor.fill(first)
        editor.press('Enter')
        wait_js('()=>window.accepted===true')
        first_id=page.evaluate('()=>window.seen[0]')
        png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX/0AAAAASUVORK5CYII=')
        next_draft='第一条响应未返回时编辑的中文下一条'
        editor.fill(next_draft)
        page.locator('input[type=file]').first.set_input_files({'name':'小附件.png','mimeType':'image/png','buffer':png})
        page.get_by_text('小附件.png',exact=True).first.wait_for()
        page_posts=[]
        page.on('request', lambda request: page_posts.append(request.post_data_json) if request.method=='POST' and request.url.endswith(path) else None)
        editor.press('Control+r')
        wait_js('()=>window.accepted===undefined')
        wait_title(0)
        page.get_by_text(first,exact=True).first.wait_for()
        page.get_by_text('小附件.png',exact=True).first.wait_for()
        page.wait_for_timeout(550)
        check('第一条送达后丢失回执，保留下一条中文及附件，且刷新没有 POST',
              editor.input_value()==next_draft and not page_posts and
              page.get_by_role('button',name='切换到之前的草稿').count()==0)

        page.evaluate("""p=>{
          window.failed=[]; window.originalFetch=window.fetch.bind(window);
          window.fetch=async (...a)=>{
            if(new URL(a[0]).pathname===p && a[1]?.method==='POST'){
              window.failed.push(JSON.parse(a[1].body).requestId);
              return new Promise((_, reject)=>{window.rejectSend=()=>reject(new TypeError('模拟传输中断'));});
            }
            return window.originalFetch(...a);
          }
        }""",path)
        editor.press('Enter')
        wait_js('()=>window.failed.length===1')
        failed_id=page.evaluate('()=>window.failed[0]')
        third='失败后另写的中文备忘'
        editor.fill(third)
        page.evaluate('()=>window.rejectSend()')
        wait_js('()=>document.body.textContent.includes("模拟传输中断")')
        # Keep the failed intent intact and check explicit retry after reload.
        editor.press('Control+r')
        wait_js('()=>window.failed===undefined')
        wait_title(0)
        check('上一条在到达前失败，刷新保留更新的中文下一条及原始失败详情',
              editor.input_value()==third and page.get_by_text('模拟传输中断',exact=True).count()==1)
        page.get_by_role('button',name='切换到之前的草稿').click()
        page.get_by_text('小附件.png',exact=True).first.wait_for()
        check('切换回发送失败的草稿，原文本及附件仍可编辑', editor.input_value()==next_draft)
        editor.press('Enter')
        page.get_by_text(next_draft,exact=True).first.wait_for()
        check('手动重试只发一次并沿用原 ID 及附件',
              len(page_posts)==1 and page_posts[0]['requestId']==failed_id and page_posts[0]['attachments'][0]['fileName']=='小附件.png')
        db = next(p for p in (root/'data').rglob('*') if p.is_file() and p.stat().st_size>16 and p.open('rb').read(16)==b'SQLite format 3\x00')
        with sqlite3.connect(f'file:{db.as_posix()}?mode=ro',uri=True) as sqlite:
            actual=sqlite.execute('SELECT r.request_id, r.state, p.session_id, p.channel_id, p.content FROM v4_collab_post_requests r JOIN v4_collab_posts p ON p.id=r.post_id WHERE r.request_id IN (?,?) ORDER BY p.content',(first_id,failed_id)).fetchall()
        check('SQLite 每个请求仅一行，成功原文与手动重试均在正确项目频道',
              len(actual)==2 and {r[0] for r in actual}=={first_id,failed_id} and
              all(r[2]==ids[0] and r[3]==channel for r in actual) and {r[4] for r in actual}=={first,next_draft})
        editor.fill(third)
        page.locator('input[type=file]').first.set_input_files({'name':'超恢复上限.bin','mimeType':'application/octet-stream','buffer':b'x'*550000})
        page.get_by_role('status').filter(has_text='刷新恢复空间不足').wait_for()
        editor.press('Control+r')
        wait_title(0)
        check('超过恢复容量提前提示，刷新仍保留文字和未完整恢复提示',
              editor.input_value()==third and page.get_by_role('status').filter(has_text='刷新恢复空间不足').count()==1)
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

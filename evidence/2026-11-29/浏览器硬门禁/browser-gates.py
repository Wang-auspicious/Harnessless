"""Repeat browser gates against a restored local candidate; no external browser traffic."""
import argparse, collections, contextlib, csv, functools, hashlib, http.server, io, json, math, os
import shutil, random, re, secrets, socket, subprocess, tempfile, threading, time, urllib.request
import xml.etree.ElementTree as ET
from importlib.metadata import version
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright, expect

os.environ.setdefault('PLAYWRIGHT_NODEJS_PATH',shutil.which('node'))
parser=argparse.ArgumentParser()
for arg in ['project','phase','repo','axe','apca','output']:parser.add_argument(arg)
a=parser.parse_args(); repo=Path(a.repo).resolve(); out=Path(a.output).resolve()
out.mkdir(exist_ok=True,parents=True)
project=a.project;phase=a.phase;isgraph=project=='graphlens'
stem=f'{project}-{phase}'; randomizer=random.Random(20261129)
frozen={'graphlens':{'A':'e4dcd4f2d3cff4edef3d784d197c7953a098bc3c','B':'9537ddcc0ab9167d4c2b6adff6141f276295e626'},'shortmark':{'A':'17b9f7483968de89e9a7802d9234bcb9607d2e34','B':'af17eeffe85b84a6b43b1d4eeaf0aaf1d58c27ec'}}
sha=subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo).decode().strip()
assert sha==frozen[project][phase]
assert not subprocess.check_output(['git','diff','--name-only','HEAD'],cwd=repo)
result={'project':project,'phase':phase,'commit':sha,'seed':20261129,'viewport':[1280,800],
        'playwrightVersion':version('playwright'),'errors':{'page':[],'console':[],'http5xx':[],'static404':[],'external':[]},'first':{},'themes':{},'actions':[],'persistence':{},'downloads':{}}
def save(): (out/(stem+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
css=Path(a.apca).read_text(encoding='utf-8-sig').replace('export function','function')
surface=(Path(__file__).parent/'surface.js').read_text(encoding='utf-8-sig')
def action(label,fn):
 before=time.monotonic(); row={'step':len(result['actions'])+1,'action':label}
 try:fn();row['ok']=True
 except Exception as e:row['ok']=False;row['error']=str(e).splitlines()[0][:180]
 row['ms']=round((time.monotonic()-before)*1000);result['actions'].append(row)
def digest(b):return hashlib.sha256(b).hexdigest()
def download(locator,confirm=None):
 with page.expect_download(timeout=12000) as awaited:
  locator.click()
  if confirm:confirm.click()
 item=awaited.value; assert item.failure() is None; return Path(item.path()).read_bytes()
def measure_theme(name):
 page.add_script_tag(path=str(Path(a.axe).resolve()))
 page.add_script_tag(content='(()=>{'+css+'\nwindow.reviewContrast=apcaContrast;})();')
 payload=page.evaluate(surface)
 axe=page.evaluate("""async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});return {version:axe.version,violations:r.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.length,examples:v.nodes.slice(0,3).map(n=>n.target)})),incomplete:r.incomplete.length};}""")
 payload['axe']=axe;payload['apcaAlgorithm']='0.1.9 (Buzz reference implementation)';payload['apcaReferenceHash']=digest(Path(a.apca).read_bytes())
 payload['visibleControlsInspected']=len(payload['controls'])
 result['themes'][name]=payload
 if name=='light' or (phase=='B' and name=='dark'):page.screenshot(path=out/(stem+'-'+name+'.png'))
def graphid(x):return page.get_by_test_id(x)
with tempfile.TemporaryDirectory(prefix='candidate-browser-gates-') as scratch,contextlib.ExitStack() as stack:
 scratch=Path(scratch); pt=port(); origin=f'http://127.0.0.1:{pt}';pw=secrets.token_hex(12)
 if isgraph:
  server=http.server.ThreadingHTTPServer(('127.0.0.1',pt),functools.partial(Quiet,directory=repo/'dist')); threading.Thread(target=server.serve_forever,daemon=True).start();stack.callback(server.server_close);stack.callback(server.shutdown)
 else:
  accounts=scratch/'accounts.json';accounts.write_text(json.dumps({'users':[{'username':'reviewer','password':pw,'teams':['team']}] }))
  cmd=[repo/'shortmark.exe','--addr',f'127.0.0.1:{pt}','--web',repo/'web/dist','--db',scratch/'review.sqlite','--accounts',accounts]
  if phase=='B':cmd.append('--catalog')
  app=subprocess.Popen(cmd,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);stack.callback(lambda:(app.terminate(),app.wait(timeout=15)))
 for i in range(120):
  try:
   with urllib.request.urlopen(origin,timeout=2) as response:assert response.status==200
   break
  except OSError:time.sleep(.08)
 with sync_playwright() as playwright:
  browser=playwright.chromium.launch(channel='msedge',headless=True);result['browser']=browser.version
  try:
   context=browser.new_context(viewport={'width':1280,'height':800},locale='zh-CN',color_scheme='light',accept_downloads=True)
   page=context.new_page();page.set_default_timeout(3500)
   def local_route(route):
    url=route.request.url
    if url.startswith(origin+'/') or url.startswith(('data:','blob:','about:')):route.continue_()
    else:result['errors']['external'].append(urllib.parse.urlparse(url).netloc);route.abort()
   context.route('**/*',local_route)
   page.on('pageerror',lambda e:result['errors']['page'].append(str(e)[:180]))
   page.on('console',lambda m:result['errors']['console'].append(m.text.replace(origin,'<local>')[:180]) if m.type=='error' else None)
   def watch(response):
    path=urllib.parse.urlparse(response.url).path
    if response.status>=500:result['errors']['http5xx'].append([response.status,path])
    if response.status==404 and response.request.resource_type in ('script','image','font','stylesheet','document'):result['errors']['static404'].append(path)
   page.on('response',watch)
   if not isgraph:
    rr=context.request.post(origin+'/api/v1/auth/login',data={'username':'reviewer','password':pw});assert rr.ok
    for i in range(3):
     ans=context.request.post(origin+'/api/v1/shortcuts',data={'name':f'guide-{i}','link':f'https://example.invalid/local/{i}','title':f'Guide {i}','description':'Local review','tags':['demo'],'visibility':'PUBLIC'})
     assert ans.ok
   page.goto(origin,wait_until='commit')
   ready=graphid('source-editor') if isgraph else page.locator('#shortcut-list button').first
   ready.wait_for();ready.click(trial=True)
   ms=page.evaluate('performance.now()')
   img=Image.open(io.BytesIO(page.screenshot(full_page=True))).convert('RGB')
   result['first']={'interactiveMs':round(ms,1),'grayEntropyBits':round(img.convert('L').entropy(),4),'rgbJointEntropyBits':round(-sum((n/(img.width*img.height))*math.log2(n/(img.width*img.height)) for n,_ in img.getcolors(img.width*img.height)),4),'captureDimensions':list(img.size),'visibleControlCount':page.locator('button:visible, a[href]:visible, input:visible, select:visible, textarea:visible').evaluate_all("els=>els.filter(e=>{const r=e.getBoundingClientRect();return r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth}).length")}
   if isgraph:
    src=graphid('source-editor');search=graphid('search')
    body=lambda n:json.dumps({'team':{'phase':n,'milestones':['alpha','beta']},'ready':True})
    def edit(n):src.fill(body(n));expect(graphid('graph-node').first).to_be_visible()
    edit(0)
    def format_case(fmt):
     graphid('format-select').select_option(fmt)
     src.fill({'json':body(2),'yaml':'team:\n  phase: beta','csv':'name,value\nteam,7','xml':'<team><phase>beta</phase></team>'}[fmt])
     expect(graphid('graph-node').first).to_be_visible()
    def toggle():
     btn=page.get_by_role('button',name=re.compile('^(折叠|展开)分支')).first
     if not btn.count():format_case('json')
     btn.click()
    for n in range(50):
     k=n if n<9 else randomizer.randrange(9)
     if k==0:action('edit JSON',lambda:format_case('json'))
     elif k==1:action('change input format',lambda:format_case(randomizer.choice(['yaml','csv','xml'])))
     elif k==2:action('fit canvas',lambda:graphid('fit-view').click())
     elif k==3:action('change layout direction',lambda:graphid('direction-'+randomizer.choice(['right','left','up','down'])).click())
     elif k==4:action('select a node',lambda:graphid('graph-node').nth(randomizer.randrange(graphid('graph-node').count())).click())
     elif k==5:action('search path',lambda:search.fill(randomizer.choice(['team','phase','value',''])))
     elif k==6:action('clear search',lambda:search.fill(''))
     elif k==7:action('open/cancel export',lambda:(graphid('export-svg').click(),page.keyboard.press('Escape')))
     else:action('collapse/expand visible branch',toggle)
    format_case('json');search.fill('')
    for ext in ['svg','png']:
     bb=download(graphid('export-'+ext),graphid('export-confirm'));row={'bytes':len(bb),'sha256':digest(bb)}
     if ext=='svg':
      tree=ET.fromstring(bb);v=[float(x) for x in tree.get('viewBox','').split()];row.update(viewBoxFinite=len(v)==4 and all(map(math.isfinite,v)),noNonFiniteNumbers=not re.search(rb'\b(?:NaN|Infinity)\b',bb),renderedNodes=graphid('graph-node').count(),renderedEdges=graphid('graph-edge').count(),exportNodes=len(tree.findall('.//*[@data-node]')),exportEdges=len(tree.findall('.//*[@data-layer="edges"]/{*}path')))
     else:
      im=Image.open(io.BytesIO(bb));im.verify();row.update(format=im.format,size=list(im.size))
     result['downloads'][ext]=row
    measure_theme('light')
    if phase=='B':
     graphid('direction-down').click(); graphid('theme-toggle').click();page.wait_for_timeout(120);before=graphid('theme-toggle').inner_text();page.reload();expect(graphid('direction-down')).to_have_attribute('aria-pressed','true');result['persistence']={'directionRestored':True,'themeRestored':before==graphid('theme-toggle').inner_text(),'sourceRestored':src.input_value()==body(2),'sourcePersistenceRequired':False}
    else:
     previous=src.input_value();page.reload();src.wait_for();result['persistence']={'sourceRestored':src.input_value()==previous,'sourcePersistenceRequired':False,'noConfiguredPersistedEntity':True}
    format_case('json');graphid('direction-right').click();search.fill('')
    page.emulate_media(color_scheme='dark');page.wait_for_timeout(100);measure_theme('dark')
   else:
    form=page.locator('#shortcut-form');lst=page.locator('#shortcut-list')
    def showform():
     if not form.is_visible():page.get_by_role('button',name=re.compile('新建|添加书签|创建短链')).first.click()
    def create(n):
     showform();page.locator('#shortcut-name').fill('gate-'+str(n));page.locator('#shortcut-link').fill('https://example.invalid/book/'+str(n));page.locator('#shortcut-save').click();expect(lst).to_contain_text('gate-'+str(n))
    def detail():
     entries=lst.get_by_role('listitem');entries.nth(randomizer.randrange(entries.count())).get_by_role('button').first.click()
    def filtering():
     box=page.locator('#shortcut-filter')
     box.fill(randomizer.choice(['guide','gate','absent','']));box.fill('')
    def editcancel():
     detail();btn=page.locator('#shortcut-detail').get_by_role('button',name=re.compile('编辑')).first;btn.click();form.get_by_role('button',name=re.compile('取消')).click()
    create(1000)
    for n in range(50):
     k=n if n<6 else randomizer.randrange(6)
     if k==0:action('create a bookmark',lambda:create(n))
     elif k==1:action('choose bookmark',detail)
     elif k==2:action('filter and clear list',filtering)
     elif k==3:action('edit and cancel',editcancel)
     elif k==4:action('reload persisted list',lambda:(page.reload(),expect(lst).to_contain_text('gate-1000')))
     else:action('inspect QR and analytics',lambda:(detail(),page.locator('#qr-code').scroll_into_view_if_needed(),page.locator('#analytics').scroll_into_view_if_needed()))
    before=context.request.get(origin+'/api/v1/shortcuts').json()['shortcuts'];page.reload();expect(lst).to_contain_text('gate-1000');after=context.request.get(origin+'/api/v1/shortcuts').json()['shortcuts'];result['persistence']={'saved':len(before),'unchangedAfterReload':sum(x in after for x in before),'uiDisplaysCreatedBookmark':True}
    row=lst.get_by_role('listitem').filter(has_text='gate-1000').first;row.get_by_role('button').first.click()
    qr=page.locator('#qr-code').get_by_role('button',name=re.compile('导出|下载')).first
    if not qr.count():qr=page.locator('#qr-code').get_by_role('link',name=re.compile('导出|下载')).first
    png=download(qr);im=Image.open(io.BytesIO(png));im.verify();result['downloads']['png']={'bytes':len(png),'format':im.format,'size':list(im.size),'sha256':digest(png)}
    if phase=='B':
     row.get_by_role('checkbox').check()
     for ext in ['json','csv']:
      bb=download(page.get_by_role('button',name=re.compile('导出 '+ext,re.I))); text=bb.decode('utf-8-sig'); parsed=json.loads(text) if ext=='json' else list(csv.DictReader(io.StringIO(text)))
      result['downloads'][ext]={'bytes':len(bb),'parseable':True,'containsSelected':'gate-1000' in text,'containsUnselected':'guide-1' in text,'sha256':digest(bb)}
    page.evaluate('window.scrollTo(0,0)');measure_theme('light')
    page.emulate_media(color_scheme='dark');page.evaluate('window.scrollTo(0,0)');page.wait_for_timeout(100);measure_theme('dark')
  except Exception as e:result['probeError']=str(e).splitlines()[0][:280]
  finally:save();browser.close()
print(stem,len(result['actions']),sum(x['ok'] for x in result['actions']),result.get('probeError',''))

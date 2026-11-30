import json,os,pathlib,shutil,subprocess,datetime,threading,queue,time
r=pathlib.Path(__file__).resolve().parent; pkg=pathlib.Path(os.environ['APPDATA'])/'npm/node_modules/@earendil-works/pi-coding-agent'
manifest=json.loads((pkg/'package.json').read_text());cli=pkg/(manifest['bin']['pi'] if isinstance(manifest['bin'],dict) else manifest['bin'])
empty=r/'empty-pi-controller';empty.mkdir(exist_ok=True);temp=r/'tmp';temp.mkdir(exist_ok=True)
# The official host controller handles its own login. The guest executor has an independent env allowlist.
env={**os.environ,'FORGEBENCH_PREFLIGHT':'1','TMP':str(temp),'TEMP':str(temp)}
args=['--mode','rpc','--no-session','--no-context-files','--no-extensions','--no-mcp','--no-skills','--no-prompt-templates','--no-themes','--no-builtin-tools','-e',str(r/'pi-guest.mjs'),'--provider','opencode-go','--model','deepseek-v4.1-flash','--thinking','low']
f=r/'rpc-active-tools.json'
if f.exists():f.unlink()
p=subprocess.Popen([shutil.which('node'),str(cli),*args],cwd=empty,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW)
q=queue.Queue()
def output(pipe,channel):
 for l in iter(pipe.readline,b''):q.put((channel,l.decode('utf8','replace').strip()))
for n,st in [('out',p.stdout),('err',p.stderr)]:threading.Thread(target=output,args=(st,n),daemon=True).start()
try:
 p.stdin.write(b'{"type":"get_state","id":"preflight-state"}\n');p.stdin.flush()
 deadline=time.monotonic()+32;state=None;errors=[]
 while time.monotonic()<deadline and state is None:
  try:channel,line=q.get(timeout=1)
  except queue.Empty:continue
  if channel=='err':
   if 'error' in line.lower() or 'failed' in line.lower():errors.append(line[:160])
   continue
  try:rec=json.loads(line)
  except ValueError:continue
  if rec.get('id')=='preflight-state':state=rec
 if not state:raise RuntimeError('RPC state unavailable '+str(errors)[:200])
 d=state.get('data',{});model=d.get('model',{});receipt={'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'success':state.get('success'),'provider':model.get('provider'),'model':model.get('id'),'thinkingLevel':d.get('thinkingLevel'),'messages':d.get('messageCount'),'activeTools':json.loads(f.read_text())['active'] if f.exists() else [],'errors':errors,'chargedModelRequests':0}
 print(json.dumps(receipt));(r/'rpc-proof.json').write_text(json.dumps(receipt,indent=2))
 assert receipt['success'] and receipt['provider']=='opencode-go' and receipt['model']=='deepseek-v4.1-flash' and set(receipt['activeTools'])=={'read','edit','write','bash'}
finally:
 p.terminate();p.wait(timeout=5)

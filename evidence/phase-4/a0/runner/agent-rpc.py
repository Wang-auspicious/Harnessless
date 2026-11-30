import pathlib,json,sys,os,shutil,subprocess,threading,queue,time,datetime
base=pathlib.Path(__file__).resolve().parent;case=sys.argv[1];assert case in ('shortmark','graphlens','vaultstream') and (base/'active-case').read_text()==case
run=base/'runs'/case;run.mkdir(exist_ok=True,parents=True);box=run/'prompts';box.mkdir(exist_ok=True)
def put(path,obj):
 target=run/path;temp=target.with_suffix('.pending');temp.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n',encoding='utf8');temp.replace(target)
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat()
pkg=pathlib.Path(os.environ['APPDATA'])/'npm/node_modules/@earendil-works/pi-coding-agent'; manifest=json.loads((pkg/'package.json').read_text());cli=pkg/manifest['bin']['pi']
tmp=base/'tmp';tmp.mkdir(exist_ok=True);env={**os.environ,'FORGEBENCH_PREFLIGHT':'1','TMP':str(tmp),'TEMP':str(tmp)}
opts=['--mode','rpc','--no-session','--no-context-files','--no-extensions','--no-mcp','--no-skills','--no-prompt-templates','--no-themes','--no-builtin-tools','-e',str(base/'pi-guest.mjs'),'--provider','opencode-go','--model','deepseek-v4.1-flash','--thinking','low']
controller=base/'empty-pi-controller';controller.mkdir(exist_ok=True)
if (run/'started.json').exists():raise RuntimeError('This run already has a start receipt')
put('started.json',{'case':case,'startUtc':now(),'piVersion':manifest['version'],'provider':'opencode-go','model':'deepseek-v4.1-flash','thinking':'low','temperature':None,'temperatureMode':'provider-default / numeric value not observable','budget':{'wallSeconds':5400,'reportedTokens':2000000,'outputTokens':80000,'shellSeconds':120},'controller':'official local Pi RPC','toolPath':'guest-only','standalone':True})
p=subprocess.Popen([shutil.which('node'),str(cli),*opts],cwd=controller,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW)
q=queue.Queue()
def output(pipe,k):
 for line in iter(pipe.readline,b''):
  try:
   v=json.loads(line) if k=='out' else None
   if v:q.put(v)
  except (ValueError,UnicodeError):pass
for stream,k in [(p.stdout,'out'),(p.stderr,'err')]:threading.Thread(target=output,args=(stream,k),daemon=True).start()
deadline=time.monotonic()+5400;start=time.monotonic();counts={k:0 for k in ('input','output','cacheRead','cacheWrite','totalTokens')};money=0;unknownCost=0;allreceipts=[];turn=0;toolCount=0;stage=None;buffer=[];outcome='uncompleted';argsSeen={}
def send(msg):p.stdin.write((json.dumps(msg,ensure_ascii=False)+'\n').encode());p.stdin.flush()
def log(obj):
 with (run/'events.jsonl').open('a',encoding='utf8') as f:f.write(json.dumps({'utc':now(),**obj},ensure_ascii=False)+'\n')
def report():
 put('progress.json',{'case':case,'utc':now(),'stage':stage,'wallSeconds':round(time.monotonic()-start,1),'assistantReceipts':len(allreceipts),'toolCalls':toolCount,'usage':counts,'reportedCostUsd':round(money,6),'receiptsMissingCost':unknownCost,'status':outcome})
try:
 send({'type':'get_state','id':'identity'});checkUntil=time.monotonic()+40
 while time.monotonic()<checkUntil:
  rx=q.get(timeout=max(1,checkUntil-time.monotonic()))
  if rx.get('id')=='identity':
   d=rx['data'];m=d['model'];assert (m['provider'],m['id'],d['thinkingLevel'])==('opencode-go','deepseek-v4.1-flash','low')
   assert set(json.loads((base/'rpc-active-tools.json').read_text())['active'])=={'read','write','edit','bash'}
   break
 else:raise RuntimeError('Provider/tool identity not confirmed')
 outcome='awaiting prompt';report()
 while time.monotonic()<deadline:
  if (run/'STOP').exists():outcome='operator stop';break
  if counts['totalTokens']>=2_000_000 or counts['output']>=80_000:outcome='token ceiling';break
  if p.poll() is not None:outcome='CLI exited '+str(p.returncode);break
  if stage is None:
   if (run/'DONE').exists():outcome='frozen';break
   src=box/f'{turn+1:02d}.json'
   if src.exists():
    entry=json.loads(src.read_text(encoding='utf-8-sig'));turn+=1;stage=entry['stage'];buffer=[];outcome='running'
    send({'type':'prompt','id':'prompt-'+str(turn),'message':entry['prompt']});log({'event':'prompt','stage':stage,'sha256':__import__('hashlib').sha256(entry['prompt'].encode()).hexdigest()});report()
  try:rx=q.get(timeout=1)
  except queue.Empty:continue
  typ=rx.get('type')
  if typ=='response' and rx.get('success') is False:log({'event':'error-response','command':rx.get('command'),'error':str(rx.get('error',''))[:340]})
  if typ=='tool_execution_start': toolCount+=1;log({'event':typ,'name':rx.get('toolName'),'id':rx.get('toolCallId')});report()
  if typ=='tool_execution_end': log({'event':typ,'name':rx.get('toolName'),'error':rx.get('isError')})
  if typ=='message_end' and rx.get('message',{}).get('role')=='assistant':
   m=rx['message'];ident=(m.get('provider'),m.get('model'))
   if ident!=('opencode-go','deepseek-v4.1-flash'):raise RuntimeError('unexpected provider/model '+str(ident))
   u=m.get('usage',{});c=u.get('cost',{}).get('total') if isinstance(u.get('cost'),dict) else None
   for key in counts:counts[key]+=u.get(key,0) or 0
   if c is not None:money+=c
   else:unknownCost+=1
   receipt={'provider':ident[0],'model':ident[1],'stop':m.get('stopReason'),'usage':u,'stage':stage,'error':str(m.get('errorMessage',''))[:340]}
   if not stage:receipt['stage']='recovery-after-upstream-error'
   allreceipts.append(receipt);log({'event':'assistant',**receipt});report()
   words='\n'.join(b.get('text','') for b in m.get('content',[]) if b.get('type')=='text')
   if words:buffer.append(words)
  if typ=='agent_end' and stage and allreceipts and allreceipts[-1].get('stop')!='error':
   put(f'{turn:02d}-answer.json',{'stage':stage,'answer':'\n'.join(buffer),'lastStop':allreceipts[-1].get('stop') if allreceipts else None,'utc':now()})
   log({'event':typ,'stage':stage});stage=None;outcome='awaiting prompt';report()
 if time.monotonic()>=deadline:outcome='wall ceiling'
except Exception as e:outcome='runner failure: '+str(e);raise
finally:
 report()
 try:send({'type':'abort'})
 except Exception:pass
 p.terminate();p.wait(timeout=10)
 put('finished.json',{'utc':now(),'status':outcome,'wallSeconds':round(time.monotonic()-start,1),'usage':counts,'reportedCostUsd':round(money,6),'receiptsMissingCost':unknownCost,'receipts':len(allreceipts),'tools':toolCount})

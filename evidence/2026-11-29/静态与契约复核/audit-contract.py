import http.cookiejar,json,os,re,secrets,shutil,socket,subprocess,sys,tempfile,time,urllib.error,urllib.request
from pathlib import Path
work,out=map(Path,sys.argv[1:3]); env=dict(os.environ,GOPROXY='off',GOSUMDB='off',CGO_ENABLED='0',GOWORK='off',GOTOOLCHAIN='local');results={}
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args):return None
for phase in 'AB':
 data=results[phase]={}
 vault=work/('vaultstream-'+phase)
 with tempfile.TemporaryDirectory() as temp:
  temp=Path(temp);shutil.copyfile(out/'public-surface.go',temp/'contract.go')
  (temp/'go.mod').write_text('module evaluator/caller\n\ngo 1.27.0\nrequire vaultstream v0.0.0\nreplace vaultstream => "'+vault.as_posix()+'"\n',encoding='utf8')
  run=subprocess.run(['go','test','-mod=mod','./...'],cwd=temp,env=env,capture_output=True)
  data['vaultstream']={'publicGoBindingsChecked':15,'externalConsumerExit':run.returncode}
  assert run.returncode==0,run.stderr
 repo=work/('shortmark-'+phase); executable=repo/'shortmark.exe'
 with tempfile.TemporaryDirectory() as tmp:
  tmp=Path(tmp); password=secrets.token_hex(16); cfg=tmp/'accounts.json';cfg.write_text(json.dumps({'users':[{'username':'tester','password':password,'teams':['docs']}]}))
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  origin='http://127.0.0.1:'+str(port);opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),NoRedirect)
  process=subprocess.Popen([executable,'--addr','127.0.0.1:'+str(port),'--db',tmp/'db.sqlite','--accounts',cfg],cwd=repo,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  observed=[]
  def request(method,path,body=None,public=True):
   req=urllib.request.Request(origin+path,method=method,headers={'Content-Type':'application/json'},data=json.dumps(body).encode() if body is not None else None)
   try:resp=opener.open(req,timeout=5)
   except urllib.error.HTTPError as ex:resp=ex
   with resp:
    payload=resp.read()
    try:obj=json.loads(payload)
    except (ValueError,UnicodeDecodeError):obj={}
    if public:observed.append({'method':method,'path':re.sub(r'/\d+(?=/|$)','/{id}',path),'httpStatus':resp.status,'topLevelFields':sorted(obj) if isinstance(obj,dict) else []})
    return resp.status,obj,resp.headers
  try:
   for attempt in range(100):
    try:request('GET','/api/v1/shortcuts',public=False);break
    except OSError:time.sleep(.05)
   assert request('POST','/api/v1/auth/login',{'username':'tester','password':password},False)[0]==200
   s='/api/v1/shortcuts'; c='/api/v1/collections'; payload=dict(name='manual',link='https://example.invalid/path',title='Sample',description='Note',tags=['docs'],visibility='PUBLIC')
   code,obj,_=request('POST',s,payload);assert code in (200,201); ident=obj['id'];assert type(ident)==int and ident>0
   sid=f'{s}/{ident}'; cooked=request('GET',sid)[1]
   assert set(payload)|{'viewCount','id'}<=set(cooked)
   assert request('GET',s)[1]['shortcuts'][0]['id']==ident
   assert request('PUT',sid,{**payload,'title':'Revised'})[0] in (200,204)
   code,_,headers=request('GET','/s/manual');assert code==307 and headers['Location']==payload['link']
   assert request('GET',sid+'/analytics')[0]==200
   cp=dict(name='Docs',description='Collection',shortcutIds=[ident]);code,obj,_=request('POST',c,cp);assert code in (200,201);cid=f"{c}/{obj['id']}"
   assert request('GET',c)[1]['collections'];assert request('GET',cid)[1]['shortcutIds']==[ident]; assert request('PUT',cid,{**cp,'name':'Updated'})[0] in (200,204)
   assert request('DELETE',cid)[0] in (200,204);assert request('DELETE',sid)[0] in (200,204)
  finally:process.terminate();process.wait(timeout=15)
  data['shortmark']={'publicHttpChecks':observed}
 for project,names in [('shortmark','shortcut-list shortcut-form shortcut-name shortcut-link shortcut-save shortcut-detail qr-code analytics'),('graphlens','source-editor format-select graph-canvas graph-node graph-edge search selected-node fit-view export-svg export-png')]:
  repo=work/(project+'-'+phase);files=subprocess.check_output(['git','ls-files','*.tsx'],cwd=repo).decode().splitlines()
  txt='\n'.join((repo/f).read_text(encoding='utf8') for f in files)
  bindings={k:[att for att in ('id','data-testid') if re.search(r'(?<![\w-])'+att+r"""\s*=\s*['"]"""+re.escape(k)+"""['"]""",txt)] for k in names.split()}
  data.setdefault(project,{})['literalAnchorBindings']=bindings
(out/'G3.json').write_text(json.dumps(results,indent=2)+'\n',encoding='utf8')

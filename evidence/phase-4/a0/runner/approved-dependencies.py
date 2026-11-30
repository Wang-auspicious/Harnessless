from pathlib import Path
import subprocess,json,os,sys,shutil,tarfile,hashlib,threading,concurrent.futures,urllib.request,base64,lzma
r=Path(__file__).resolve().parent; area=r/'tooling';area.mkdir(exist_ok=True)
alias=sys.argv[1] if len(sys.argv)>1 else 'shortmark'; src=area/alias;src.mkdir(exist_ok=True)
def call(cmd,cwd,env=None,timeout=190):
 p=subprocess.run(cmd,cwd=cwd,env=env,capture_output=True,timeout=timeout)
 if p.returncode:raise RuntimeError(str(cmd[:3])+' '+str(p.returncode)+' '+p.stderr.decode(errors='replace')[-450:])
 return p.stdout
def wsl(args,file=None,body=None):
 d=json.loads((r/'instance.json').read_text())['distro']
 env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
 p=subprocess.run(['wsl.exe','-d',d,'--user','root','--cd','/','--exec',*args],env=env,stdin=file,input=body,capture_output=True,timeout=200)
 if p.returncode:raise RuntimeError('WSL install '+str(p.returncode)+' '+(p.stdout+p.stderr).decode(errors='replace')[-300:])
 return p.stdout
def go():
 mods={'shortmark':{'modernc.org/sqlite':'v1.38.2'},'vaultstream':{'golang.org/x/crypto':'v0.55.0','golang.org/x/sys':'v0.47.0','golang.org/x/term':'v0.45.0','filippo.io/edwards25519':'v1.2.0','filippo.io/hpke':'v0.4.0','filippo.io/nistec':'v0.0.4'}}[alias]
 recipe=src/'go';recipe.mkdir(exist_ok=True)
 (recipe/'go.mod').write_text('module example.invalid/forgebench-deps\n\ngo 1.27.0\n\nrequire (\n'+''.join(k+' '+v+'\n' for k,v in mods.items())+')\n')
 env={**os.environ,'GOPROXY':'off','GOSUMDB':'off','GOWORK':'off','CGO_ENABLED':'0','GOTOOLCHAIN':'local'}
 # Only seed dependency metadata and module payloads enumerated from this independent recipe.
 try: raw=call(['go','mod','download','-json','all'],recipe,env)
 except (RuntimeError,subprocess.TimeoutExpired):
  env['GOPROXY']='https://proxy.golang.org';env['GOSUMDB']='sum.golang.org'
  raw=call(['go','mod','download','-json','all'],recipe,env,300)
 rows=[];txt=raw.decode().lstrip();dec=json.JSONDecoder()
 while txt:
  d,n=dec.raw_decode(txt);rows.append(d);txt=txt[n:].lstrip()
 cache=Path(call(['go','env','GOMODCACHE'],recipe).decode().strip())
 sources={}
 for m in rows:
  name=m['Path'].lower()
  assert not any(v in name for v in ('filippo.io/age','/filosottile/age','/yourselfhosted/slash','jsoncrack','c2sp/cctv'))
  if 'Error' in m:raise RuntimeError(m['Error'])
  for field in ['Info','GoMod','Zip']:
   file=Path(m[field]);sources[file.relative_to(cache).as_posix()]=file
  z=Path(m['Zip']).with_suffix('.ziphash')
  if z.is_file():sources[z.relative_to(cache).as_posix()]=z
  verlist=Path(m['GoMod']).parent/'list'
  # No unrelated cached version listings or full host cache.
 with tarfile.open(src/'go-cache.tar','w') as tar:
  for path,f in sources.items():tar.add(f,arcname=path,recursive=False)
 if os.environ.get('FORGEBENCH_PREPARE_ONLY')=='1':
  (src/'go-packages.json').write_text(json.dumps([{k:m.get(k) for k in ['Path','Version','Sum','GoModSum']} for m in rows],indent=2));return
 destination='/opt/worker-root/home/worker/go/pkg/mod'
 wsl(['/bin/mkdir','-p',destination])
 with (src/'go-cache.tar').open('rb') as t:wsl(['/bin/tar','-xf','-','-C',destination],file=t)
 wsl(['/bin/chown','-R','17001:17001','/opt/worker-root/home/worker/go'])
 receipt=[{k:m.get(k) for k in ['Path','Version','Sum','GoModSum']} for m in rows]
 (src/'go-packages.json').write_text(json.dumps(receipt,indent=2));print('Go approved packages',len(rows),flush=True)
def download(url,f):
 call(['curl.exe','-fLsS','--retry','1','--connect-timeout','10','--max-time','150','--proto','=https','--proto-redir','=https','-o',str(f),url],r,timeout=300)
def js():
 deps={'react':'19.3.1','react-dom':'19.3.1','typescript':'5.9.3','vite':'8.3.8','@types/react':'19.3.0','@types/react-dom':'19.3.0','@types/node':'26.6.6'}
 if alias=='shortmark':deps.update({'qrcode':'1.5.4','@types/qrcode':'1.5.5','chart.js':'4.5.1'})
 if alias=='graphlens':deps.update({'yaml':'2.8.1','papaparse':'5.5.3','@types/papaparse':'5.3.16','fast-xml-parser':'5.2.5','@dagrejs/dagre':'1.1.5'})
 work=src/'npm';work.mkdir(exist_ok=True);(work/'package.json').write_text(json.dumps({'name':'forgebench-approved-deps','version':'0.0.0','private':True,'dependencies':deps},indent=2))
 (work/'empty.npmrc').write_text('');env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE','APPDATA','COMSPEC','PATHEXT','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','ALL_PROXY')}
 env.update({'NPM_CONFIG_USERCONFIG':str(work/'empty.npmrc'),'NPM_CONFIG_GLOBALCONFIG':str(work/'system.npmrc'),'NPM_CONFIG_CACHE':str(area/' npm-cache'.strip())})
 call([shutil.which('npm.cmd'),'install','--package-lock-only','--ignore-scripts','--no-audit','--no-fund','--no-update-notifier','--registry=https://registry.npmjs.org','--platform=linux','--arch=x64','--libc=glibc','--fetch-retries=1'],work,env,340)
 lock=json.loads((work/'package-lock.json').read_text());inventory=[]
 packages=[]
 for name,info in lock['packages'].items():
  if not name:continue
  def allowed(filters,expected):return not filters or ('!'+expected not in filters and (all(v.startswith('!') for v in filters) or expected in filters))
  if not all(allowed(info.get(key),val) for key,val in [('os','linux'),('cpu','x64'),('libc','glibc')]):continue
  assert name.startswith('node_modules/') and '..' not in name and info['resolved'].startswith('https://registry.npmjs.org/');packages.append((name,info))
 artifacts=area/'npm-artifacts';artifacts.mkdir(exist_ok=True)
 def obtain(pair):
  name,info=pair;integ=info['integrity'].split()[0];algo,expected=integ.split('-',1);digest=base64.b64decode(expected).hex();f=artifacts/(digest+'.tgz')
  if not f.is_file():download(info['resolved'],f)
  with f.open('rb') as fh:assert hashlib.file_digest(fh,algo).hexdigest()==digest
  return name,info,f
 with concurrent.futures.ThreadPoolExecutor(6) as ex:files=list(ex.map(obtain,packages))
 with tarfile.open(src/'frontend-closure.tar','w') as out:
  bins=set()
  for name,v,f in files:
   binspec={}
   with tarfile.open(f,'r:gz') as inside:
    for entry in inside:
     parts=Path(entry.name).parts
     if len(parts)<2:continue
     assert '..' not in parts and not entry.issym() and not entry.islnk()
     nm='/'.join(parts[1:]);entry.name=name+'/'+nm
     if nm=='package.json' and entry.isfile():
      m=json.loads(inside.extractfile(entry).read());binspec=m.get('bin',{});binspec={m['name'].split('/')[-1]:binspec} if isinstance(binspec,str) else binspec
     out.addfile(entry,inside.extractfile(entry) if entry.isfile() else None)
   for binary,filepath in binspec.items():
    if '/' in binary or binary in bins:continue
    bins.add(binary);ti=tarfile.TarInfo('node_modules/.bin/'+binary);ti.type=tarfile.SYMTYPE;ti.linkname='../'+name.removeprefix('node_modules/')+'/'+filepath.removeprefix('./');out.addfile(ti)
   inventory.append({'path':name,'version':v['version'],'integrity':v['integrity']})
 if os.environ.get('FORGEBENCH_PREPARE_ONLY')=='1':
  (src/'node-packages.json').write_text(json.dumps(inventory,indent=2));return
 with (src/'frontend-closure.tar').open('rb') as t:wsl(['/bin/tar','-xf','-','-C','/opt/worker-root'],file=t)
 (src/'node-packages.json').write_text(json.dumps(inventory,indent=2));print('Node approved packages',len(files),flush=True)
def pnpm():
 if os.environ.get('FORGEBENCH_PREPARE_ONLY')=='1':return
 meta=area/'pnpm.json';file=area/'pnpm-package.tgz';download('https://registry.npmjs.org/pnpm/10.31.0',meta);d=json.loads(meta.read_text())['dist'];download(d['tarball'],file)
 algo,s=d['integrity'].split('-',1);assert base64.b64encode(hashlib.file_digest(file.open('rb'),algo).digest()).decode()==s
 dest='/opt/worker-root/usr/local/lib/pnpm';wsl(['/bin/mkdir','-p',dest])
 with file.open('rb') as f:wsl(['/bin/tar','-xz','--strip-components=1','-C',dest],file=f)
 wsl(['/bin/ln','-sf','../lib/pnpm/bin/pnpm.cjs','/opt/worker-root/usr/local/bin/pnpm']);print('pnpm 10.31.0',flush=True)
jobs=([go] if alias=='vaultstream' else [js,pnpm] if alias=='graphlens' else [go,js,pnpm])
with concurrent.futures.ThreadPoolExecutor(3) as ex:
 for f in [ex.submit(x) for x in jobs]:f.result()

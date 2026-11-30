from pathlib import Path
import sys,os,json,subprocess,hashlib,time,datetime,shutil,tarfile,io,struct
base=Path(__file__).resolve().parent
evidence=base.parent/'chief-development/evidence/phase-4/a0'
evidence.mkdir(exist_ok=True,parents=True)
case=sys.argv[1];stage=sys.argv[2];assert case in ('shortmark','graphlens','vaultstream') and stage in ('A','B') and (base/'active-case').read_text()==case
out=evidence/case;out.mkdir(parents=True,exist_ok=True);repo=base/'candidates'/(case+'.git');repo.parent.mkdir(exist_ok=True);runner=base/'runs'/case
distro=json.loads((base/'instance.json').read_text())['distro']
guest=['wsl.exe','-d',distro,'--user','root','--cd','/','--exec','/usr/local/libexec/enter-worker']
env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
def grun(cmd,timeout=160,stdin=None):
 try:
  p=subprocess.run(guest+['/usr/bin/timeout','--kill-after=2',str(timeout-8),*cmd],input=stdin,capture_output=True,env=env,timeout=timeout)
  stderr=p.stderr
  if stderr.startswith(b'w\0s\0l\0:'):stderr=stderr.split(b'\n\0',1)[-1]
  return p.returncode,p.stdout,stderr
 except subprocess.TimeoutExpired as x:return 124,x.stdout or b'',x.stderr or b''
def git(args,stdin=None):
 p=subprocess.run(['git','--git-dir='+str(repo),*args],capture_output=True,input=stdin,timeout=140)
 if p.returncode:raise RuntimeError(p.stderr.decode(errors='replace')[-300:])
 return p.stdout.strip()
def clock():return datetime.datetime.now(datetime.timezone.utc).isoformat()
def digest(b):return hashlib.sha256(b).hexdigest()
def dump(path,obj):path.write_text(json.dumps(obj,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
if not repo.exists():subprocess.run(['git','init','--bare',str(repo)],capture_output=True,check=True)
git(['config','user.name','ForgeBench evaluator']);git(['config','user.email','evaluator@example.invalid'])
src="""
import os,tarfile,sys,stat
skip={'node_modules','.git','dist','build','coverage','.cache','.pnpm-store','.vite','__pycache__'}
with tarfile.open(fileobj=sys.stdout.buffer,mode='w|') as t:
 total=0
 for d,ds,fs in os.walk('/work',followlinks=False):
  ds[:]=sorted(x for x in ds if x not in skip and not os.path.islink(os.path.join(d,x)))
  for fname in sorted(fs):
   p=os.path.join(d,fname);mode=os.lstat(p)
   if not stat.S_ISREG(mode.st_mode) or mode.st_size>12*1024*1024 or fname.endswith(('.db','.sqlite','.sqlite3','.db-journal','.log','.pyc','.exe','.tsbuildinfo')):continue
   with open(p,'rb') as f:
    if f.read(4)==b'\\x7fELF':continue
    f.seek(0);name=os.path.relpath(p,'/work');ti=tarfile.TarInfo(name);ti.mode=0o755 if mode.st_mode&0o111 else 0o644;ti.size=mode.st_size
    total+=ti.size
    if total>192*1024*1024:raise RuntimeError('source export size ceiling')
    t.addfile(ti,f)
"""
rc,data,err=grun(['/usr/bin/python3','-c',src],100);assert rc==0,err[-400:]
with tarfile.open(fileobj=io.BytesIO(data)) as archive:
 entries=[];blobs={}
 for member in archive:
  name=member.name
  if not member.isfile() or any(part in ('','.','..','.git') for part in name.split('/')) or name.startswith('/') or '\0' in name or '\\' in name:raise ValueError('untrusted path')
  body=archive.extractfile(member).read();oid=git(['hash-object','-w','--stdin'],body).decode();mode='100755' if member.mode&0o111 else '100644';entries.append(f'{mode} {oid}\t{name}\0'.encode());blobs[name]=body
git(['read-tree','--empty']);git(['update-index','-z','--index-info'],b''.join(entries));tree=git(['write-tree']).decode()
parent=git(['rev-parse','refs/heads/stage-A']).decode() if stage=='B' else None
sha=git(['commit-tree',tree,*(['-p',parent] if parent else []),'-m','A0 '+case+' stage '+stage+' frozen']).decode()
git(['update-ref','refs/heads/stage-'+stage,sha]);git(['bundle','create',str(out/(case+'-'+stage+'.bundle')),'refs/heads/stage-'+stage]);git(['bundle','verify',str(out/(case+'-'+stage+'.bundle'))])
logdir=out/('checks-'+stage);logdir.mkdir(exist_ok=True);checks=[]
def check(cwd,argv):
 n=len(checks)+1;before=time.monotonic();rc,stdout,stderr=grun(['/bin/sh','-c','cd "$1"; shift; exec "$@"','_',cwd,*argv],128)
 log=(stdout+stderr)[-200000:];p=logdir/f'{n:02d}.log';p.write_bytes(log)
 checks.append({'cwd':cwd,'argv':argv,'exit':rc,'wallSec':round(time.monotonic()-before,2),'logSha256':digest(log),'log':p.relative_to(out).as_posix()})
mods=[str(Path(p).parent).replace('\\','/') for p in blobs if p.endswith('go.mod')];pkgs=[(str(Path(p).parent).replace('\\','/'),json.loads(v)) for p,v in blobs.items() if p.endswith('package.json') and not p.startswith('.')]
if not mods and case in ('shortmark','vaultstream'):check('/work',['go','build','./...'])
for m in mods:
 wd='/work' if m=='.' else '/work/'+m
 for cmd in ('build','vet','test'):check(wd,['go',cmd,'./...'])
for folder,pkg in pkgs:
 wd='/work' if folder=='.' else '/work/'+folder;scripts=pkg.get('scripts',{})
 if 'build' in scripts:check(wd,['pnpm','run','build'])
 if 'test' in scripts:check(wd,['pnpm','run','test'])
 if 'tsconfig.json' in blobs or folder+'/tsconfig.json' in blobs:check(wd,['/node_modules/.bin/tsc','--noEmit','--strict','--noUncheckedIndexedAccess'])
if case=='vaultstream' and mods:check('/work',['python3','/public/05_PUBLIC_SMOKE_CHECK.py'])
if not pkgs and case in ('shortmark','graphlens'):check('/work',['pnpm','run','build'])
if case=='graphlens' and pkgs and any(c['argv']==['pnpm','run','build'] and c['exit']==0 for c in checks):
 before=time.monotonic();p=subprocess.run([sys.executable,str(base/'graph-public-smoke.py'),stage],capture_output=True,timeout=150)
 log=p.stdout+p.stderr;save=logdir/'public-smoke.log';save.write_bytes(log)
 checks.append({'cwd':'<isolated Chromium fixture>','argv':['Chromium','05_PUBLIC_SMOKE_CHECK.mjs'],'exit':p.returncode,'wallSec':round(time.monotonic()-before,2),'logSha256':digest(log),'log':save.relative_to(out).as_posix()})
receipt={'target':case,'stage':stage,'snapshotUtc':clock(),'candidateGitSha':sha,'sourceTree':tree,'parentA':parent,'sourceFiles':len(blobs),'sourceBytes':sum(map(len,blobs.values())),'commands':checks,'grade':'not scored; independent build/unit pre-checks only','bundle':case+'-'+stage+'.bundle','providerRuntime':'WSL2/Linux isolated tools; Windows runtime gates are not implied'}
dump(out/('stage-'+stage+'.json'),receipt);print(case,stage,sha,len(blobs),[(c['argv'],c['exit']) for c in checks],flush=True)

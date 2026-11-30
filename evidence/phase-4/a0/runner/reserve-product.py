from pathlib import Path
import argparse,os,json,re,sys,subprocess,time,datetime
b=Path(__file__).resolve().parent;p=argparse.ArgumentParser();p.add_argument('--session',required=True);p.add_argument('--arm',choices=['A1','A2','contract-test'],required=True);p.add_argument('--target',choices=['shortmark','vaultstream','graphlens','none'],required=True);a=p.parse_args()
assert re.fullmatch(r'[a-z][a-z0-9-]{0,47}',a.session)
if a.arm!='contract-test' and a.target=='none':raise ValueError('A campaign arm must identify its target')
r=b/'reservations';r.mkdir(exist_ok=True);manifest=r/'active.json'
from product_lock import exclusive
with exclusive(r/'lease.lock'):
 if manifest.exists():
  v=json.loads(manifest.read_text())
  if (v['productSession'],v['arm'],v['target'])==(a.session,a.arm,a.target):print('existing reservation');sys.exit(0)
  raise ValueError('Another product reservation is still active; release its lease before switching')
 active=(b/'active-case').read_text().strip()
 if active in ('shortmark','graphlens','vaultstream') and not (b.parent/'chief-development/evidence/phase-4/a0'/active/'summary.json').is_file():raise ValueError('A0 has not archived the active subject')
 d=json.loads((b/'instance.json').read_text())['distro'];w=['wsl.exe','-d',d,'--user','root','--cd','/','--exec']
 env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
 def run(cmd,stdin=None):subprocess.run(cmd,env=env,input=stdin,capture_output=True,check=True,timeout=150)
 slot='product-'+a.session
 run(w+['/bin/sh','-ec','j=/opt/worker-root; test "$(readlink -f "$j")" = "$j"; old="/opt/forgebench-runs/product-reserve-$1"; mkdir "$old"; for pair in work public home/worker; do mv "$j/$pair" "$old/$(basename "$pair")"; mkdir -p "$j/$pair"; done; if test -d "$j/node_modules"; then mv "$j/node_modules" "$old/node_modules"; fi; chown 17001:17001 "$j/work" "$j/home/worker"; chmod 700 "$j/work" "$j/home/worker"; chmod 755 "$j/public"','_',a.session+'-'+str(int(time.time()))])
 (b/'active-case').write_text(slot)
 if a.target!='none':
  import io,tarfile
  buf=io.BytesIO()
  with tarfile.open(fileobj=buf,mode='w') as tf:
   for f in sorted((b.parent/'a0-preflight/public'/a.target).iterdir()):
    t=tarfile.TarInfo(f.name);t.mode=0o444;t.size=f.stat().st_size
    with f.open('rb') as fi:tf.addfile(t,fi)
  run(w+['tar','-xf','-','-C','/opt/worker-root/public'],buf.getvalue())
  deps=b/'tooling'/a.target
  if (deps/'frontend-closure.tar').exists():
   with (deps/'frontend-closure.tar').open('rb') as fi:subprocess.run(w+['tar','-xf','-','-C','/opt/worker-root'],stdin=fi,env=env,capture_output=True,timeout=160,check=True)
  if (deps/'go-cache.tar').exists():
   dest='/opt/worker-root/home/worker/go/pkg/mod';run(w+['mkdir','-p',dest])
   with (deps/'go-cache.tar').open('rb') as fi:subprocess.run(w+['tar','-xf','-','-C',dest],stdin=fi,env=env,capture_output=True,timeout=160,check=True)
   run(w+['chown','-R','17001:17001','/opt/worker-root/home/worker/go'])
 v={'productSession':a.session,'target':a.target,'arm':a.arm,'activatedUtc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'namespaceOwner':slot,'allowedSlot':a.session}
 temp=r/'active.new';temp.write_text(json.dumps(v,indent=2));temp.replace(manifest);print(json.dumps(v))

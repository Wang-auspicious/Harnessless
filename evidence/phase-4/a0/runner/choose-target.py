import json,os,pathlib,sys,subprocess,tarfile,io,datetime
base=pathlib.Path(__file__).resolve().parent; alias=sys.argv[1]; assert alias in ('shortmark','graphlens','vaultstream')
metadata=json.loads((base/'instance.json').read_text()); dist=metadata['distro'];assert dist.startswith('ForgeBenchProbe-')
root=base.parent.parent; env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
trusted=['wsl.exe','-d',dist,'--user','root','--cd','/','--exec']
def run(args,**kw):
 p=subprocess.run(trusted+args,env=env,capture_output=True,timeout=45,**kw)
 if p.returncode:raise RuntimeError(str(p.stdout[-150:])+str(p.stderr[-200:]))
 return p.stdout
active=base/'active-case';last=active.read_text().strip() if active.exists() else 'preflight'
if alias==last:raise SystemExit('target already selected')
stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
run(['/bin/sh','-ec','j=/opt/worker-root; except=/opt/forgebench-runs/"$1"; mkdir -p "$except"; if test -d "$j/node_modules"; then mv "$j/node_modules" "$except/node_modules"; fi; for d in work public home/worker; do dst="$except/$(basename "$d")"; test ! -e "$dst"; mv "$j/$d" "$dst"; mkdir -p "$j/$d"; done; chown 17001:17001 "$j/work" "$j/home/worker"; chmod 700 "$j/work" "$j/home/worker"; chmod 755 "$j/public"','_',last+'-'+stamp])
buf=io.BytesIO()
with tarfile.open(fileobj=buf, mode='w') as t:
 for f in sorted((base.parent/'a0-preflight/public'/alias).iterdir()):
  a=tarfile.TarInfo(f.name);a.mode=0o444;a.size=f.stat().st_size
  with f.open('rb') as fi:t.addfile(a,fi)
run(['/bin/tar','-x','-C','/opt/worker-root/public'],input=buf.getvalue());active.write_text(alias);print('fresh project:',alias)

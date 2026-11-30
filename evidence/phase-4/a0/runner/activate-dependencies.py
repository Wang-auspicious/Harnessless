from pathlib import Path
import json,sys,subprocess,os
base=Path(__file__).resolve().parent;a=sys.argv[1]; assert (base/'active-case').read_text()==a
src=base/'tooling'/a;d=json.loads((base/'instance.json').read_text())['distro'];cmd=['wsl.exe','-d',d,'--user','root','--cd','/','--exec']
def run(args,fi=None):
 p=subprocess.run(cmd+args,stdin=fi,capture_output=True,timeout=140,env={**{k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')},'WSLENV':''})
 if p.returncode:raise RuntimeError(p.stderr.decode(errors='replace')[-220:])
if a in ('graphlens','shortmark'):
 with (src/'frontend-closure.tar').open('rb') as fi:run(['/bin/tar','-xf','-','-C','/opt/worker-root'],fi)
if a in ('vaultstream','shortmark'):
 home='/opt/worker-root/home/worker/go/pkg/mod';run(['/bin/mkdir','-p',home])
 with (src/'go-cache.tar').open('rb') as fi:run(['/bin/tar','-xf','-','-C',home],fi)
 run(['/bin/chown','-R','17001:17001','/opt/worker-root/home/worker/go'])
run(['/usr/local/libexec/enter-worker','/usr/bin/git','init','-q','/work'])
run(['/usr/local/libexec/enter-worker','/usr/bin/git','-C','/work','config','core.autocrlf','false'])
run(['/usr/local/libexec/enter-worker','/usr/bin/git','-C','/work','config','user.name','Single coding agent'])
run(['/usr/local/libexec/enter-worker','/usr/bin/git','-C','/work','config','user.email','candidate@example.invalid'])
print(a,'approved dependency closure installed')

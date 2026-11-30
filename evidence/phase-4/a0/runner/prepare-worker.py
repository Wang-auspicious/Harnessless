from pathlib import Path
import subprocess,sys,json,os,shutil,lzma,datetime,tarfile,io,hashlib
r=Path(__file__).resolve().parent; name=json.loads((r/'instance.json').read_text())['distro']
assert name.startswith('ForgeBenchProbe-')
args=['wsl.exe','--distribution',name,'--user','root','--cd','/','--exec']
env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
def run(cmd,**opts):
 p=subprocess.run(args+cmd,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=160,**opts)
 if p.returncode:raise RuntimeError('Guest setup failed '+str(cmd[:3])+' '+str(p.returncode)+' '+p.stderr.decode('utf8','replace').replace('\x00','')[-260:])
 return p.stdout
run(['/bin/mkdir','-p','/opt/worker-root','/usr/local/libexec'])
def unpack(cmd,src):
 with src.open('rb') as f: run(cmd,stdin=f)
 print('installed',src.name,flush=True)
unpack(['/bin/tar','--numeric-owner','-xz','-C','/opt/worker-root'],r/'ubuntu-base-24.04.5-base-amd64.tar.gz')
run(['/bin/mkdir','-p','/opt/worker-root/usr/local','/opt/worker-root/work','/opt/worker-root/home/worker','/opt/worker-root/public'])
unpack(['/bin/tar','-xz','-C','/opt/worker-root/usr/local'],r/'go1.27.0.linux-amd64.tar.gz')
with lzma.open(r/'node-v24.13.1-linux-x64.tar.xz','rb') as s,(r/'node.tar').open('wb') as w:shutil.copyfileobj(s,w)
unpack(['/bin/tar','-x','--strip-components=1','-C','/opt/worker-root/usr/local'],r/'node.tar')
# All public material is copied by value. No host volume is mounted.
with tarfile.open(r/'public.tar','w') as t:
 for f in sorted((r.parent/'a0-preflight/public').glob('vaultstream/*')):
  a=tarfile.TarInfo(f.name);a.mode=0o444;a.size=f.stat().st_size
  with f.open('rb') as src:t.addfile(a,src)
unpack(['/bin/tar','-x','-C','/opt/worker-root/public'],r/'public.tar')
run(['/bin/sh','-ec',"""j=/opt/worker-root
mkdir -p "$j/dev" "$j/proc" "$j/tmp" "$j/work" "$j/home/worker"
printf 'worker:x:17001:17001::/home/worker:/bin/bash\n' >>"$j/etc/passwd"
printf 'worker:x:17001:\n' >>"$j/etc/group"
chown 17001:17001 "$j/work" "$j/home/worker"
chmod 700 "$j/work" "$j/home/worker"
printf '127.0.0.1 localhost\n' >"$j/etc/hosts"
"""])
init="""#!/bin/sh
set -eu
j=/opt/worker-root
mount --make-rprivate /
read -r hostpid unused </proc/self/stat
mount -t proc -o nosuid,noexec,nodev,hidepid=2 proc "$j/proc"
mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs "$j/tmp"
mount -t tmpfs -o nosuid,noexec,mode=755 tmpfs "$j/dev"
for spec in 'null 3' 'zero 5' 'random 8' 'urandom 9'; do set -- $spec; mknod -m 666 "$j/dev/$1" c 1 "$2"; done
ln -s /proc/self/fd "$j/dev/fd"
printf '%s\n' "$hostpid" >/run/forgebench-worker.pid
exec chroot "$j" /usr/bin/sleep infinity
"""
enter="""#!/bin/sh
set -eu
p=$(cat /run/forgebench-worker.pid)
case "$p" in ''|*[!0-9]*) exit 125;; esac
test "$(readlink "/proc/$p/root")" = /opt/worker-root
exec /usr/bin/nsenter --target "$p" --mount --net --pid /usr/sbin/chroot /opt/worker-root /usr/bin/setpriv --no-new-privs --reuid=17001 --regid=17001 --clear-groups --bounding-set=-all --inh-caps=-all --ambient-caps=-all /usr/bin/env -i HOME=/home/worker USER=worker GOENV=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 GOMAXPROCS=2 GOFLAGS=-p=1 UV_THREADPOOL_SIZE=2 GOCACHE=/home/worker/go-build XDG_CACHE_HOME=/home/worker/cache PATH=/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin LC_ALL=C.UTF-8 /bin/sh -c 'cd /work && exec "$@"' _ "$@"
"""
for file,content in [('init-worker',init),('enter-worker',enter)]:
 run(['/bin/sh','-ec','cat >"$1"; chmod 0755 "$1"','_', '/usr/local/libexec/'+file],input=content.encode())
log=(r/'guest-init.log').open('wb')
sysproc=subprocess.Popen(args+['/usr/bin/unshare','--mount','--net','--pid','--fork','--kill-child','/usr/local/libexec/init-worker'],stdin=subprocess.DEVNULL,stdout=log,stderr=log,env=env,creationflags=subprocess.CREATE_NO_WINDOW)
(r/'controller.json').write_text(json.dumps({'wslHostPid':sysproc.pid,'distro':name}),encoding='utf8')
import time
for i in range(20):
 try:
  got=run(['/usr/local/libexec/enter-worker','/bin/sh','-c','id; go version; node --version; grep -E "Cap(Eff|Bnd)|NoNewPrivs" /proc/self/status'])
  print(got.decode().strip()); break
 except RuntimeError as e:
  time.sleep(.25)
else:raise RuntimeError('namespace not ready; check guest-init.log')

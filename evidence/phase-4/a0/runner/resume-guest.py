import pathlib,subprocess,os,json,time,sys
base=pathlib.Path(__file__).resolve().parent;meta=json.loads((base/'instance.json').read_text());dist=meta['distro']
assert dist.startswith('ForgeBenchProbe-') and pathlib.Path(meta['location']).resolve()==(base/'instance'/dist).resolve()
args=['wsl.exe','-d',dist,'--user','root','--cd','/','--exec']
env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
def wslrun(*cmd):return subprocess.run(args+list(cmd),capture_output=True,env=env,timeout=25)
if wslrun('/usr/local/libexec/enter-worker','/bin/true').returncode==0:
 print('Existing isolation namespace ready');raise SystemExit(0)
with (base/'guest-init.log').open('ab') as log:
 p=subprocess.Popen(args+['/usr/bin/unshare','--mount','--net','--pid','--fork','--kill-child','/usr/local/libexec/init-worker'],env=env,creationflags=subprocess.CREATE_NO_WINDOW,stdin=subprocess.DEVNULL,stdout=log,stderr=log)
for _ in range(30):
 time.sleep(.4)
 if wslrun('/usr/local/libexec/enter-worker','/bin/true').returncode==0:break
else:raise RuntimeError('Failed to restore isolated worker namespace')
pid=wslrun('/bin/cat','/run/forgebench-worker.pid').stdout.decode().strip();assert pid.isdigit()
if wslrun('/usr/bin/test','-x','/opt/worker-root/sbin/ifconfig').returncode==0:
 assert wslrun('/usr/bin/nsenter','--target',pid,'--net','/usr/sbin/chroot','/opt/worker-root','/sbin/ifconfig','lo','127.0.0.1','up').returncode==0
(base/'controller.json').write_text(json.dumps({'wslHostPid':p.pid,'distro':dist}));print('Isolated Linux worker resumed; no other distro touched')

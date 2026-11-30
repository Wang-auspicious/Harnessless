from pathlib import Path
import tarfile,io,subprocess,json,secrets,os,datetime
r=Path(__file__).resolve().parent; distro='ForgeBenchProbe-'+secrets.token_hex(4)
location=r/'instance'/distro;location.mkdir(parents=True)
registered=subprocess.run(['wsl.exe','--list','--quiet'],capture_output=True).stdout.decode('utf-16-le','replace')
assert distro not in registered and location.is_relative_to(r)
name='ubuntu-base-24.04.5-base-amd64.tar.gz'
conf=b'[automount]\nenabled=false\nmountFsTab=false\n[interop]\nenabled=false\nappendWindowsPath=false\n[boot]\nsystemd=false\n[network]\ngenerateResolvConf=false\ngenerateHosts=false\n'
out=r/'bootstrap.tar'
with tarfile.open(r/name,'r:gz') as src,tarfile.open(out,'w') as dst:
 for m in src:
  if m.name.lstrip('./')=='etc/wsl.conf':continue
  dst.addfile(m,src.extractfile(m) if m.isfile() else None)
 f=tarfile.TarInfo('etc/wsl.conf');f.size=len(conf);f.mode=0o644;dst.addfile(f,io.BytesIO(conf))
(r/'instance.json').write_text(json.dumps({'distro':distro,'location':str(location),'created':datetime.datetime.now(datetime.timezone.utc).isoformat()}))
p=subprocess.run(['wsl.exe','--import',distro,str(location),str(out),'--version','2'],capture_output=True,timeout=160)
print('import exit',p.returncode,flush=True)
if p.returncode: print(p.stdout[:420],p.stderr[:180]);p.check_returncode()
args=['wsl.exe','-d',distro,'--user','root','--cd','/','--exec']
p=subprocess.run([*args,'/bin/sh','-c','id; command -v unshare setpriv chroot bash; cat /etc/os-release | head -3; test ! -e /mnt/d; test ! -e /mnt/c; cat /etc/wsl.conf'],capture_output=True,timeout=35)
print(p.stdout.decode(errors='replace')[:500],p.returncode);p.check_returncode()

import os,pathlib,subprocess,hashlib,lzma,re,json,concurrent.futures,urllib.parse
base=pathlib.Path(__file__).resolve().parent;q=base/'ubuntu-packages';q.mkdir(exist_ok=True);d=json.loads((base/'instance.json').read_text())['distro']
env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE')};env['WSLENV']=''
def ws(args,src=None,data=None):
 p=subprocess.run(['wsl.exe','-d',d,'--user','root','--cd','/','--exec',*args],stdin=src,input=data,capture_output=True,env=env,timeout=65)
 if p.returncode:raise RuntimeError(str(p.returncode)+' '+(p.stdout+p.stderr).decode(errors='replace')[-350:])
 return p.stdout
def dl(url,file):
 if not file.exists():
  pp=file.with_suffix(file.suffix+'.part')
  p=subprocess.run(['curl.exe','-fLsS','--connect-timeout','10','--max-time','90','--retry','1','-o',str(pp),url],capture_output=True,timeout=200)
  if p.returncode:raise RuntimeError(url+' download error '+str(p.returncode))
  pp.replace(file)
def send(file,path):
 with file.open('rb') as f:ws(['/bin/sh','-c','cat > "$1"','_',path],src=f)
registry='https://archive.ubuntu.com/ubuntu'
def index(suite):
 release=q/(suite+'-InRelease');dl(registry+'/dists/'+suite+'/InRelease',release)
 signed='/tmp/forgebench-'+suite+'-InRelease'
 send(release,signed);ws(['/usr/bin/gpgv','--keyring','/usr/share/keyrings/ubuntu-archive-keyring.gpg',signed])
 packages=q/(suite+'-Packages.xz');fn='main/binary-amd64/Packages.xz';dl(registry+'/dists/'+suite+'/'+fn,packages)
 sums=re.search(r'(?ms)^SHA256:\n(.*?)(?=^[A-Z][A-Z0-9]+:|^-----BEGIN PGP)',release.read_text()).group(1)
 sha=next(line.split()[0] for line in sums.splitlines() if len(line.split())==3 and line.split()[2]==fn);assert hashlib.file_digest(packages.open('rb'),'sha256').hexdigest()==sha
 un=q/(suite+'-Packages');un.write_bytes(lzma.decompress(packages.read_bytes()))
 send(un,'/var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_'+suite+'_main_binary-amd64_Packages')
 send(release,'/var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_'+suite+'_InRelease')
 return un
with concurrent.futures.ThreadPoolExecutor(2) as ex:indexes=list(ex.map(index,['noble','noble-updates']))
pins={}
for file in indexes:
 for para in file.read_text(errors='replace').split('\n\n'):
  url=re.search(r'(?m)^Filename: (.+)$',para);sha=re.search(r'(?m)^SHA256: (.+)$',para)
  if url and sha:pins[url[1]]=sha[1]
cmd=['/usr/bin/apt-get','-o','Dir::Etc::sourcelist=/tmp/forgebench.sources.list','-o','Dir::Etc::sourceparts=-','--print-uris','--yes','--no-install-recommends','--download-only','install','git','python3','net-tools']
ws(['/bin/sh','-c','cat >/tmp/forgebench.sources.list'],data=('deb '+registry+' noble main\ndeb '+registry+' noble-updates main\n').encode())
plan=ws(cmd).decode();urls=re.findall(r"(?m)^'([^']+)'",plan)
if not urls:raise RuntimeError('apt supplied no package URIs '+plan[-200:])
def package(url):
 rel=urllib.parse.unquote(url.removeprefix(registry+'/'));assert rel in pins;file=q/pathlib.PurePosixPath(rel).name;dl(url,file)
 assert hashlib.file_digest(file.open('rb'),'sha256').hexdigest()==pins[rel]
 return file
with concurrent.futures.ThreadPoolExecutor(6) as ex:debs=list(ex.map(package,urls))
for f in debs:
 with f.open('rb') as data:ws(['/usr/bin/dpkg-deb','-x','-','/opt/worker-root'],src=data)
print('official archive debs',len(debs),flush=True)
# Packages with legacy /bin and /sbin trees must preserve the Ubuntu merged-/usr layout.
ws(['/bin/sh','-ec',"""j=/opt/worker-root
test "$(readlink -f "$j")" = "$j"
mkdir -p /opt/forgebench-usrmerge
for k in bin sbin lib lib64; do
 if test -d "$j/$k" && ! test -L "$j/$k" && test -d "$j/usr/$k"; then
  cp -a "$j/$k/." "$j/usr/$k/"
  mv "$j/$k" "/opt/forgebench-usrmerge/$k-$(date +%s)"
  ln -s "usr/$k" "$j/$k"
 fi
done
"""])
p='/opt/worker-root'; hostpid=ws(['/bin/cat','/run/forgebench-worker.pid']).decode().strip()
ws(['/usr/bin/nsenter','--target',hostpid,'--net','/usr/sbin/chroot',p,'/sbin/ifconfig','lo','127.0.0.1','up'])
result=ws(['/usr/local/libexec/enter-worker','/bin/sh','-ec','git --version; python3 --version; /usr/sbin/ifconfig lo | head -2; python3 -c "import socket;s=socket.socket();s.bind((\x27127.0.0.1\x27,0));print(\x27loopback verified\x27)"'])
print(result.decode())
(q/'receipt.json').write_text(json.dumps({'files':[{'file':f.name,'sha256':hashlib.file_digest(f.open('rb'),'sha256').hexdigest()} for f in debs],'proof':result.decode()},indent=2))

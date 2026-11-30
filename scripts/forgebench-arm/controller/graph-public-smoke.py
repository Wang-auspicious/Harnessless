from pathlib import Path
import io,tarfile,subprocess,sys,os,json,hashlib,ctypes
base = Path(__file__).resolve().parent
case = 'graphlens'
stage = sys.argv[1]
assert stage in ('A','B')
guest_root = '/work'
if len(sys.argv) == 4:
    slot, output = sys.argv[2:]
    binding = json.loads((base/'reservations/active.json').read_text())
    if (binding['allowedSlot'] != slot or binding['target'] != case or
        binding['namespaceOwner'] != (base/'active-case').read_text().strip()):
        raise ValueError('This gate requires the active graphlens reservation')
    guest_root += '/' + slot
    out = Path(output).resolve()
else:
    assert len(sys.argv) == 2 and (base/'active-case').read_text().strip() == case
    out = base.parent/'chief-development/evidence/phase-4/a0'/case/('checks-'+stage)
out.mkdir(exist_ok=True,parents=True)
fixture = out/'browser-assets'
blob = fixture/'blobs'
blob.mkdir(exist_ok=True,parents=True)
d = json.loads((base/'instance.json').read_text())['distro']
class Mem(ctypes.Structure):_fields_=[('length',ctypes.c_uint32),('load',ctypes.c_uint32)]+[(n,ctypes.c_uint64) for n in ('tot','avail','a','b','c','d','e')]
m=Mem();m.length=ctypes.sizeof(m);ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
if m.avail<384*2**20:
 print('Host is below 384MiB physical memory. Chromium not started.');sys.exit(75)
guest=['wsl.exe','-d',d,'--user','root','--cd','/','--exec','/usr/local/libexec/enter-worker']
src="""import pathlib,tarfile,sys
w=pathlib.Path(sys.argv[1]);choices=[p for p in w.rglob('index.html') if p.is_file() and not p.is_symlink() and not any(v in ('node_modules','.git') for v in p.parts) and any(v in ('dist','build','out') for v in p.parts)]
if not choices:raise SystemExit('no built index.html')
root=sorted(choices,key=lambda p:len(p.parts))[0].parent;size=0
with tarfile.open(fileobj=sys.stdout.buffer,mode='w|') as tar:
 for f in sorted(root.rglob('*')):
  if f.is_symlink() or not f.is_file() or not f.resolve().is_relative_to(root) or f.suffix=='.map':continue
  size+=f.stat().st_size
  if size>32*2**20:raise SystemExit('asset ceiling')
  tar.add(f,arcname=f.relative_to(root).as_posix(),recursive=False)
"""
p=subprocess.run(guest+['python3','-c',src,guest_root],capture_output=True,timeout=40)
if p.returncode:print('No built static bundle for the public smoke');sys.exit(66)
files={}
with tarfile.open(fileobj=io.BytesIO(p.stdout)) as archive:
 for fi in archive:
  assert fi.isfile() and not fi.name.startswith('/') and '..' not in fi.name.split('/')
  bs=archive.extractfile(fi).read();h=hashlib.sha256(bs).hexdigest();(blob/h).write_bytes(bs);files['/'+fi.name]=h
(fp:=fixture/'manifest.json').write_text(json.dumps({'files':files,'blobs':str(blob)}))
cmd=['node','--experimental-strip-types',str(base/'graph-public-smoke.mjs'),str(base.parent.parent),str(fp),str(base.parent/'a0-preflight/public/graphlens/05_PUBLIC_SMOKE_CHECK.mjs'),str(out/'public-smoke.json'),str(out/'public-smoke.png')]
sys.exit(subprocess.run(cmd,cwd=base,timeout=100).returncode)

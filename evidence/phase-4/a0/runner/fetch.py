import pathlib,urllib.request,hashlib,json,concurrent.futures,subprocess,datetime,sys
base=pathlib.Path(__file__).resolve().parent
u='https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/'
n='https://nodejs.org/dist/v24.13.1/'
def fetch(url,file):
 cmd=['curl.exe','--fail','--location','--silent','--show-error','--retry','1','--connect-timeout','12','--max-time','180','--proto','=https','--proto-redir','=https','--output',str(file),url]
 p=subprocess.run(cmd,capture_output=True,timeout=380)
 if p.returncode:raise RuntimeError(url+' '+p.stderr.decode(errors='replace').strip()[:110])
def item(kind,filename,url,meta):
 checksum=base/(kind+'-sums.txt');fetch(meta,checksum)
 if kind=='go':
  records=json.loads(checksum.read_text());sha=next(f['sha256'] for v in records for f in v['files'] if f['filename']==filename)
 else:
  sha=next(line.split()[0] for line in checksum.read_text().splitlines() if line.split()[-1].lstrip('*')==filename)
 out=base/filename
 if not out.is_file() or hashlib.file_digest(out.open('rb'),'sha256').hexdigest()!=sha:
  tmp=base/(filename+'.part');fetch(url,tmp)
  if hashlib.file_digest(tmp.open('rb'),'sha256').hexdigest()!=sha:raise RuntimeError('checksum mismatch '+filename)
  tmp.replace(out)
 print(kind,sha,out.stat().st_size,flush=True)
 return {'name':filename,'url':url,'checksumSource':meta,'sha256':sha,'bytes':out.stat().st_size}
jobs=[('ubuntu','ubuntu-base-24.04.5-base-amd64.tar.gz',u+'ubuntu-base-24.04.5-base-amd64.tar.gz',u+'SHA256SUMS'),('go','go1.27.0.linux-amd64.tar.gz','https://go.dev/dl/go1.27.0.linux-amd64.tar.gz','https://go.dev/dl/?mode=json&include=all'),('node','node-v24.13.1-linux-x64.tar.xz',n+'node-v24.13.1-linux-x64.tar.xz',n+'SHASUMS256.txt')]
rows={}
with concurrent.futures.ThreadPoolExecutor(3) as ex:
 futures={ex.submit(item,*job):job[0] for job in jobs}
 for f in concurrent.futures.as_completed(futures):
  try: rows[futures[f]]=f.result()
  except Exception as e: rows[futures[f]]={'error':str(e)};print(futures[f],type(e).__name__,str(e),flush=True)
(base/'downloads.json').write_text(json.dumps(rows,indent=2),encoding='utf8')

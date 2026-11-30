"""Host-side, single-target checkpoint transport; no provider calls or network."""
import argparse,subprocess,json,pathlib,os,io,hashlib,tempfile,re,datetime,sys
b=pathlib.Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument('op',choices=['import','export']);parser.add_argument('--slot',required=True);parser.add_argument('--expected-commit',required=True);parser.add_argument('--expected-tree');parser.add_argument('--label',default='Product checkpoint')
a=parser.parse_args();assert re.fullmatch(r'[a-z][a-z0-9-]{0,47}',a.slot) and re.fullmatch(r'[a-f0-9]{40}',a.expected_commit)
if a.op=='import' and not re.fullmatch(r'[a-f0-9]{40}',a.expected_tree or ''):raise ValueError('An explicit source tree SHA is required')
ex=b/'product-exchange'/a.slot;repo=ex/'candidate.git';meta=json.loads((b/'instance.json').read_text())
assert str(meta['distro']).startswith('ForgeBenchProbe-') and pathlib.Path(meta['location']).resolve()==(b/'instance'/meta['distro']).resolve()
if not repo.is_dir() or not repo.resolve().is_relative_to((b/'product-exchange').resolve()):raise ValueError('Register the product-owned bare exchange repository first')
binding=json.loads((b/'reservations/active.json').read_text(encoding='utf8'))
ensureBinding=(binding['allowedSlot']==a.slot and (b/'active-case').read_text().strip()==binding['namespaceOwner'])
if not ensureBinding:raise ValueError('Slot is not the active product reservation')
empty=b/'empty-git-config';empty.touch(exist_ok=True)
system={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE','COMSPEC','PATHEXT')}
gitEnv={**system,'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':str(empty),'GIT_TERMINAL_PROMPT':'0'}
guest=['wsl.exe','-d',meta['distro'],'--user','root','--cd','/','--exec','/usr/local/libexec/enter-worker','/usr/bin/timeout','100']
def cmd(av,buf=None,env=None,maxout=192*2**20):
 with tempfile.TemporaryFile(dir=ex) as so,tempfile.TemporaryFile(dir=ex) as se:
  p=subprocess.Popen(av,stdin=subprocess.PIPE,stdout=so,stderr=se,env=env,creationflags=subprocess.CREATE_NO_WINDOW)
  try:p.communicate(buf,timeout=110)
  except subprocess.TimeoutExpired:p.kill();p.wait();raise
  if so.tell()>maxout:raise RuntimeError('checkpoint output exceeds limit')
  if p.returncode:
   se.seek(0);raise RuntimeError('checkpoint command exit '+str(p.returncode)+' '+se.read(380).decode('utf8','replace').replace('\0',''))
  so.seek(0);return so.read()
def host(*v,buf=None):return cmd(['git','--git-dir='+str(repo),'-c','core.hooksPath=NUL',*v],buf,gitEnv)
def linux(*v,buf=None):return cmd(guest+list(v),buf,{**system,'WSLENV':''})
wd='/work/'+a.slot;ref='refs/heads/product'
def rip(*v,buf=None):return linux('git','-C',wd,'-c','core.hooksPath=/dev/null','-c','core.autocrlf=false',*v,buf=buf)
def pack(objects,commit,tree):
 entries=objects('ls-tree','-r','-t','-z',tree).split(b'\0')
 ids={commit.encode(),tree.encode()}
 for entry in entries:
  if not entry:continue
  head,name=entry.split(b'\t',1);mode,kind,obj=head.split()
  if kind not in (b'tree',b'blob') or mode==b'160000':raise ValueError('External gitlinks are not transferred')
  if any(part in (b'',b'.',b'..',b'.git') for part in name.split(b'/')):raise ValueError('Unexpected Git tree entry')
  ids.add(obj)
 return objects('pack-objects','--stdout',buf=b'\n'.join(sorted(ids))+b'\n')
def oid(blob):return blob.strip().decode('ascii')
def ensure(test,msg):
 if not test:raise ValueError(msg)
ensure(oid(host('rev-parse','--is-bare-repository'))=='true','Only an exchange bare repository is allowed')
from product_lock import exclusive
with exclusive(b/'reservations/lease.lock'), exclusive(ex/'transfer.lock'):
 binding=json.loads((b/'reservations/active.json').read_text())
 ensure(binding['allowedSlot']==a.slot and (b/'active-case').read_text().strip()==binding['namespaceOwner'],'Slot changed before transfer')
 if a.op=='import':
  head=oid(host('rev-parse','--verify',ref));tree=oid(host('rev-parse',head+'^{tree}'));ensure((head,tree)==(a.expected_commit,a.expected_tree),'Host source ref changed')
  data=pack(host,head,tree)
  target=wd
  exists=linux('/bin/sh','-c','if test -e "$1"; then echo yes; else echo no; fi','_',target).strip()==b'yes'
  if exists:
   ensure(oid(rip('rev-parse','HEAD'))==head and oid(rip('write-tree'))==tree and not rip('status','--porcelain').strip(),'Existing checkout is dirty or identifies a different snapshot')
  else:
   wd=oid(linux('mktemp','-d','/work/.transfer-'+a.slot+'-XXXXXXXX'))
   rip('init','-q');rip('index-pack','--stdin',buf=data)
  if not exists:
   linux('/bin/sh','-ec','printf "%s\\n" "$2" >"$1/.git/shallow"','_',wd,head)
   rip('symbolic-ref','HEAD',ref);rip('update-ref',ref,head,'0'*40);rip('reset','--hard','--quiet',head);linux('mv','-T',wd,target);wd=target
  ensure(oid(rip('rev-parse','HEAD'))==head and oid(rip('write-tree'))==tree,'Guest checkout identity mismatch')
 else:
  parent=a.expected_commit; journal=ex/'prepared-export.json'
  if journal.exists():
   pending=json.loads(journal.read_text());ensure(pending['parent']==parent,'Another prepared checkpoint needs recovery')
   head,tree=pending['head'],pending['tree'];guest_base=pending.get('guestBase',parent);data=pack(rip,head,tree)
  else:
   ensure(oid(host('rev-parse',ref))==parent,'Host parent ref has advanced')
   ensure(oid(rip('symbolic-ref','HEAD'))==ref,'Guest switched branches before checkpoint')
   guest_base=oid(rip('rev-parse','HEAD'))
   if guest_base!=parent:
    rip('merge-base','--is-ancestor',parent,guest_base)
    rip('update-ref','refs/harnessless/worker/'+guest_base,guest_base)
   rip('add','--all','--','.',':(exclude)**/node_modules/**',':(exclude)**/dist/**',':(exclude)**/.cache/**')
   tree=oid(rip('write-tree'))
   exact=guest_base!=parent and oid(rip('show','-s','--format=%P',guest_base))==parent and oid(rip('rev-parse',guest_base+'^{tree}'))==tree
   head=guest_base if exact else oid(rip('-c','user.name=Harnessless checkpoint','-c','user.email=checkpoint@example.invalid','commit-tree',tree,'-p',parent,'-m',a.label))
   data=pack(rip,head,tree);host('index-pack','--stdin',buf=data);ensure(oid(host('rev-parse',head+'^{tree}'))==tree,'Host snapshot tree mismatch')
   jp=ex/'prepared-export.new';jp.write_text(json.dumps({'parent':parent,'guestBase':guest_base,'head':head,'tree':tree}));jp.replace(journal)
  for git,previous in ((host,parent),(rip,guest_base)):
   value=oid(git('rev-parse',ref))
   if value==previous:git('update-ref',ref,head,previous)
   else:ensure(value==head,'An independent ref update must be reconciled')
 receipt={'op':a.op,'slot':a.slot,'parent':None if a.op=='import' else a.expected_commit,'hostCommit':head,'guestCommit':oid(rip('rev-parse','HEAD')),'hostTree':oid(host('rev-parse',head+'^{tree}')),'guestTree':oid(rip('write-tree')),'packSha256':hashlib.sha256(data).hexdigest(),'packBytes':len(data),'historyPolicy':'only selected commit and current tree/blob objects transferred','utc':datetime.datetime.now(datetime.timezone.utc).isoformat()}
 ensure(receipt['hostCommit']==receipt['guestCommit'] and receipt['hostTree']==receipt['guestTree'],'Post-transfer mismatch')
 with (ex/'transfers.jsonl').open('a',encoding='utf8') as f:f.write(json.dumps(receipt)+'\n')
 if a.op=='export':journal.unlink(missing_ok=True)
 print(json.dumps(receipt))

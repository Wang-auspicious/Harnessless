from pathlib import Path
import json,subprocess,sys,time,hashlib,uuid,shutil
b=Path(__file__).resolve().parent
results=b.parent/'chief-development/evidence/phase-4/a0'
assert all((results/n/'summary.json').exists() for n in ('shortmark','graphlens','vaultstream')), 'Wait for the three calibration runs'
sid='exchange-check-'+uuid.uuid4().hex[:8]
def run(args,buf=None,good=True):
 p=subprocess.run(args,cwd=b,input=buf,capture_output=True,timeout=120)
 if good and p.returncode:raise RuntimeError('exit '+str(p.returncode)+' '+(p.stdout+p.stderr).decode('utf8','replace')[-490:])
 return p
run([sys.executable,'reserve-product.py','--session',sid,'--arm','contract-test','--target','none'])
ex=b/'product-exchange'/sid;ex.mkdir(parents=True,exist_ok=True);repo=ex/'candidate.git'
run(['git','init','--bare',str(repo)])
def git(*args,buf=None):return run(['git','--git-dir='+str(repo),*args],buf).stdout.strip().decode()
git('config','user.name','Checkpoint smoke');git('config','user.email','checkpoint@example.invalid')
sentinel=git('hash-object','-w','--stdin',buf=b'local-only ancestor; excluded from candidate input\n')
git('read-tree','--empty');git('update-index','--add','--cacheinfo','100644',sentinel,'old-evaluator-marker.txt')
oldtree=git('write-tree');old=git('commit-tree',oldtree,'-m','Prior host snapshot')
pub=git('hash-object','-w','--stdin',buf=b'public candidate contract\n')
git('read-tree','--empty');git('update-index','--add','--cacheinfo','100644',pub,'contract.txt')
tree=git('write-tree');start=git('commit-tree',tree,'-p',old,'-m','Selected visible contract');git('update-ref','refs/heads/product',start)
imp=[sys.executable,'guest-handoff.py','import','--slot',sid,'--expected-commit',start,'--expected-tree',tree]
a=json.loads(run(imp).stdout); second=json.loads(run(imp).stdout)
assert a['hostCommit']==a['guestCommit']==second['guestCommit']==start
js="""
import {productGuestTools} from './product-guest-tools.mjs';
const [slot,hidden]=process.argv.slice(1);const defs=new Map((await productGuestTools(slot)).map(t=>[t.name,t]));
const call=(n,args)=>defs.get(n).execute('transport-smoke',args);
const txt=(r)=>r.content.filter(x=>x.type==='text').map(x=>x.text).join('');
const contract=txt(await call('read',{path:'contract.txt'}));
if(!contract.includes('public candidate contract'))throw Error('wrong input');
const boundary=txt(await call('bash',{command:'test "$(pwd)" = /work/'+slot+' && ! git cat-file -e '+hidden+' && echo prior-object-absent'}));if(!boundary.includes('prior-object-absent'))throw Error('ancestor leaked');
await call('write',{path:'checked.txt',content:'bridge proof\\n'});
await call('edit',{path:'checked.txt',edits:[{oldText:'bridge proof',newText:'checkpoint verified'}]});
console.log(JSON.stringify({tools:[...defs.keys()],ancestorExcluded:true}));
"""
n=run(['node','--input-type=module','-e',js,sid,sentinel]);assert json.loads(n.stdout)['ancestorExcluded']
exp=[sys.executable,'guest-handoff.py','export','--slot',sid,'--expected-commit',start,'--label','Verified product-bound checkpoint']
c=json.loads(run(exp).stdout);assert c['hostCommit']==c['guestCommit'] and c['hostTree']==c['guestTree'];assert git('rev-parse',c['hostCommit']+'^')==start;assert git('show',c['hostCommit']+':checked.txt')=='checkpoint verified'
stale=run(exp,good=False);assert stale.returncode!=0
receipt={'testedUtc':c['utc'],'offlineOnly':True,'modelCalls':0,'productWorkflowExecuted':False,'boundSlot':sid,'sourceHostCommit':start,'sourceGuestCommit':a['guestCommit'],'sourceTree':tree,'rootSnapshotOnly':True,'oldBlobMissingInGuest':True,'verifiedProductSdkTools':['read','write','edit','bash'],'sameImportIdempotent':True,'exportParent':start,'exportHostCommit':c['hostCommit'],'exportGuestCommit':c['guestCommit'],'exportHostTree':c['hostTree'],'exportGuestTree':c['guestTree'],'staleCompareAndSwapRejected':True,'packImportSha256':a['packSha256'],'packExportSha256':c['packSha256']}
released=json.loads(run([sys.executable,'release-product.py','--session',sid]).stdout)
assert released['checkpoint']==c['hostCommit']
receipt['leaseReleased']=True
(results/'environment/product-handoff.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf8')
print(json.dumps(receipt))

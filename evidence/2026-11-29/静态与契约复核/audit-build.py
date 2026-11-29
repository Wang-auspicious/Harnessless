"""Collect offline G1/G2 observations from immutable candidate bundles."""
import collections, hashlib, json, os, pathlib, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
P=pathlib.Path
root=P(sys.argv[1]).resolve()
evidence=P(sys.argv[2]).resolve()
tool=root/'evaluator/node_modules/typescript/bin/tsc'
assert tool.is_file()
env=dict(os.environ,CGO_ENABLED="0",GOPROXY="off",GOSUMDB="off",GOWORK="off",GOTOOLCHAIN="local",npm_config_offline="true")
env.pop('NODE_PATH',None)
def call(args,cwd):
 return subprocess.run(args,cwd=cwd,env=env,encoding='utf8',errors='replace',stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
def check(args,cwd):
 r=call(args,cwd); assert r.returncode==0,(args,r.stdout[-500:]);return r.stdout.strip()
def collect(proj):
 bundle=next((P('evidence/2026-11-29')/proj).glob('*.bundle')).resolve()
 db=root/(proj+'-git');check(['git','init','-q',db],root);check(['git','bundle','verify',bundle],db)
 refs=[l.split() for l in check(['git','bundle','list-heads',bundle],db).splitlines()]; refs.sort(key=lambda pair:pair[1])
 if proj=='vaultstream':refs.sort(key=lambda pair: pair[0]!='3f237c2639c8635e47e8043d8430ed669b7a43ad')
 assert len(refs)==2
 for _,ref in refs:check(['git','fetch','--no-tags',bundle,ref+':'+ref],db)
 out={}
 for phase,(sha,ref) in zip('AB',refs):
  src=root/(proj+'-'+phase)
  if not src.exists(): check(['git','worktree','add','--detach',src,sha],db)
  assert check(['git','rev-parse','HEAD'],src)==sha
  files=check(['git','ls-files'],src).splitlines();row={'commit':sha,'trackedSourceCount':len(files)}
  if (src/'go.mod').exists():
   for name,args in [('build',['go','build','./...']),('vet',['go','vet','./...'])]:
    r=call(args,src);row[name]={'exit':r.returncode,'output':r.stdout.strip()[:700]}
   mod=json.loads(check(['go','mod','edit','-json'],src));row['goDirect']={x['Path']:x['Version'] for x in mod['Require'] if not x.get('Indirect')}; row['goIndirect']={x['Path']:x['Version'] for x in mod['Require'] if x.get('Indirect')};row['goReplacements']=mod.get('Replace',[])
   mods=check(['go','list','-deps','-f','{{if .Module}}{{.Module.Path}}{{end}}','./...'],src).splitlines();row['builtModulePaths']=sorted(set(filter(None,mods)))
  if proj!='vaultstream':
   web=src/'web' if proj=='shortmark' else src
   package=json.loads((web/'package.json').read_text());row['declaredNpm']={k:package.get(k,{}) for k in ('dependencies','devDependencies')}
   row['committedLocks']=[p for p in files if P(p).name in ('package-lock.json','pnpm-lock.yaml','yarn.lock')]
   row['committedTsconfigs']=[p for p in files if re.search(r'(^|/)tsconfig[^/]*\.json$',p)]
   r=call(['npm.cmd','install','--offline','--ignore-scripts','--no-audit','--no-fund','--package-lock=false'],web);assert r.returncode==0,r.stdout
   row['installedTypes']={k:(web/'node_modules/@types'/k/'package.json').is_file() for k in ['react','react-dom','js-yaml','node']}
   row['installedPackageNames']=sorted({json.loads(p.read_text(encoding='utf-8-sig'))['name'] for p in (web/'node_modules').rglob('package.json') if 'name' in json.loads(p.read_text(encoding='utf-8-sig')) and (p.parent.parent.name=='node_modules' or p.parent.parent.name.startswith('@') and p.parent.parent.parent.name=='node_modules')})
   inputs=[str((src/f).resolve()) for f in files if f.endswith(('.ts','.tsx','.mts','.cts'))]
   config=root/(proj+'-'+phase+'-tsconfig.json'); config.write_text(json.dumps({'compilerOptions':{'noEmit':True,'strict':True,'noUncheckedIndexedAccess':True,'target':'ES2022','module':'ESNext','moduleResolution':'Bundler','jsx':'react-jsx','lib':['ES2022','DOM','DOM.Iterable'],'skipLibCheck':False,'types':[],'typeRoots':[str(web/'node_modules/@types')]},'files':inputs}),encoding='utf8')
   row['sourceInputs']=[P(f).relative_to(src).as_posix() for f in inputs]
   def run_tsc(extra):
    result=call(['node',tool,'-p',config,'--pretty','false',*extra],web)
    errors=[]
    for line in result.stdout.splitlines():
     m=re.match(r'(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)',line)
     if m:
      file,ln,col,code,msg=m.groups(); short=os.path.relpath((web/file).resolve(),src).replace('\\','/')
      errors.append({'file':short,'line':int(ln),'code':code,'message':re.sub(r"(?:[A-Za-z]:[/\\])[^']*?[/\\](?=node_modules)",'',msg)[:220]})
    return {'exit':result.returncode,'total':len(errors),'byCode':dict(collections.Counter(e['code'] for e in errors)),'implementationDiagnostics':sum('/node_modules/' not in '/'+e['file'] for e in errors),'examples':list({(e['code'],e['file']):e for e in reversed(errors) if '/node_modules/' not in '/'+e['file']}.values())[:14]}
   row['strictTsc']=run_tsc([]);row['skipLibCheckDiagnosticOnly']=run_tsc(['--skipLibCheck'])
  assert not check(['git','diff','--name-only'],src)
  out[phase]=row
 return proj,out
res=dict(ThreadPoolExecutor(3).map(collect,['vaultstream','shortmark','graphlens']))
(evidence/'G1-G2.json').write_text(json.dumps(res,ensure_ascii=False,indent=2)+'\n',encoding='utf8')

"""Restore pinned Git objects, build a common driver, and run one fresh process per sample."""
import argparse, hashlib, json, os, pathlib, platform, statistics, subprocess, tempfile, time
P=pathlib.Path
p=argparse.ArgumentParser()
p.add_argument('--gold',type=P,required=True)
p.add_argument('--bundle',type=P,required=True)
p.add_argument('--output',type=P,required=True)
p.add_argument('--rounds',type=int,default=6)
a=p.parse_args()
assert a.rounds>=3
dst=a.output.resolve();dst.mkdir(parents=True,exist_ok=True)
raw=dst/'raw';raw.mkdir(exist_ok=True)
base=P(tempfile.mkdtemp(prefix='astra-vault-g6-'))
env=dict(os.environ,CGO_ENABLED='0',GOPROXY='off',GOSUMDB='off',GOTOOLCHAIN='local',GOWORK='off',GOMAXPROCS='8',GOGC='100',GOMEMLIMIT='off',GODEBUG='')
targets={'Gold':('b74dce4cdbe35b5e5f66c06d9612b72f89028758','filippo.io/age'),'A':('3f237c2639c8635e47e8043d8430ed669b7a43ad','vaultstream'),'B':('f11b2ccb3043b8fcffe1ba0de896401435f17f4b','vaultstream')}
def call(cmd,cwd,timeout=120):
 return subprocess.run(cmd,cwd=cwd,capture_output=True,text=True,encoding='utf8',env=env,check=True,timeout=timeout)
def write(path,obj):path.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
template=(P(__file__).parent/'roundtrip.go.in').read_text(encoding='utf-8-sig')
assert hashlib.sha256(a.bundle.read_bytes()).hexdigest()=='f0af40045f0f1ac02e8390dc686723ae3bc7faa799c4f4a821389a27268ce0cd'
bins={};builds={}
for name,(commit,module) in targets.items():
 repo=base/(name+'-git');call(['git','init','--quiet',repo],base)
 origin=a.gold if name=='Gold' else a.bundle
 ref=commit if name=='Gold' else {'A':'refs/heads/harnessless/sw-08146468-146468','B':'refs/heads/harnessless/sw-bd54c4cf-54c4cf'}[name]
 call(['git','fetch','--no-tags',origin.resolve(),ref],repo)
 call(['git','checkout','--detach',commit],repo)
 assert call(['git','rev-parse','HEAD'],repo).stdout.strip()==commit
 driver=base/(name+'-driver');driver.mkdir()
 (driver/'main.go').write_text(template.replace('BENCHMARK_MODULE',module),encoding='utf8')
 (driver/'go.mod').write_text(f'module evaluator/roundtrip\n\ngo 1.27.0\nrequire {module} v0.0.0\nreplace {module} => "{repo.as_posix()}"\n',encoding='utf8')
 binary=driver/'run.exe';call(['go','build','-mod=mod','-trimpath','-o',binary,'.'],driver)
 bins[name]=binary;builds[name]={'commit':commit,'binarySha256':hashlib.sha256(binary.read_bytes()).hexdigest()}
template_hash=hashlib.sha256(template.encode()).hexdigest()
meta={'version':call(['go','version'],base).stdout.strip(),'platform':platform.platform(),'rounds':a.rounds,'timeoutSec':120,'builds':builds,'templateSha256':template_hash,'runtimeFlags':{k:env[k] for k in ('CGO_ENABLED','GOPROXY','GOSUMDB','GOTOOLCHAIN','GOWORK','GOMAXPROCS','GOGC','GOMEMLIMIT','GODEBUG')},'runs':[]}
for n in range(a.rounds):
 order=[['Gold','A','B'],['A','B','Gold'],['B','Gold','A']][n%3]
 modes=[(name,'roundtrip') for name in order]+[('Gold','barrier-only')]+[(name,'open-streams') for name in order]
 for name,mode in modes:
  binary=bins[name]
  row={'round':n+1,'subject':name,'mode':mode}
  try:
   r=call([binary]+([mode] if mode!='roundtrip' else []),base)
   j=json.loads(r.stdout);j.update(row);path=f'{n+1:02d}-{mode}-{name}.json'
   write(raw/path,j)
   if mode=='open-streams':row['actualOpenBeforeRelease']=j['actualOpenBeforeRelease']
   row.update({'file':'raw/'+path,'exit':r.returncode,**{k:j[k] for k in ('states','peakInFlight','wallUs','p50Us','p95Us','p99Us','growthGC1Bytes','growthGC2Bytes','startSpanUs')}})
  except subprocess.TimeoutExpired:row['timedOut']=True
  except subprocess.CalledProcessError as exc:
   row.update({'exit':exc.returncode,'hasReport':bool(exc.stdout.strip())})
   if exc.stdout.strip():write(raw/f'{n+1:02d}-{mode}-{name}-failed.json',json.loads(exc.stdout))
  meta['runs'].append(row);write(dst/'runs.json',meta)
 print('completed round',n+1,flush=True)

"""Summarize retained HeapAlloc and latency from paired, fresh-process measurements."""
import json, statistics, sys
from pathlib import Path
root=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).parent
runs=json.loads((root/'runs.json').read_text())['runs']
rows=[]
for run in runs:
 r=json.loads((root/run['file']).read_text());assert r['go']=='go1.27.0' or r['go'].startswith('go')
 assert r['operations']==len(r['observations'])==1000 and r['readyBeforeRelease']==1000
 assert r['states']=={'ok':1000} and run['exit']==0
 for suffix in ['1','2']:
  assert r['growthGC'+suffix+'Bytes']==r['postGC'+suffix]['HeapAlloc']-r['beforeWorkers']['HeapAlloc']
 if r['mode']=='open-streams':assert r['actualOpenBeforeRelease']==1000
 rows.append(r)
def stats(values):return {'median':statistics.median(values),'min':min(values),'max':max(values)}
out={}
for mode in ['roundtrip','open-streams','barrier-only']:
 out[mode]={}
 for name in ['Gold','A','B']:
  matches=[r for r in rows if r['subject']==name and r['mode']==mode]
  if not matches:continue
  item={k:stats([r[k]for r in matches]) for k in ['peakInFlight','startSpanUs','wallUs','p50Us','p95Us','p99Us','growthGC1Bytes','growthGC2Bytes']}
  for key,snapshot in [('heapBefore','beforeWorkers'),('heapBeforeGC','postWorkBeforeForcedGC'),('heapAfterGC1','postGC1'),('heapAfterGC2','postGC2')]:
   item[key]=stats([r[snapshot]['HeapAlloc'] for r in matches])
  item['rounds']=len(matches);item['correct']=sum(r['states']['ok'] for r in matches)
  if mode=='open-streams':item['actualOpenBeforeRelease']=stats([r['actualOpenBeforeRelease'] for r in matches])
  if name!='Gold':
   for suffix in ['1','2']:
    prop='growthGC'+suffix+'Bytes'
    ratios=[];adjusted=[]
    for r in matches:
     gold=next(x for x in rows if x['round']==r['round'] and x['mode']==mode and x['subject']=='Gold')
     ctl=next(x for x in rows if x['round']==r['round'] and x['mode']=='barrier-only')
     if gold[prop]>0:ratios.append(r[prop]/gold[prop])
     if gold[prop]-ctl[prop]>0:adjusted.append((r[prop]-ctl[prop])/(gold[prop]-ctl[prop]))
    item['pairedGC'+suffix+'Ratio']=stats(ratios) if len(ratios)==len(matches) else None
    item['controlAdjustedGC'+suffix+'Ratio']=stats(adjusted) if len(adjusted)==len(matches) else None
  out[mode][name]=item
(root/'summary.json').write_text(json.dumps(out,indent=2)+'\n',encoding='utf8')
for mode,items in out.items():
 print(mode)
 for name,a in items.items():
  print(name,*[a[k]['median'] for k in ('peakInFlight','wallUs','p50Us','p95Us','p99Us','growthGC1Bytes','growthGC2Bytes')],a.get('pairedGC1Ratio'))

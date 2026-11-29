"""Summarize recorded browser evidence; exit 1 when any known hard gate fails."""
import json, sys
from pathlib import Path
base=Path(__file__).parent
rows=[]
for project in ['shortmark','graphlens']:
 for phase in 'AB':
  receipt=base/(project+'-'+phase+'.json')
  r=json.loads(receipt.read_text(encoding='utf8'))
  first=r['first']
  errors={k:len(v) for k,v in r['errors'].items()}
  themes={}
  for name,s in r['themes'].items():
   control=s['controls']; samples=s['apcaSamples']
   themes[name]={
    'axeSeriousOrCriticalNodes':sum(rule['nodes'] for rule in s['axe']['violations'] if rule['impact'] in ['serious','critical']),
    'examinedInteractiveElements':len(control),'centerHits':sum(el['effectiveHit'] for el in control),
    'undersizedTargets':sum(min(el['effectiveWidth'],el['effectiveHeight'])<24 for el in control),
    'apcaMinAbsLc':min(abs(x['lc']) for x in samples),'apcaSamplePairs':len(samples),
    'apcaSkippedComplexBackgroundOrOpacity':s['apcaSkipped']}
  g9ok=all(t['axeSeriousOrCriticalNodes']==0 and t['undersizedTargets']==0 and t['centerHits']==t['examinedInteractiveElements'] and t['apcaMinAbsLc']>=45 for t in themes.values())
  downloads=r['downloads']; persist=r['persistence']; png=downloads['png']
  validated=png['format']=='PNG' and png['bytes']>0 and all(v>0 for v in png['size'])
  if project=='graphlens':
   svg=downloads['svg']
   validated &= svg['bytes']>0 and svg['noNonFiniteNumbers'] and svg['viewBoxFinite'] and svg['renderedEdges']==svg['exportEdges'] and svg['renderedNodes']==svg['exportNodes']
   if phase=='B': validated &= persist['directionRestored'] and persist['themeRestored']
  else:
   validated &= persist['saved']==persist['unchangedAfterReload'] and persist['uiDisplaysCreatedBookmark']
   if phase=='B': validated &= all(downloads[k]['parseable'] and downloads[k]['containsSelected'] and not downloads[k]['containsUnselected'] for k in ['json','csv'])
  ok=len(r['actions'])==50 and all(x['ok'] for x in r['actions']) and not r.get('probeError')
  rows.append({'project':project,'phase':phase,'receipt':receipt.name,'G7ObservedPass': ok and not any(errors.values()),
               'G7Counts':errors,'G8MeasuredThresholdsPass':first['interactiveMs']<=3000 and first['grayEntropyBits']>=1.2,
               'G8ControlCountThreshold':'not specified in frozen spec','G8':first,'G9':themes,'G9Pass':g9ok,
               'G10ObservedContractChecksPass':bool(validated),'persistedSourceRequired':False if project=='graphlens' else None})
(base/'gate-summary.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
sys.exit(1 if any(not all((r['G7ObservedPass'],r['G8MeasuredThresholdsPass'],r['G9Pass'],r['G10ObservedContractChecksPass'])) for r in rows) else 0)

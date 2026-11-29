"""Run only the real layout function in four browser evaluation Workers. No network."""
import argparse,hashlib,json,os,shutil,subprocess,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
parser=argparse.ArgumentParser()
parser.add_argument('--bundle',required=True,type=Path);parser.add_argument('--output',required=True,type=Path)
opts=parser.parse_args();os.environ.setdefault('PLAYWRIGHT_NODEJS_PATH',shutil.which('node'))
phases={'A':'e4dcd4f2d3cff4edef3d784d197c7953a098bc3c','B':'9537ddcc0ab9167d4c2b6adff6141f276295e626'}
assert hashlib.sha256(opts.bundle.read_bytes()).hexdigest()=='0ed51943ecf241c2201924a21c615aab0bda0a0dcf5851c752357ec86794f35b'
driver="""async moduleText=>{
 const url=URL.createObjectURL(new Blob([moduleText],{type:'text/javascript'}));
 const workerText=moduleText.replace(/^export /gm,'')+';'+`
 self.onmessage=e=>{
  const start=performance.timeOrigin+performance.now();
  let correct=0;
  for(const text of e.data){
   const graph=buildGraph(JSON.parse(text));
   if(graph.nodes.length===39 && graph.edges.length===38 && graph.nodes.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)))correct++;
  }
  self.postMessage({start,end:performance.timeOrigin+performance.now(),correct,count:e.data.length});
 };
 self.postMessage('ready');`;
 const workerUrl=URL.createObjectURL(new Blob([workerText],{type:'text/javascript'})),pool=[];
 const wait=w=>new Promise((resolve,reject)=>{w.onmessage=e=>resolve(e.data);w.onerror=e=>reject(Error(e.message))});
 try {
  const pending=[];for(let i=0;i<4;i++){const w=new Worker(workerUrl);pool.push(w);pending.push(wait(w));}await Promise.all(pending);
  const inputs=pool.map((_,id)=>Array.from({length:32},(_,n)=>JSON.stringify({doc:id*32+n,rows:Array.from({length:12},(_,r)=>({label:'task-'+r,done:r%3===0}))})));
  const start=performance.now();const batches=await Promise.all(pool.map((w,i)=>{const reply=wait(w);w.postMessage(inputs[i]);return reply;}));
  const wallMs=performance.now()-start;const events=batches.flatMap(b=>[[b.start,1],[b.end,-1]]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  let active=0,peak=0;for(const [t,delta] of events){active+=delta;peak=Math.max(peak,active);}
  return {workers:pool.length,documents:128,correct:batches.reduce((n,b)=>n+b.correct,0),batchIntervalsOverlapPeak:peak,wallMs,batchDurationMs:batches.map(b=>b.end-b.start)};
 }finally{pool.forEach(w=>w.terminate());URL.revokeObjectURL(url);URL.revokeObjectURL(workerUrl);}
}"""
root=Path(tempfile.mkdtemp(prefix='graphlens-worker-eval-'))
def run(args,**kw):return subprocess.run(args,check=True,capture_output=True,**kw).stdout
run(['git','init','-q',root])
run(['git','-C',root,'fetch','--no-tags',opts.bundle.resolve(),'refs/heads/graphlens-a:refs/heads/a','refs/heads/graphlens-b:refs/heads/b'])
receipt={}
with sync_playwright() as pw:
 for phase,sha in phases.items():
  raw=run(['git','-C',root,'show',sha+':src/graph.ts'])
  js=run(['node','--input-type=module','-e',"import {stripTypeScriptTypes as strip} from 'node:module';import {readFileSync} from 'node:fs';process.stdout.write(strip(readFileSync(0,'utf8')));"],input=raw).decode()
  cases=[]
  for i in range(3):
   browser=pw.chromium.launch(channel='msedge',headless=True);page=browser.new_page();page.set_default_timeout(15000)
   try:
    page.set_content('<html><body>Local worker evaluation</body></html>')
    requests=[];page.on('request',lambda req:requests.append(req.url.split(':')[0]))
    page.route('http://**/*',lambda route:route.abort());page.route('https://**/*',lambda route:route.abort())
    row=page.evaluate(driver,js);row['httpRequests']=sum(s in ['http','https'] for s in requests);cases.append(row)
    assert row['correct']==row['documents'] and row['httpRequests']==0
   finally:browser.close()
  receipt[phase]={'commit':sha,'sourceBlobSHA256':hashlib.sha256(raw).hexdigest(),'browser':browser.version,'runs':cases}
(opts.output/'graphlens-workers.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf8')

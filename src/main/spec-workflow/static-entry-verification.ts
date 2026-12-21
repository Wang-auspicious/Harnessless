import {createRequire} from 'node:module';
import {findChromiumBinary} from '../verification/sandbox/chromium.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';

export function fixedLoopbackPort(card: string, qa: string) {
  const ports = new Set(
    Array.from(
      card.matchAll(/固定监听\s*\x60127\.0\.0\.1:([1-9]\d{3,4})\x60/g),
      m => Number(m[1]),
    ),
  );
  const [port] = ports;
  if (
    ports.size !== 1 ||
    !port ||
    port < 1024 ||
    port > 65535 ||
    !card.includes('端口占用时中文报错并非零退出') ||
    !qa.includes('http://127.0.0.1:' + port + '`') ||
    !qa.includes('`node server.mjs`') ||
    !qa.includes('冲突实例中文报错、非零退出')
  )
    return undefined;
  return port;
}

export function verifyLoopbackConflict(
  runner: ISandboxProcessRunner,
  cwd: string,
  port: number,
  signal?: AbortSignal,
) {
  return runner.run({
    executable: 'node',
    cwd,
    timeoutMs: 20000,
    signal,
    args: ['--input-type=module', '-', String(port)],
    stdinText: String.raw`
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
const port=Number(process.argv[2]), host='127.0.0.1';
const url='http://'+host+':'+port;
async function available(){
 const check=createServer(s=>s.destroy());
 check.listen({host,port,exclusive:true});
 await once(check,'listening');
 await new Promise(resolve=>check.close(resolve));
}
const imported=spawnSync(process.execPath,['--input-type=module','-e',"await import('./server.mjs')"],{timeout:2500,windowsHide:true});
assert.ifError(imported.error);
assert.equal(imported.status,0);
await available();
const primary=spawn(process.execPath,['server.mjs'],{stdio:'ignore',windowsHide:true});
const closed=once(primary,'close');
async function probe(){
 const res=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(1200)});
 await res.body?.cancel();
 return res.status;
}
try{
 let status;
 for(let n=0;n<40 && primary.exitCode===null;n++){
  try {status=await probe();break} catch {await pause(75)}
 }
 assert.ok(status===200 || status===404);
 assert.equal(primary.exitCode,null);
 const duplicate=spawnSync(process.execPath,['server.mjs'],{encoding:'utf8',timeout:5000,windowsHide:true});
 assert.ifError(duplicate.error);
 assert.ok(duplicate.status!==null && duplicate.status!==0);
 assert.match(duplicate.stderr,/[\u4e00-\u9fff]/);
 assert.equal(await probe(),status);
 assert.equal(primary.exitCode,null);
 console.log('import exit 0; node server.mjs',url,'PID',primary.pid,'HTTP before/after',status,'conflict exit',duplicate.status,duplicate.stderr.trim().slice(0,240));
}finally{
 primary.kill();
 await closed;
}
await available();
console.log('Primary closed and address reusable.');
`,
  });
}

export function verifyStaticEntry(
  runner: ISandboxProcessRunner,
  cwd: string,
  card: string,
) {
  const ids = [
    ...new Set(Array.from(card.matchAll(/`#([a-z][a-z0-9-]*)`/g), m => m[1])),
  ];
  return runner.run({
    executable: 'node',
    args: ['--input-type=module', '-'],
    cwd,
    timeoutMs: 15000,
    stdinText: String.raw`
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0'},stdio:['ignore','pipe','inherit']});
const closed=new Promise(resolve=>child.once('close',resolve));
const lines=createInterface({input:child.stdout});
const signal=AbortSignal.timeout(10000);
try {
 const url=await new Promise((resolve,reject)=>{
  lines.on('line',s=>{if(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(s)) resolve(new URL(s))});
  child.once('error',reject);
  child.once('close',()=>reject(Error('Server stopped before listening')));
  signal.addEventListener('abort',()=>reject(signal.reason));
 });
 if(${card.includes('EADDRINUSE') && card.includes('65535')}){
  for(const port of ['+4173','65536',url.port]){
   const other=spawnSync(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},encoding:'utf8',timeout:1800,windowsHide:true});
   assert.ifError(other.error);
   assert.ok(other.status!==null && other.status!==0 && !other.stdout.trim(),port);
   if(port===url.port)assert.match(other.stderr,/EADDRINUSE/);
   else assert.match(other.stderr,/PORT/i);
   console.log('PORT='+port,'exit',other.status,'no success URL',port===url.port?'EADDRINUSE':'invalid');
  }
 }
 const html=readFileSync('public/index.html','utf8');
 assert.match(html,/<html\b[^>]*\blang=["']zh-CN["']/i);
 assert.match(html,/<title>[^<]*[\u4e00-\u9fff]/i);
 const ids=${JSON.stringify(ids)};
 for(const id of ids) assert.equal([...html.matchAll(new RegExp('\\s+id\\s*=\\s*["\x27]'+id+'["\x27]','g'))].length,1,id);
 assert.match(html,/<link\b[^>]*href=["']\/styles\.css["']/i);
 assert.match(html,/<script\b[^>]*type=["']module["'][^>]*src=["']\/app\.mjs["']/i);
 console.log(url.href,ids.length,'unique IDs');
 for(const path of ['/','/index.html','/styles.css','/app.mjs','/questions.mjs','/session.mjs','/history.mjs','/missing','/package.json']){
  const r=await fetch(new URL(path,url),{signal,redirect:'manual'});
  const type=path==='/'||path==='/index.html'?'html':path.endsWith('.css')?'css':path.endsWith('.mjs')?'javascript':'';
  const file=path==='/'?'public/index.html':'public'+path;
  const expected=type&&existsSync(file)?200:404;
  assert.equal(r.status,expected,path);
  if(expected===200){
   assert.equal(r.headers.get('content-type')?.toLowerCase().replaceAll(' ',''),'text/'+type+';charset=utf-8');
   assert.equal(await r.text(),readFileSync(file,'utf8'));
  } else await r.body?.cancel();
  console.log(path,r.status,r.headers.get('content-type'));
 }
} finally {
 lines.close();
 child.kill();
 await closed;
 console.log('HTTP child closed');
}
`,
  });
}

export function verifyDocumentedStart(
  runner: ISandboxProcessRunner,
  cwd: string,
  file: string,
  preview?: {signal?: AbortSignal},
) {
  const browser = preview
    ? [
        createRequire(import.meta.url).resolve('playwright'),
        findChromiumBinary(),
      ]
    : [];
  return runner.run({
    executable: 'node',
    args: ['--input-type=module', '-', file, ...browser],
    cwd,
    signal: preview?.signal,
    timeoutMs: preview ? 30000 : 18000,
    maxOutputChars: preview ? 5_000_000 : 4000,
    stdinText: String.raw`
import {spawn} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const [entry,driver,executablePath]=process.argv.slice(2);
assert.equal(realpathSync(entry),resolve(entry));
assert.equal(realpathSync('package.json'),resolve('package.json'));
assert.equal(JSON.parse(readFileSync('package.json','utf8')).scripts.start,'node '+entry);
const probe=createServer();
probe.listen(0,'127.0.0.1');
await once(probe,'listening');
const port=probe.address().port;
await new Promise(done=>probe.close(done));
const child=spawn(process.execPath,[entry],{env:{...process.env,PORT:String(port)},windowsHide:true,timeout:driver?26000:12000,stdio:['ignore','pipe','inherit']});
try {
 const url='http://127.0.0.1:'+port;
 const text=(await once(child.stdout,'data',{signal:AbortSignal.timeout(7000)}))[0].toString();
 assert.ok(text.includes(url));
 const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(3000)});
 assert.equal(r.status,200);
 assert.equal(child.exitCode,null);
 await r.body?.cancel();
 const proof={start:'node '+entry,node:process.version,url,status:r.status};
 if(driver){
  const {chromium}=createRequire(import.meta.url)(driver);
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,timeout:6000,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
  try {
   const context=await browser.newContext({viewport:{width:1280,height:800},acceptDownloads:false,serviceWorkers:'block'});
   const errors=[];
   await context.routeWebSocket(/.*/,ws=>ws.close());
   await context.route('**/*', route=>{
    const req=route.request();
    const u=new URL(req.url());
    if(u.origin===url&&!u.username&&!u.password&&req.method()==='GET'&&(!req.isNavigationRequest()||u.href===url+'/'))return route.continue();
    if(['document','script','stylesheet'].includes(req.resourceType()))errors.push('Blocked external resource');
    return route.abort();
   });
   const page=await context.newPage();
   page.on('pageerror',()=>errors.push('Page error'));
   page.on('response',r=>{if(r.status()>=400&&['document','script','stylesheet'].includes(r.request().resourceType()))errors.push('HTTP '+r.status())});
   const response=await page.goto(url+'/',{timeout:5000,waitUntil:'load'});
   assert.equal(response?.status(),200);
   assert.match(response.headers()['content-type']??'',/^text\/html\b/i);
   proof.browser=browser.version();
   proof.png=(await page.screenshot({type:'png',timeout:3500})).toString('base64');
   assert.equal(page.url(),url+'/');
   assert.equal(child.exitCode,null);
   assert.deepEqual(errors,[]);
  } finally {await browser.close()}
 }
 console.log(JSON.stringify(proof));
}finally{child.kill()}
`,
  });
}

import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';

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

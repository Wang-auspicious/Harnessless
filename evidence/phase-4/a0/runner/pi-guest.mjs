import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,posix,resolve,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=fileURLToPath(new URL('.',import.meta.url));
const distro=JSON.parse(readFileSync(join(here,'instance.json'),'utf8')).distro;
if(!/^ForgeBenchProbe-[0-9a-f]{8}$/.test(distro))throw Error('Unexpected benchmark distribution');
const virtual=join(here,'virtual-root');
const wslexe=join(process.env.SystemRoot,'System32','wsl.exe');
const env={}; for(const key of ['SystemRoot','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SystemDrive'])if(process.env[key])env[key]=process.env[key];env.WSLENV='';
const entry='/usr/local/libexec/enter-worker';
const sdk=join(process.env.APPDATA,'npm','node_modules','@earendil-works','pi-coding-agent','dist','core','tools');

function virtualPath(input) {
  if(typeof input!=='string'||/[\\:\x00-\x1f]/.test(input))throw Error('Use a guest POSIX path');
  const absolute=posix.resolve('/work',input.replace(/^@/,''));
  for(const part of absolute.split('/'))if(/[ .]$/.test(part)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))throw Error('Invalid file name');
  return join(virtual,...absolute.split('/').filter(Boolean));
}
function guestPath(p) {
  const rel=relative(virtual,p);
  if(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))throw Error('Path outside the virtual guest namespace');
  return '/'+rel.split(sep).join('/');
}
function run(args,{input,signal,timeout=120,stream}={}) {
  const secs=Math.min(120,Math.max(1,Number(timeout)||120));
  const cmd=['--distribution',distro,'--user','root','--cd','/','--exec',entry,'/usr/bin/timeout','--kill-after=2s',secs+'s',...args];
  return new Promise((complete,failed)=>{
    if(signal?.aborted){failed(Error('Cancelled'));return;}
    const p=spawn(wslexe,cmd,{windowsHide:true,shell:false,env,stdio:['pipe','pipe','pipe']});
    const output=[],errors=[];let bytes=0;let bad=false;
    const onAbort=()=>p.kill();signal?.addEventListener('abort',onAbort,{once:true});
    const stop=setTimeout(()=>p.kill(),(secs+12)*1000);
    function clean(){clearTimeout(stop);signal?.removeEventListener('abort',onAbort);}
    p.on('error',e=>{clean();failed(e)});
    p.stdout.on('data',b=>{bytes+=b.length;if(bytes>16*1024*1024){bad=true;p.kill();return;}if(stream)stream(b);else output.push(b);});
    p.stderr.on('data',b=>{if(b.includes(0)){return;}if(stream)stream(b);else if(errors.reduce((n,v)=>n+v.length,0)<64000)errors.push(b);});
    p.stdin.on('error',()=>{});p.stdin.end(input);
    p.on('close',code=>{clean();if(bad){failed(Error('Guest output limit'));return;}if(stream){complete({exitCode:code??1});return;}
      if(code!==0){failed(Error('Guest operation failed ('+code+'): '+Buffer.concat(errors).toString('utf8').slice(0,2000)));return;}complete(Buffer.concat(output));});
  });
}
const bashOps={exec:(command,_cwd,{onData,signal,timeout})=>run(['/bin/bash','--noprofile','--norc','-c',command],{signal,timeout,stream:onData})};

export async function guestTools() {
  const [R,W,E,B]=await Promise.all(['read','write','edit','bash'].map(n=>import(pathToFileURL(join(sdk,n+'.js')).href)));
  const r={access:p=>run(['/usr/bin/test','-r',guestPath(p)]),readFile:p=>run(['/usr/bin/cat','--',guestPath(p)]),
    detectImageMimeType:async p=>{const h=await run(['/usr/bin/head','-c','16','--',guestPath(p)]);const s=h.toString('hex');return s.startsWith('89504e470d0a1a0a')?'image/png':s.startsWith('ffd8ff')?'image/jpeg':s.startsWith('47494638')?'image/gif':s.startsWith('52494646')&&h.toString('ascii',8,12)==='WEBP'?'image/webp':null;}};
  const w={mkdir:p=>run(['/usr/bin/mkdir','-p','--',guestPath(p)]),writeFile:(p,content)=>run(['/bin/sh','-c','cat > "$1"','_',guestPath(p)],{input:Buffer.from(content)})};
  const defs=[R.createReadToolDefinition(virtual,{operations:r,autoResizeImages:false}),W.createWriteToolDefinition(virtual,{operations:w}),E.createEditToolDefinition(virtual,{operations:{...r,...w}}),B.createBashToolDefinition(virtual,{operations:bashOps,exposeSessionEnvironment:false})];
  return defs.map(def=>({...def,execute:(id,args,signal,updated,ctx)=>def.execute(id,def.name==='bash'?args:{...args,path:virtualPath(args.path)},signal,updated,{...ctx,cwd:virtual})}));
}
export default async function extension(pi) {
  for(const tool of await guestTools())pi.registerTool(tool);
  pi.on('session_start',()=>{pi.setActiveTools(['read','write','edit','bash']); if(process.env.FORGEBENCH_PREFLIGHT==='1')writeFileSync(join(here,'rpc-active-tools.json'),JSON.stringify({active:pi.getActiveTools(),onlyGuestAdapter:true}));});
  pi.on('user_bash',()=>({operations:bashOps}));
}


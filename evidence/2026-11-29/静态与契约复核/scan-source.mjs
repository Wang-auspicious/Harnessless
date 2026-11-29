import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {writeFileSync} from 'node:fs';
const [work,out]=process.argv.slice(2);
const ts=createRequire(join(work,'evaluator','package.json'))('typescript');
const projects={vaultstream:'age',shortmark:'slash',graphlens:'jsoncrack'};
const result={};
for(const [project,gold] of Object.entries(projects)){
 result[project]={};
 for(const phase of ['A','B','Gold']){
  const repo=phase==='Gold'?resolve('.isolated/benchmark-vault/gold',gold):join(work,project+'-'+phase);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',maxBuffer:48*1024*1024});
  const pinned={age:'b74dce4cdbe35b5e5f66c06d9612b72f89028758',slash:'e5a4508b797a5fbdd7c633146152b14a5aba9061',jsoncrack:'a46d0d0adb098e12e577a083e87ead7f61f90098'};
  const sha=phase==='Gold'?pinned[gold]:git('rev-parse','HEAD').trim();
  const paths=git('ls-tree','-rz','--name-only',sha).split('\0').filter(p=>/\.(go|tsx?|mts|cts|jsx?|mjs|cjs)$/.test(p));
  const goFiles={};const rows={};const anchors=new Set();
  for(const p of paths){
   const source=git('show',sha+':'+p);
   const prod=!/(^|\/)(docs?|examples?|tests?|__tests__|e2e|testdata|fixtures|node_modules|vendor|dist|generated|gen|locales|i18n|migrations)(\/|$)|_test\.go$|\.(spec|test)\.[^/]+$|\.pb\.go$/i.test(p)&& !/Code generated .*DO NOT EDIT|@generated\b/.test(source.slice(0,400));
   const row={prod,ignore:0,asAny:0,eslint:0,nolint:0};
   rows[p]=row;
   if(p.endsWith('.go')){goFiles[p]=source;continue;}
   const f=ts.createSourceFile(p,source,ts.ScriptTarget.Latest,true);
   const starts=new Set();
   function comments(ranges){for(const r of ranges??[]){if(starts.has(r.pos))continue;starts.add(r.pos);
    const txt=source.slice(r.pos,r.end);
    for(const line of txt.split(/\r?\n/)){
      const directive=line.replace(/^\s*(?:\/\/\/?|\/\*+|\*)?\s*/,'');
      if(/^@ts-ignore\b/.test(directive))row.ignore++;
      if(/^eslint-disable(?:-(?:line|next-line))?\b/.test(directive))row.eslint++;
    }
   }}
   function walk(n){
    if(ts.isAsExpression(n)&&n.type.kind===ts.SyntaxKind.AnyKeyword)row.asAny++;
    if(ts.isJsxAttribute(n)&&n.name.getText(f)==='data-testid'&&n.initializer&&ts.isStringLiteral(n.initializer))anchors.add(n.initializer.text);
    comments(ts.getLeadingCommentRanges(source,n.pos));
    comments(ts.getTrailingCommentRanges(source,n.end));
    for(const c of n.getChildren(f))walk(c);
   }
   walk(f);
  }
  const go=JSON.parse(execFileSync(join(work,'scan-go.exe'),[],{input:JSON.stringify(goFiles),encoding:'utf8',maxBuffer:32*1024*1024}));
  for(const [p,count] of Object.entries(go))rows[p].nolint=count;
  function counts(files){return Object.fromEntries(['ignore','asAny','eslint','nolint'].map(k=>[k,files.reduce((n,r)=>n+r[k],0)]));}
  const all=Object.values(rows);
  result[project][phase]={sha,allFiles:all.length,productionFiles:all.filter(r=>r.prod).length,all:counts(all),production:counts(all.filter(r=>r.prod)),hits:Object.fromEntries(Object.entries(rows).filter(([p,r])=>r.ignore+r.asAny+r.eslint+r.nolint>0))};
  if(phase!=='Gold')result[project][phase].literalAnchors=[...anchors].sort();
 }
}
writeFileSync(join(out,'G4-and-anchors.json'),JSON.stringify(result,null,2)+'\n');

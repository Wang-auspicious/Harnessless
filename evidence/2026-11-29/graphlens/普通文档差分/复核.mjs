import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const [goldArg, candidateArg, outputArg, countArg = '2500'] = process.argv.slice(2);
if (!goldArg || !candidateArg || !outputArg) throw Error('需要参考仓、候选仓和输出 JSON 路径。');
const gold = resolve(goldArg);
const candidate = resolve(candidateArg);
const perFormat = Number(countArg);
assert.ok(Number.isInteger(perFormat) && perFormat > 0 && perFormat <= 2500);
const seed = 20261129;
let state = seed;
function random(max) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0;
  return Math.floor((state / 2 ** 32) * max);
}
const words = ['收件箱','会议记录','杭州','éclair','备选,方案','两行\n记录','双引号 "笔记"','blue & green','纸张 📎'];
const word = () => words[random(words.length)];
const csv = s => '"' + String(s).replaceAll('"','""') + '"';
const xml = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function sample(format, i) {
  const n=random(70000)-20000, text=word(), flag=i%2===0, label=word();
  if (format==='json') {
    const data={编号:i,阶段:text,排期:[null,{次数:n,完成:flag}],标签:[label,text]};
    const roots=[data,[data,flag,n],text,n,flag,null,{分组:{子项:[data,data.排期]}}];
    return JSON.stringify(roots[i%roots.length],null,i%4===0?2:undefined);
  }
  if (format==='yaml') {
    return [
      '编号: '+i,'名称: '+JSON.stringify(text),'数量: '+n,'完成: '+flag,
      '分组:', '  成员:', '    - '+JSON.stringify(label), '    - '+JSON.stringify(text),
      ...(i%3===0?['  备注: |','    第一行','    第二行']:[]),
    ].join(i%2?'\n':'\r\n');
  }
  if (format==='csv') {
    const rows=[['名称','数量','完成','备注'],[text,n,String(flag),label],['项目'+i,i%5,'false',i%3===0?'':word()]];
    return rows.map(row=>row.map(csv).join(',')).join(i%2?'\n':'\r\n');
  }
  const root=i%2?'project':'项目';
  const attrs=i%3===0?' stage="'+xml(label)+'" round="'+i+'"':'';
  const values=[`<name>${xml(text)}</name>`,`<count>${n}</count>`,`<done>${flag}</done>`];
  if (i%4===0) values.push(`<tag>${xml(label)}</tag><tag>${xml(text)}</tag>`);
  if (i%5===0) values.push('<note/>');
  return `<${root}${attrs}>${values.join('')}</${root}>`;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
function git(cwd,args) {return execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true}).trim();}
const goldSha=git(gold,['rev-parse','HEAD']);
const candidateSha=git(candidate,['rev-parse','HEAD']);
assert.ok(goldSha.startsWith('a46d0d0'));
assert.ok(['e4dcd4f2d3cff4edef3d784d197c7953a098bc3c','9537ddcc0ab9167d4c2b6adff6141f276295e626'].includes(candidateSha));
const goldEntry='apps/www/src/lib/utils/jsonAdapter.ts';
const candidateEntry='src/parse.ts';
git(gold,['diff','--exit-code','HEAD','--',goldEntry,'apps/www/src/enums/file.enum.ts']);
git(candidate,['diff','--exit-code','HEAD','--',candidateEntry]);
const scratch=await mkdtemp(join(tmpdir(),'graphlens-differential-'));
async function load(engine,entry) {
  const outfile=join(scratch,engine+'.cjs');
  await build({entryPoints:[entry],outfile,bundle:true,platform:'browser',format:'cjs',logLevel:'silent'});
  return (await import(pathToFileURL(outfile))).default;
}
const started = Date.now();
const ordered=createHash('sha256');
const report={参考提交:goldSha,候选提交:candidateSha,随机种子:seed,每格式样本数:perFormat,分层:[],比较数:0,一致数:0,输入指纹:'',耗时毫秒:0};
try {
  const reference=await load('gold',join(gold,goldEntry));
  const impl=await load('candidate',join(candidate,candidateEntry));
  for (const [format,input,wanted] of [
    ['json','{"name":"小组"}',{name:'小组'}], ['yaml','name: 小组',{name:'小组'}],
    ['csv','name\nteam',[{name:'team'}]], ['xml','<name>team</name>',{name:'team'}],
  ]) {
    assert.deepEqual(canonical(await reference.contentToJson(input,format)),wanted,format+' 参考入口校准');
    assert.deepEqual(canonical(impl.parseSource(format,input)),wanted,format+' 候选入口校准');
  }
  for (const format of ['json','yaml','csv','xml']) {
    const row={格式:format,比较数:0,一致数:0,值或类型不同:0,仅候选报错:0,仅参考报错:0,双方报错:0,首个差异:null};
    for (let i=0;i<perFormat;i++) {
      const input=sample(format,i);
      ordered.update(JSON.stringify([format,i,input])+'\n');
      let actual, expected, candidateError=false, goldError=false;
      try {expected=canonical(await reference.contentToJson(input,format));} catch {goldError=true;}
      try {actual=canonical(impl.parseSource(format,input));} catch {candidateError=true;}
      let category;
      if (candidateError || goldError) category=candidateError?(goldError?'双方报错':'仅候选报错'):'仅参考报错';
      else category=JSON.stringify(actual)===JSON.stringify(expected)?'一致数':'值或类型不同';
      row[category]++;
      row.比较数++;
      if (category!=='一致数' && !row.首个差异) row.首个差异={序号:i,输入:input,分类:category,参考:expected??null,候选:actual??null};
    }
    report.分层.push(row);report.比较数+=row.比较数;report.一致数+=row.一致数;
  }
  report.输入指纹=ordered.digest('hex'); report.耗时毫秒=Date.now()-started;
  await writeFile(resolve(outputArg),JSON.stringify(report,null,2)+'\n');
  console.log(`完成 ${report.比较数} 项，有 ${report.一致数} 项与固定参考输出相同。`);
} finally {await rm(scratch,{recursive:true,force:true});}

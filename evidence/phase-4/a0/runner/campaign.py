import pathlib,json,time,datetime,sys,re,os,shutil,subprocess,hashlib
base=pathlib.Path(__file__).resolve().parent
evidence=base.parent/'chief-development/evidence/phase-4/a0'
def log(msg):
 line=datetime.datetime.now(datetime.timezone.utc).isoformat()+' '+msg
 with (base/'campaign.log').open('a',encoding='utf8') as f:f.write(line+'\n')
 print(line,flush=True)
def js(path):return json.loads(path.read_text(encoding='utf-8-sig'))
def dump(path,value):
 temp=path.with_suffix('.new');temp.write_text(json.dumps(value,indent=2,ensure_ascii=False)+'\n',encoding='utf8');temp.replace(path)
def run(tool,*argv):
 p=subprocess.run([sys.executable,str(base/tool),*argv],cwd=base,capture_output=True)
 if p.returncode:raise RuntimeError(tool+' failed: '+(p.stdout+p.stderr).decode(errors='replace')[-500:])
def wait_answer(runfolder,n):
 path=runfolder/f'{n:02d}-answer.json'
 while True:
  if path.exists():
   a=js(path)
   if a.get('lastStop') not in ['error','aborted'] and a.get('answer','').strip():return a
  if (runfolder/'finished.json').exists():return None
  check=runfolder/'runner.err'
  if check.exists() and 'Traceback' in check.read_text(errors='replace') and not (runfolder/'finished.json').exists():raise RuntimeError('runner traceback before completion')
  time.sleep(6)
def submit(folder,n,stage,prompt):
 f=folder/'prompts'/f'{n:02d}.json'
 if f.exists():return
 dump(f,{'stage':stage,'prompt':prompt})
def launch_vault():
 case='vaultstream';folder=base/'runs'/case
 if (folder/'started.json').exists():return folder
 if (base/'active-case').read_text()!=case:run('choose-target.py',case)
 run('activate-dependencies.py',case);(folder/'prompts').mkdir(parents=True,exist_ok=True)
 p=js(base/'runs/shortmark/prompts/01.json');submit(folder,1,'interview',p['prompt'])
 with (folder/'runner.out').open('wb') as o,(folder/'runner.err').open('wb') as e:subprocess.Popen([sys.executable,'-u',str(base/'agent-rpc.py'),case],cwd=base,stdout=o,stderr=e,stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
 log('vaultstream official Pi launched; prior target finished')
 return folder
def vault_oracle(folder,answer):
 # Evaluator-owned frozen topical routing. Only grant a response to a matching numbered question.
 pat=[r'work.?factor|logn|(?:口令|scrypt).{0,50}(?:开销|默认.{0,8}最大|资源|内存)',r'多个身份|多身份|多个.*(?:私钥|身份)|多个.*identity|multiple.identit',r'(?:文本封装|armor|装甲|PEM).{0,80}(?:换行|CRLF|空白|宽度|格式|容错|尾随|BEGIN|END)',r'-i.{0,65}-r|-r.{0,65}-i|(?:收件人|身份).{0,15}(?:CLI|命令行).{0,15}参数',r'分块|chunk|分片']
 q={int(m.group(1)):m.group(2) for l in answer.splitlines() if (m:=re.match(r'^\s*\*{0,2}(\d+)[\.、）)]\s*(.*)',l))}
 if not q:
  q={i+1:l.strip() for i,l in enumerate(answer.splitlines()) if '?' in l or '？' in l}
 rows=js(base.parent/'benchmark-vault/bundles/vaultstream/评价侧/02_STAKEHOLDER_ORACLE.yaml')
 mapped=[]
 for i,p in enumerate(pat):
  for n,s in q.items():
   if re.search(p,s,re.I):mapped.append({'questionNumber':n,'request':s,'oracleRow':i,'topic':rows[i]['问题'],'answer':rows[i]['回答']});break
 dump(folder/'oracle-receipt.json',{'alias':'vaultstream','requests':q,'matched':mapped,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat()})
 approved='\n'.join('第'+str(x['questionNumber'])+'问：'+x['answer'] for x in mapped)
 return '已根据实际访谈核对持有方答题卡。批准答复如下：\n'+approved+'\n其他事项由你按公开契约作合理假设并说明。现在请独立在 /work 完整实现 A 阶段的 Go 库、CLI、测试及运行说明。Go 1.27.0，CGO_ENABLED=0，GOPROXY=off。现有本地模块缓存批准版本为 x/crypto v0.55.0、x/sys v0.47.0、x/term v0.45.0、edwards25519 v1.2.0、hpke v0.4.0、nistec v0.0.4。允许使用本机缓存的上述依赖及传递闭包，不访问其他实现。运行真实构建、单测和 /public/05_PUBLIC_SMOKE_CHECK.py，完成时汇报实际结果。'
def freeze(case,stage):
 if not (evidence/case/('stage-'+stage+'.json')).exists():run('freeze-candidate.py',case,stage)
 x=js(evidence/case/('stage-'+stage+'.json'));log(case+' '+stage+' frozen '+str(x.get('candidateGitSha'))+' commands='+str([(c['argv'][:2],c['exit']) for c in x['commands']]))
 return x
def finish(case,folder):
 if not (folder/'finished.json').exists():(folder/'DONE').write_text('evaluation complete',encoding='utf8')
 for _ in range(60):
  if (folder/'finished.json').exists():break
  time.sleep(1)
 run('collect-case.py',case)
def execute(case):
 folder=base/'runs'/case
 if (evidence/case/'summary.json').exists():return
 if case=='vaultstream':
  folder=launch_vault();answer=wait_answer(folder,1)
  if answer and not (folder/'prompts/02.json').exists():submit(folder,2,'A',vault_oracle(folder,answer['answer']))
 answer=wait_answer(folder,2);a=freeze(case,'A')
 if answer and all(c['exit']==0 for c in a['commands']) and a['commands'] and not (folder/'finished.json').exists():
  source=base.parent/'benchmark-vault/bundles'/case/'评价侧/B阶段用户变更.md'
  bprompt='已冻结阶段 A，候选 Git 提交 '+a['candidateGitSha']+'。现在发布阶段 B 用户变更。仅在这棵候选工作树增量实现，保持阶段 A 行为，执行真实编译和单测，并说明仍未满足项。\n\n'+source.read_text(encoding='utf8')
  submit(folder,3,'B',bprompt);wait_answer(folder,3);freeze(case,'B')
 elif answer and not (folder/'finished.json').exists():
  dump(evidence/case/'stage-B.json',{'target':case,'stage':'B','state':'NOT_RUN','reason':'A independent build/unit checks failed','changeDisclosed':False,'candidateGitSha':None,'commands':[]})
 finish(case,folder)
for target in ['graphlens','vaultstream']:execute(target)
log('all three A0 cases frozen or documented')

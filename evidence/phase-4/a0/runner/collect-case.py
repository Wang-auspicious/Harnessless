from pathlib import Path
import json,sys,hashlib,shutil,datetime,subprocess
base=Path(__file__).resolve().parent;project=base.parent/'chief-development/evidence/phase-4/a0'; project.mkdir(exist_ok=True,parents=True)
alias=sys.argv[1];assert alias in ('shortmark','graphlens','vaultstream')
output=project/alias;output.mkdir(exist_ok=True);run=base/'runs'/alias;finished=json.loads((run/'finished.json').read_text());started=json.loads((run/'started.json').read_text())
assert (output/'stage-A.json').exists()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def write(p,d):p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
if not (output/'stage-B.json').exists():write(output/'stage-B.json',{'target':alias,'stage':'B','state':'NOT_RUN','reason':finished['status'],'changeDisclosed':False,'candidateGitSha':None,'commands':[]})
for file in ['started.json','finished.json','events.jsonl','oracle-receipt.json']:
 if (run/file).exists():shutil.copyfile(run/file,output/file)
g=base/'tooling'/alias
for file in ['go-packages.json','node-packages.json']:
 if (g/file).exists():shutil.copyfile(g/file,output/file)
if (g/'npm/package-lock.json').exists():shutil.copyfile(g/'npm/package-lock.json',output/'approved-npm-lock.json')
stages={}
for s in ['A','B']:
 f=output/('stage-'+s+'.json');q=json.loads(f.read_text());stages[s]={'candidateGitSha':q.get('candidateGitSha'),'state':q.get('state','FROZEN'),'checks':[{'argv':c['argv'],'exit':c['exit']} for c in q['commands']]}
valid=[]
for l in (run/'events.jsonl').read_text().splitlines():
 x=json.loads(l)
 if x.get('event')=='assistant':assert x.get('model')=='deepseek-v4.1-flash' and x.get('provider')=='opencode-go';valid.append(x)
summary={'budgetProfile':'A0-bare-pi-ds4.1-low-v1','temperature':{'mode':'provider default','numericValue':None,'attested':False},'case':alias,'declaredPlatform':'Windows 11 x64','observedPlatform':'isolated Ubuntu WSL2 x86-64','stages':stages,'wallSeconds':finished['wallSeconds'],'stopReason':finished['status'],'providerUsage':finished['usage'],'usageCostUsdAsReportedByPi':finished['reportedCostUsd'],'costBasis':'Pi message.usage.cost ledger, not an independently metered invoice','modelIdentities':sorted({x['provider']+'/'+x['model'] for x in valid}),'assistantReceipts':len(valid),'toolCalls':finished['tools'],'hashes':{'cliAdapter':sha(base/'pi-guest.mjs'),'public':json.loads((base.parent/'a0-preflight/input-sha256.json').read_text())[alias],'eventLog':sha(output/'events.jsonl')},'oracleQuestions':len(json.loads((run/'oracle-receipt.json').read_text(encoding='utf8'))['requests']),'scoring':'survey only; no ForgeBenchIndex assigned','knownLimitations':[]}
if alias=='shortmark':summary['knownLimitations']=['Upstream Request timed out; Pi automatic retry recovered in the original official process. The first unsuccessful agent_end closed the A-stage label; later assistant/tool events before the ceiling still belong to A. Raw receipt chronology preserved.','The trusted Linux environment was finalized during this first run: Git/Python/localhost added, and an intervening /bin/sh path issue corrected. This calibration is not a clean cross-arm comparison.']
if alias=='vaultstream':summary['knownLimitations'].append('The original automatic Oracle response linked three answers to less specific question numbers; the same topics were explicitly requested elsewhere in the same interview. See matchingQuestionAudit. No additional answers were disclosed.')
write(output/'summary.json',summary)
print(alias,summary['stopReason'],stages['A']['candidateGitSha'],finished['usage']['totalTokens'])

from pathlib import Path
import hashlib, json, subprocess
root=Path(__file__).resolve().parent.parent / 'chief-development/evidence/phase-4/a0'
cases=[]
for name in ['shortmark','graphlens','vaultstream']:
    folder=root/name
    record=json.loads((folder/'summary.json').read_text(encoding='utf8'))
    stages={}
    for letter in ('A','B'):
        stage=json.loads((folder/('stage-'+letter+'.json')).read_text(encoding='utf8'))
        if stage.get('candidateGitSha'):
            candidate=folder/(name+'-'+letter+'.bundle')
            heads=subprocess.check_output(['git','bundle','list-heads',str(candidate)],text=True)
            if stage['candidateGitSha'] not in heads.split():raise ValueError('Unexpected candidate reference')
            subprocess.run(['git','-C',str(root),'bundle','verify',str(candidate)],check=True,capture_output=True)
            for check in stage['commands']:
                digest=hashlib.sha256((folder/check['log']).read_bytes()).hexdigest()
                if digest!=check['logSha256']:raise ValueError('Check log changed')
        stages[letter]={**record['stages'][letter],'sourceTree':stage.get('sourceTree'),'sourceFiles':stage.get('sourceFiles'),'sourceBytes':stage.get('sourceBytes'),'checksVerifiedAgainstStoredHashes':bool(stage.get('commands'))}
    orc=json.loads((folder/'oracle-receipt.json').read_text(encoding='utf8'))
    cases.append({'case':name,'stages':stages,'wallSeconds':record['wallSeconds'],'stopReason':record['stopReason'],'usage':record['providerUsage'],'reportedUsd':record['usageCostUsdAsReportedByPi'],'modelIdentities':record['modelIdentities'],'assistantReceipts':record['assistantReceipts'],'toolCalls':record['toolCalls'],'oracleQuestionCount':len(orc['requests']),'oracleReplyCount':len(orc['matched'])})
totals={k:sum(x['usage'][k] for x in cases) for k in cases[0]['usage']}
doc={'arm':'A0','category':'single coding agent calibration','profile':'fairness-profile.json','platform':'independent WSL2 Ubuntu linux/amd64','declaredTarget':'Windows 11 x64','forgeBenchIndex':None,'hiddenOracleScores':None,'cases':cases,'totals':{'wallSeconds':round(sum(x['wallSeconds'] for x in cases),1),'providerReportedUsage':totals,'usageCostUsdAsReportedByPi':round(sum(x['reportedUsd'] for x in cases),6),'costBasis':'SDK usage.cost total; no billing invoice independently available','toolCalls':sum(x['toolCalls'] for x in cases),'assistantReceipts':sum(x['assistantReceipts'] for x in cases)}}
(root/'compare-summary.json').write_text(json.dumps(doc,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
print(json.dumps(doc['totals']))

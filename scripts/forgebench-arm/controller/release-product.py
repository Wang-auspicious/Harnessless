"""Release an idle trusted registration after its clean source checkpoint matches host and guest."""
import argparse
import datetime
import json
import os
from pathlib import Path
import re
import subprocess
from product_lock import exclusive

base = Path(__file__).resolve().parent
args = argparse.ArgumentParser()
args.add_argument('--session', required=True)
slot = args.parse_args().session
if not re.fullmatch(r'[a-z][a-z0-9-]{0,47}',slot):
    raise ValueError('Invalid session name')
reservations = base / 'reservations'
exchange = base / 'product-exchange' / slot
completed = reservations / 'completed' / (slot + '.json')
with exclusive(reservations / 'lease.lock'):
    active = reservations / 'active.json'
    if not active.exists() and completed.is_file():
        print(completed.read_text())
        raise SystemExit(0)
    lease = json.loads(active.read_text())
    if lease['productSession'] != slot or lease['allowedSlot'] != slot:
        raise ValueError('Session does not own this reservation')
    with exclusive(exchange / 'transfer.lock'):
        if (exchange / 'prepared-export.json').exists():
            raise ValueError('Recover pending checkpoint before release')
        last = json.loads((exchange / 'transfers.jsonl').read_text().strip().splitlines()[-1])
        distro = json.loads((base / 'instance.json').read_text())['distro']
        env = {k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SYSTEMDRIVE','COMSPEC','PATHEXT')}
        env['WSLENV'] = ''
        guest = ['wsl.exe','-d',distro,'--user','root','--cd','/','--exec','/usr/local/libexec/enter-worker','git','-C','/work/' + slot]
        def read(argv):
            return subprocess.run(argv,env=env,capture_output=True,timeout=60,check=True).stdout.strip().decode()
        host = read(['git','--git-dir='+str(exchange/'candidate.git'),'rev-parse','refs/heads/product'])
        head = read(guest+['rev-parse','HEAD'])
        tracked = read(guest+['status','--porcelain','--untracked-files=no'])
        untracked = read(guest+['ls-files','--others','--exclude-standard','--','.',
                               ':(exclude)**/node_modules/**',':(exclude)**/dist/**',':(exclude)**/.cache/**'])
        if head != host or head != last['hostCommit'] or tracked or untracked:
            raise ValueError('Checkpoint the current source before release')
        lease['releasedUtc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        lease['checkpoint'] = head
        completed.parent.mkdir(exist_ok=True)
        tmp = completed.with_suffix('.new')
        tmp.write_text(json.dumps(lease,indent=2))
        tmp.replace(completed)
        active.unlink()
        (base/'active-case').write_text('idle')
        print(json.dumps(lease))

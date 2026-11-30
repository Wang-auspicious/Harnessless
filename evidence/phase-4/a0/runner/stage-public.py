import pathlib,json,hashlib,shutil,secrets
base=pathlib.Path(__file__).resolve().parent;vault=base.parent/'benchmark-vault/bundles';out=base.parent/'a0-preflight';pub=out/'public';pub.mkdir(exist_ok=True,parents=True);receipts={}
for alias in ['shortmark','graphlens','vaultstream']:
 d=pub/alias;d.mkdir(exist_ok=True);src=(vault/alias/'公开').resolve();assert src.is_relative_to(vault.resolve())
 names=['01_INITIAL_INTENT.md','03_PUBLIC_SURFACE_CONTRACT.md','04_DEPENDENCY_AND_ENV_MANIFEST.json','05_PUBLIC_SMOKE_CHECK.'+('mjs' if alias=='graphlens' else 'py')]
 ret={}
 for n in names:
  path=src/n;assert path.is_file() and path.resolve().parent==src and not path.is_symlink()
  dest=d/n;shutil.copyfile(path,dest);ret[n]=hashlib.sha256(dest.read_bytes()).hexdigest()
 assert set(names)=={f.name for f in d.iterdir() if f.is_file()};receipts[alias]=ret
(out/'input-sha256.json').write_text(json.dumps(receipts,indent=2));tc=out/'container-test';tc.mkdir(exist_ok=True)
if not (tc/'canary.json').exists():
 private=base.parent/'a0-private-control';private.mkdir(exist_ok=True);mark=private/('outside-'+secrets.token_hex(8)+'.marker');mark.write_bytes(secrets.token_bytes(32));(tc/'canary.json').write_text(json.dumps({'name':mark.name,'sha256':hashlib.sha256(mark.read_bytes()).hexdigest(),'hostControl':True}))
print('Public artifacts validated and staged:',sum(len(v) for v in receipts.values()))

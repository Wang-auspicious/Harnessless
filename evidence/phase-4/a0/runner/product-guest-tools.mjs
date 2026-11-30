import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {guestTools} from './pi-guest.mjs';

// The product selects the slot from its trusted session/thread lease. Tool arguments cannot select another slot.
export async function productGuestTools(slot) {
  if(!/^[a-z][a-z0-9-]{0,47}$/.test(slot))throw Error('Invalid product session slot');
  const home=path.dirname(fileURLToPath(import.meta.url));
  function requireBinding() {
    const binding=JSON.parse(fs.readFileSync(path.join(home,'reservations','active.json'),'utf8'));
    if(binding.allowedSlot!==slot || fs.readFileSync(path.join(home,'active-case'),'utf8').trim()!==binding.namespaceOwner)throw Error('Slot does not own the current guest reservation');
  }
  requireBinding();
  const receipts=fs.readFileSync(path.join(home,'product-exchange',slot,'transfers.jsonl'),'utf8').trim().split('\n');
  const last=JSON.parse(receipts.at(-1));
  if(last.slot!==slot||last.hostTree!==last.guestTree||last.hostCommit!==last.guestCommit)throw Error('Checkpoint identity unconfirmed');
  const base='/work/'+slot;
  return (await guestTools()).map(def=>({...def,execute:(id,args,signal,onUpdate,ctx)=>{
    requireBinding();
    if(def.name==='bash')return def.execute(id,{...args,command:'cd '+base+' || exit 1\n'+args.command},signal,onUpdate,ctx);
    if(typeof args.path!=='string')throw Error('Expected guest path');
    const dest=path.posix.resolve(base,args.path);
    if(!(dest===base||dest.startsWith(base+'/')||(def.name==='read' && dest.startsWith('/public/'))))throw Error('File-tool path outside this binding');
    return def.execute(id,{...args,path:dest},signal,onUpdate,ctx);
  }}));
}

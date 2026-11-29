() => {
 const controls=[], samples=[], skipped={};
 const label=e=>(e.getAttribute('aria-label')||e.innerText||e.getAttribute('title')||e.id||e.tagName).trim().slice(0,60);
 const scrollers=[document.scrollingElement,...document.querySelectorAll('*')].filter(e=>e && (e.scrollHeight>e.clientHeight+1||e.scrollWidth>e.clientWidth+1));
 const positions=scrollers.map(e=>[e,e.scrollLeft,e.scrollTop]);
 for(const el of document.querySelectorAll('button,a[href],input,select,textarea,[role=button],[role=link],summary,[tabindex="0"]')){
  if(el.matches(':disabled,[aria-disabled=true],input[type=hidden]')||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})||el.closest('[inert]'))continue;
  el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  const b=el.getBoundingClientRect(),cx=b.x+b.width/2,cy=b.y+b.height/2;
  if(!b.width||!b.height)continue;
  const actual=document.elementFromPoint(cx,cy);
  const rawHit=!!actual&&(el===actual||el.contains(actual)||[...el.labels||[]].some(l=>l.contains(actual)));
  let target={width:b.width,height:b.height,hit:rawHit,via:'element'};
  for(const proxy of el.labels||[]){
    if(!proxy.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
    proxy.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const r=proxy.getBoundingClientRect(),h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    if(h&&proxy.contains(h)&&r.width>=24&&r.height>=24 && (!target.hit||target.width<24||target.height<24)){
      target={width:r.width,height:r.height,hit:true,via:'label'};break;
    }
  }
  controls.push({label:label(el),width:+b.width.toFixed(1),height:+b.height.toFixed(1),hit:rawHit,effectiveWidth:+target.width.toFixed(1),effectiveHeight:+target.height.toFixed(1),effectiveHit:target.hit,via:target.via});
 }
 positions.reverse().forEach(([e,x,y])=>e.scrollTo({left:x,top:y,behavior:'instant'}));
 const rgba=s=>{const a=(s.match(/[\d.]+/g)||[]).map(Number);return [a[0],a[1],a[2],a[3]??1]};
 const blend=(front,back)=>front.slice(0,3).map((c,i)=>front[3]*c+(1-front[3])*back[i]);
 const hex=rgb=>'#'+rgb.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
 const seen=new Set(),walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
 while(walk.nextNode()){
  const n=walk.currentNode,e=n.parentElement,t=n.textContent.trim();if(!t||!e||e.closest('script,style,svg,option')||!e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
  const range=document.createRange();range.selectNodeContents(n);const r=range.getBoundingClientRect();
  if(!r.width||!r.height||r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)continue;
  let a=e,stack=[],reason;while(a){
   const s=getComputedStyle(a);if(s.opacity!=='1'||s.backgroundImage!=='none'){reason=s.opacity!=='1'?'opacity':'backgroundImage';break;}
   stack.push(rgba(s.backgroundColor));a=a.parentElement;
  }if(reason){skipped[reason]=(skipped[reason]||0)+1;continue;}
  let bg=[255,255,255];for(const layer of stack.reverse())bg=blend(layer,bg);
  const fg=hex(blend(rgba(getComputedStyle(e).color),bg)),back=hex(bg);const key=fg+'|'+back;
  if(!seen.has(key)){seen.add(key);samples.push({text:t.slice(0,40),color:fg,background:back,lc:+window.reviewContrast(fg,back).toFixed(2)});}
 }
 return {controls,apcaSamples:samples,apcaSkipped:skipped,bodyColor:getComputedStyle(document.body).color,bodyBackground:getComputedStyle(document.body).backgroundColor};
}

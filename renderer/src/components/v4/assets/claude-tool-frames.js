// Claude Desktop 6.28899.6.0 / ion-dist.asar.
// Xg: cb6930dae-lsuY_fBl.js. rI and iI: shared-9-BGHwpAny.js.
// The original component bodies use the application's React and CSS utility bindings.
import {Children, createContext, isValidElement as j} from 'react';
import {jsx as i, jsx as v} from 'react/jsx-runtime';
import {c as J9} from 'react/compiler-runtime';

const J8=Symbol.for('react.memo_cache_sentinel');
const RF=createContext(null), be=createContext(undefined);
const S=(...classes)=>classes.filter(Boolean).join(' ');
const st='calc(20px + 12px)';
const lF={paddingInlineStart:'calc(var(--cds-assistant-message-text-inset,0px) + 20px + 12px)'};
const uF={paddingInlineStart:`max(0px, var(--cds-assistant-message-text-inset,0px) - ${st})`};
function J0(e,t){return e[t]===J8}
function J1(e,t,n){return e[t]!==n}
function J2(e,t,n,r){return e[t]!==n||e[t+1]!==r}
function J3(e,t,n,r,i){return e[t]!==n||e[t+1]!==r||e[t+2]!==i}
function K0(e,t,n){return e[t]=n,n}
function K1(e,t,n,r){return e[t]=n,e[t+1]=r,r}
function K2(e,t,n,r,i){return e[t]=n,e[t+1]=r,e[t+2]=i,i}
function K3(e,t,n,r,i,a){return e[t]=n,e[t+1]=r,e[t+2]=i,e[t+3]=a,a}

function Xg(e){let $=J9(2),{children:t}=e;return J1($,0,t)?K1($,0,t,i("div",{className:"group/body py-md",children:i("div",{"data-standalone-card":!0,className:"shadow-[inset_0_0_0_1px_var(--cds-border)] forced-colors:not-focus-visible:outline-1 forced-colors:not-focus-visible:outline-solid forced-colors:not-focus-visible:-outline-offset-1 forced-colors:not-focus-visible:outline-[CanvasText] rounded-lg flex flex-col",children:t})})):$[1]}
function rI(e){let $=J9(12),{cells:t,labelPaths:n,marked:r,hung:i,leaving:a}=e,o=a&&"ps-0 transition-[padding-inline-start] duration-[400ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",s=J1($,0,o)?K1($,0,o,S("pt-sm pb-xs",o)):$[1],c=r?i?uF:lF:void 0,l=J0($,2)?K0($,2,S("[--cds-assistant-message-text-inset:0px] [--cds-assistant-message-text-stop:0px]","flex min-w-0 flex-col divide-y overflow-y-clip rounded-card shadow-card-ring")):$[2],u=n?.length?n:void 0,d=J1($,3,t)?K1($,3,t,t.map(iI)):$[4],f=J2($,5,u,d)?K2($,5,u,d,v("div",{className:l,children:v(RF.Provider,{value:"card",children:v(be.Provider,{value:u,children:d})})})):$[7];return J3($,8,s,c,f)?K3($,8,s,c,f,v("div",{className:s,style:c,children:f})):$[11]}
function iI(e,t){return v("div",{className:"min-w-0 px-md py-sm [--cds-row-radius:calc(var(--cds-radius)-0.125rem*var(--cds-rem-scale,1))] [--cds-assistant-message-text-inset:0px] [--cds-assistant-message-text-stop:0px]",children:e},j(e)&&e.key!==null?e.key:`cell:${t}`)}
export {Xg as ClaudeStandaloneCard};
export function ClaudeToolGroupFrame({children}) {
  return v(rI, {cells: Children.toArray(children)});
}

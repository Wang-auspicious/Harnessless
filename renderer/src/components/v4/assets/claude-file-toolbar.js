// Claude Desktop 18.19841.1.0 · cd2efac6e-VUXJWI3y.js (Lm and zm).
function Lm(e,t){if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;if(e.key==="ArrowDown"){e.preventDefault(),t();return}if(e.key!=="ArrowLeft"&&e.key!=="ArrowRight")return;let n=Array.from(e.currentTarget.closest("[data-file-breadcrumb]")?.querySelectorAll("[data-breadcrumb-segment]")??[]),r=n.indexOf(e.currentTarget),i=n[e.key==="ArrowRight"?r+1:r-1];r>=0&&i&&(e.preventDefault(),i.focus())}
export {Lm as breadcrumbKeyDown};
export const breadcrumbButtonClass = 'rounded-[3px] px-0.75 bg-transparent border-0 text-start cursor-default focus-visible:outline-hidden focus-visible:shadow-focus hover:bg-fill-ghost-hover aria-expanded:bg-fill-ghost-selected';
export const breadcrumbPopupClass = 'epitaxy-root break-words w-72 max-h-[min(24rem,var(--available-height))]';

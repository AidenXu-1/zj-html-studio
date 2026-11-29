/** Synthetic author contract: wrappers own visibility; the inner page owns content. */
export function wrappedDeck(count = 78, api = true): string {
  return `<!doctype html><style>
  html,body{margin:0;height:100%;overflow:hidden}#slides{position:fixed;inset:0;overflow:hidden}
  .frame{position:absolute;inset:0;visibility:hidden}.frame.cur{visibility:visible}
  .frame>.slide{position:absolute;inset:0;visibility:inherit}button{position:fixed;z-index:3;bottom:0}
  </style><main id="slides">${Array.from({length:count},(_,i)=>`<div class="frame${i===0?' cur':''}" id="p${i+1}"><section class="slide" id="s-${i}"><h1>Wrapped lesson ${i+1}</h1><p>WRAPPED_MATCH ${i+1}</p></section></div>`).join('')}</main>
  <button id="prev" aria-label="上一页">Prev</button><button id="next" aria-label="下一页" style="right:0">Next</button>
  <script>let current=0;const frames=[...document.querySelectorAll('.frame')];
  function show(n){if(!Number.isInteger(n)||n<0||n>=frames.length)return;current=n;frames.forEach((el,i)=>el.classList.toggle('cur',i===n));history.replaceState(null,'','#p'+(n+1))}
  prev.onclick=()=>show(current-1);next.onclick=()=>show(current+1);
  ${api?'window.__deck={count:frames.length,show};':''}
  </script>`;
}

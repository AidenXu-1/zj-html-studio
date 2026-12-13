// Real Obsidian only, on an explicitly marked disposable fixture.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { clickInPreview } from "./click-in-preview.mjs";

const vault = process.env.HTML_STUDIO_TEST_VAULT;
assert(vault && path.isAbsolute(vault));
assert.equal((await fs.readFile(path.join(vault, ".html-studio-runtime-test"), "utf8")).trim(), "disposable-test-vault");
const browser = await chromium.connectOverCDP(process.env.HTML_STUDIO_TEST_CDP ?? "http://127.0.0.1:9234");
const main = browser.contexts()[0].pages().find(p => p.url().startsWith("app://obsidian.md/index.html"));
assert.equal(await main.evaluate(() => app.vault.adapter.getBasePath()), vault);
const root = "画面比例 " + Date.now().toString(36);
const reportOnly = process.argv.includes("--measure");
const artifacts = process.env.HTML_STUDIO_TEST_ARTIFACTS;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#111;color:white;font:2vw system-ui}section{display:none}
section.active{display:grid;place-content:center;justify-items:center;height:100vh}
h1{font-size:6vw;margin:0;color:#ffd144}footer{position:fixed;inset:auto 4% 4%;border-top:1px solid #ffffff30;padding-top:2%;display:flex;justify-content:space-between}
button{font:inherit;border:none;background:transparent;color:inherit}
</style>` + Array.from({length:148},(_,i)=>
  '<section class="slide" id="p'+(i+1)+'"><h1>听见节奏</h1><p>跟着声音打四拍，在第三拍停一下。</p><div hidden>'+'<span>节奏</span>'.repeat(32)+'</div></section>'
).join("") + `<footer>AI 创作课 · 听节奏<button>下一页 〉</button></footer><script>
window.resizes=0;addEventListener("resize",()=>window.resizes++);
function draw(){const n=Number(location.hash.slice(2))||1;
document.querySelectorAll("section").forEach((s,i)=>{s.classList.toggle("active",i+1===n);s.ariaHidden=String(i+1!==n)})}
addEventListener("hashchange",draw);draw();document.querySelector("button").onclick=()=>location.hash="p2";
</script>`;
const previous = await main.evaluate(async ({html,root})=>{
  const plugin=app.plugins.plugins["zj-html-studio"];
  if(plugin.presenter.output)throw Error("Stop the test projection first");
  const before={settings:structuredClone(plugin.settings),size:app.loadLocalStorage("zj-html-studio:course-size:1")};
  app.saveLocalStorage("zj-html-studio:course-size:1",null);
  await app.vault.createFolder(root);
  const file=await app.vault.create(root+"/比例.html",html);
  plugin.settings.interactiveScopes.push(root);
  app.workspace.leftSplit.collapse();app.workspace.rightSplit.collapse();
  window.resizeTo(1500,940);
  await app.workspace.getLeaf("tab").openFile(file,{active:true});
  return before;
},{html,root});
const view = main.locator(".hs-course:visible");
const by = selector => view.locator(selector);
const frame = by(".html-studio-iframe").contentFrame();
const shot = async name => {
  if(artifacts) await view.screenshot({path:path.join(artifacts,name+".png"),scale:"css"});
};
const settle = async () => main.waitForTimeout(410);
let passed=false;
try {
  main.setDefaultTimeout(6000);
  await by(".html-studio-lecture-picker").getByText("/ 148").waitFor();
  await settle();
  const picker = by("[aria-label='选择课件页面']");
  const nav = by(".html-studio-lecture-nav");
  const start = await nav.boundingBox();
  await picker.click();
  for (const key of ["End","Home","ArrowDown","ArrowUp"]) {
    await main.keyboard.press(key);
    assert(await nav.evaluate(el=>{
      const list=el.querySelector(".html-studio-page-menu");
      const row=list.querySelector(":focus");
      if(!row)return false;
      const a=list.getBoundingClientRect(),b=row.getBoundingClientRect();
      return b.top>=a.top && b.bottom<=a.bottom;
    }),"Focused page must be visible on "+key);
    assert.deepEqual(await nav.boundingBox(),start);
  }
  await main.keyboard.press("Escape");
  assert(await picker.evaluate(el=>el===el.ownerDocument.activeElement));
  assert.deepEqual(await nav.boundingBox(),start);
  const geom=async label=>{
    const metrics=await view.evaluate(el=>{
      const rect=sel=>el.querySelector(sel).getBoundingClientRect();
      const f=rect(".html-studio-iframe"), box=rect(".html-studio-preview-canvas");
      return {w:f.width,h:f.height,fit:Math.min(box.width,box.height*16/9),
        center:Math.max(Math.abs(f.x+f.width/2-box.x-box.width/2),Math.abs(f.y+f.height/2-box.y-box.height/2))};
    });
    if(!reportOnly) {
      assert(Math.abs(metrics.w-metrics.fit)<1 && Math.abs(metrics.h*16/9-metrics.w)<1 && metrics.center<1, label+JSON.stringify(metrics));
    }
    return [label,Math.round(metrics.w),Math.round(metrics.h)];
  };
  const samples=[await geom("prep")];
  await frame.locator("body").evaluate(()=>{window.resizes=0;window.token=1;});
  if(!reportOnly){
    // A quick release can arrive at a new position without a final move.
    const grip=by(".hs-course-dock > .hs-course-split");
    const box=await grip.boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    const input=await main.context().newCDPSession(main);
    try{
      await main.mouse.move(x,y);
      await input.send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",buttons:1,clickCount:1});
      await input.send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y:y-55,button:"left",buttons:0,clickCount:1});
      await settle();
      assert(Math.abs((await grip.boundingBox()).y-box.y+55)<2,"Missed the release position");
    }finally{
      await input.detach();
    }
    await grip.press("Home");await settle();
  }
  for(const [selector,dx,dy,label] of [[".hs-course-dock",0,-134,"tall"],[".hs-course-panel",-95,0,"wide"]]){
    const grip=by(selector+" > .hs-course-split");
    const box=await grip.boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await main.mouse.move(x,y);await main.mouse.down();
    await main.mouse.move(x+dx,y+dy,{steps:24});await main.mouse.up();
    await settle();
    samples.push(await geom(label));
    if(!reportOnly)assert(Math.abs((await grip.boundingBox())[dy?"y":"x"]-box[dy?"y":"x"])>24);
    await grip.press("Home");await settle();
  }
  const fold=by(".hs-rail-fold"),expand=by(".hs-lecture-toggle");
  for (const mode of ["讲课","备课"]) {
    await by(".hs-course-modes").getByText(mode).click();await settle();
    samples.push(await geom(mode));
    await fold.click();await settle();
    if(!reportOnly){
      assert.equal((await expand.innerText()).trim(),"展开讲稿");
      assert.equal(await expand.getAttribute("aria-expanded"),"false");
      if(mode==="备课")await shot("fit-folded");
    }
    samples.push(await geom(mode+" closed"));
    await expand.click();await settle();
    assert(await fold.isVisible());
  }
  const counts=await frame.locator("body").evaluate(()=>({resizes:window.resizes,token:window.token}));
  process.stdout.write(JSON.stringify({samples,counts})+"\n");
  if(!reportOnly){
    assert.deepEqual(counts,{resizes:0,token:1});
    await shot("fit-prep");
    for(const zoom of [50,125,200,100]){
      await main.evaluate(zoom=>{const s=app.plugins.plugins["zj-html-studio"].presenter.source;s.zoom=zoom;s.applyZoom();},zoom);
      const bounds=await by(".html-studio-iframe").boundingBox();
      assert(Math.abs(bounds.width-samples[0][1]*zoom/100)<1.1);
    }
    await clickInPreview(main,by(".html-studio-iframe"),frame.locator("button"));
    await main.waitForFunction(()=>app.plugins.plugins["zj-html-studio"].presenter.context.deck.current===2);
    await fold.click();await settle();
    for(const w of [1240,745,620,510,418,385,356,320]){
      await view.evaluate((el,w)=>{el.style.width=w+"px";},w);
      await settle();
      const visible=await expand.evaluate(el=>{
        const toolbar=el.closest(".html-studio-toolbar"), r=el.getBoundingClientRect(), b=toolbar.getBoundingClientRect();
        return r.width>0 && r.right<=b.right+1 && toolbar.scrollWidth<=toolbar.clientWidth+1;
      });
      if(!visible)await shot("overflow-"+w);
      assert(visible,"Toolbar overflow at width "+w);
      await geom("width "+w);
    }
    await expand.click();await settle();assert(await fold.isVisible());
    // On restart a linked manuscript can open before the author creates
    // the slides. Closing that rail must keep the now-recognized course.
    await main.evaluate(async root=>{
      const plugin=app.plugins.plugins["zj-html-studio"];
      const file=await app.vault.create(root+"/延时.html","<!doctype html><body>加载课件</body>");
      const notes=await app.vault.create(root+"/预先关联.md","## 第 1 页\n第一段\n\n## 第 2 页\n第二段");
      await plugin.setLectureAssociation(file.path,notes.path);
      await app.workspace.getLeaf("tab").openFile(file,{active:true});
    },root);
    const loading=main.locator(".hs-course:visible:not(.hs-deck-fit)");
    await loading.locator(".hs-rail-fold").waitFor();
    await loading.locator("iframe").contentFrame().locator("body").evaluate(body=>{
      const first=document.createElement("section"),second=document.createElement("section");
      first.id="p01";first.className="slide active";first.textContent="开场";
      second.id="p02";second.className="slide";second.hidden=true;second.textContent="下一段";
      body.replaceChildren(first,second);
    });
    await main.locator(".hs-deck-fit:visible .hs-rail-fold").waitFor();
    await settle();
    await fold.click();await settle();
    assert(await expand.isVisible(),"Closing early-opened notes discarded the course");
    assert(await by(".hs-course-dock").isVisible());
    await expand.click();await settle();
    assert(await fold.isVisible());
    process.stdout.write("OK linked notes before deck detection\n");
  }
  passed=true;
}finally{
  await main.evaluate(async ({previous,root,passed})=>{
    for(const leaf of app.workspace.getLeavesOfType("html-studio-preview"))if(leaf.view.file?.path.startsWith(root+"/"))leaf.detach();
    const plugin=app.plugins.plugins["zj-html-studio"];
    plugin.settings=previous.settings;
    app.saveLocalStorage("zj-html-studio:course-size:1",previous.size);
    if(passed)await app.vault.trash(app.vault.getAbstractFileByPath(root),false);
  },{previous,root,passed});
  await browser.close();
}

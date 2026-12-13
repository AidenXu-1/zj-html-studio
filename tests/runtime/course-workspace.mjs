// Only a disposable native test vault may run this workflow. No OS clipboard writes.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const vault = process.env.HTML_STUDIO_TEST_VAULT;
const artifacts = process.env.HTML_STUDIO_TEST_ARTIFACTS;
assert(vault && path.isAbsolute(vault));
assert.equal((await fs.readFile(path.join(vault, ".html-studio-runtime-test"), "utf8")).trim(), "disposable-test-vault");
const browser = await chromium.connectOverCDP(process.env.HTML_STUDIO_TEST_CDP ?? "http://127.0.0.1:9234");
const ctx = browser.contexts()[0];
const main = ctx.pages().find(p => p.url().startsWith("app://obsidian.md/index.html"));
assert.equal(await main.evaluate(() => app.vault.adapter.getBasePath()), vault);
await main.bringToFront();
await main.evaluate(()=>{window.resizeTo(1500,940);app.workspace.leftSplit.collapse();app.workspace.rightSplit.collapse();});
const report = (...args) => process.stdout.write(args.join(" ") + "\n");
const errors = [];
main.on("pageerror", e => { errors.push(e.message); report("ERROR", e.message); });
main.setDefaultTimeout(6500);
const root = "课堂练习 · " + Date.now().toString(36);
const folder = path.join(vault, root);
const by = selector => main.locator(".hs-course:visible").locator(selector);
const shot = async name => {
  if (!artifacts) return;
  await fs.mkdir(artifacts, { recursive: true });
  await main.waitForTimeout(420);
  await main.screenshot({ path: path.join(artifacts, name + ".png"), scale: "css" });
};
const titles = ["听见节奏", "一起数四拍", "哪一段少了一拍？", "揭晓答案", "给镜头配节奏", "轮到你来试"];
const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;background:#100f0e;color:#f8f5ed;font:2vw/1.6 system-ui;text-align:center}section{display:none}section.active{height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center}h1{font-size:5vw;color:#ffd044;margin:0}footer{position:fixed;inset:auto 5% 4%;display:flex;justify-content:space-between;border-top:1px solid #ffffff24;padding-top:2%;font-size:1.6vw}button{color:white;background:transparent;border:0;font-size:1.6vw;cursor:pointer}.beats{display:flex;gap:3vw}.beats span{color:#ffd044;border:1px solid #ffd04480;border-radius:100%;width:5vw;line-height:5vw}.beats span:nth-child(3){border-style:dashed;color:#aaa}</style></head><body>' +
titles.map((title,i)=>'<section id="p' + (i+1) + '" class="slide"><h1>' + title + '</h1><p>用手指跟着数，一、二、三、四。</p><div class="beats"><span>1</span><span>2</span><span>3</span><span>4</span></div></section>').join("") +
'<footer><strong>AI 创作课　｜　听节奏</strong><div><button id="prev">〈</button><span id="n"></span><button id="next">〉</button></div></footer><script>let i=1;function draw(){i=Number(location.hash.slice(2))||1;document.querySelectorAll("section").forEach((el,k)=>{el.classList.toggle("active",k+1===i);el.setAttribute("aria-hidden",String(k+1!==i))});n.textContent=i+" / 6"}addEventListener("hashchange",draw);draw();next.onclick=()=>location.hash="p"+Math.min(6,i+1);prev.onclick=()=>location.hash="p"+Math.max(1,i-1);</script></body></html>';
const manuscript = titles.map((_,i)=>"## 第 " + (i+1) + " 页\n\n" + (i===2 ? "接下来有四段声音。大家先跟着打拍子，听完再告诉我，哪一段少了一拍？\n\n先别说答案，伸出手指比个数字。" : "第 " + (i+1) + " 页的原稿，请大家跟着一起数拍子。")).join("\n\n");
const jump = async n=>{
  const page = by("input[aria-label='跳转到课件页码']");
  await page.fill(String(n));
  await page.press("Enter");
  await main.waitForFunction(n=>app.plugins.plugins["zj-html-studio"].presenter.context?.deck.current===n,n);
  await by(".hs-rail-page h2").filter({hasText:titles[n-1]}).waitFor();
};
const open = async () => {
  await main.evaluate(async root=>{
    const file=app.vault.getAbstractFileByPath(root+"/听节奏.html");
    const leaf=app.workspace.getLeaf("tab");
    await leaf.openFile(file,{active:true});
    for(const old of app.workspace.getLeavesOfType("html-studio-preview"))if(old!==leaf && old.view.file?.path?.startsWith(root+"/"))old.detach();
  },root);
  await by(".hs-fb-field").waitFor();
  await main.waitForFunction(root=>{
    const p = app.plugins.plugins["zj-html-studio"].presenter;
    return p.context?.filePath===root+"/听节奏.html" && p.context.deck.pages.length===6 &&
      p.source.searchBridgeReady && !p.source.activePageRestoreState;
  },root);
  await main.waitForTimeout(320);
  await jump(3);
  await main.waitForTimeout(380);
};
const menu = label => main.locator(".menu:visible .menu-item").filter({hasText:label}).first().click();
let previous;
try {
  previous = await main.evaluate(async ({root,html,manuscript})=>{
    const plugin=app.plugins.plugins["zj-html-studio"];
    const settings=JSON.parse(JSON.stringify(plugin.settings));
    const vault=app.vault;
    await vault.createFolder(root);
    await vault.create(root+"/听节奏.html",html);
    await vault.create(root+"/听节奏.md",manuscript);
    plugin.settings.interactiveScopes.push(root);
    await plugin.saveData(plugin.settings);
    window.priorExports = vault.getMarkdownFiles().map(f=>f.path);
    const clip = navigator.clipboard;
    const method = Object.getOwnPropertyDescriptor(clip,"writeText");
    if (Object.isExtensible(clip) && (!method || method.configurable)) {
      const mock = async text => { window.testCopied=text; };
      Object.defineProperty(clip,"writeText",{configurable:true,value:mock});
      window.testClipboard = {clip,method,mock};
    }
    return settings;
  },{root,html,manuscript});
  await open();
  const field=by(".hs-fb-field");
  const add=async text=>{await field.fill(text);await by(".hs-fb-save").click();};
  const divider = by(".hs-course-dock .hs-course-split");
  const before = await by(".hs-course-dock").boundingBox();
  await divider.press("ArrowUp");
  await main.waitForTimeout(400);
  const adjusted = await by(".hs-course-dock").boundingBox();
  assert.equal(adjusted.height, before.height + 16);
  const mode = name => by(`.hs-fb-mode[value="${name}"]`);
  const checkMode = async (name, group = by(".hs-fb-modes")) => {
    const modes = await group.evaluate(async el=>{
      // Opacity transitions finish after aria-pressed updates. Check what the teacher actually sees.
      const animations = el.getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime));
      await Promise.allSettled(animations.map(a=>a.finished));
      return [...el.querySelectorAll(".hs-fb-mode")].map(button=>{
        const icon = button.querySelector("svg.lucide-check");
        return [button.value, button.getAttribute("aria-pressed"), icon?.checkVisibility({opacityProperty:true,visibilityProperty:true})];
      });
    });
    assert.deepEqual(modes,["original","new"].map(value=>[value,String(value===name),value===name]));
  };
  const checkEmpty = async () => {
    for (const button of [by(".hs-fb-send"),by(".hs-fb-all"),by(".hs-fb-more")]) {
      assert(await button.isVisible() && await button.isDisabled());
    }
    for (const button of [mode("original"),mode("new")]) assert(await button.isVisible() && await button.isEnabled());
    assert.doesNotMatch(await by(".hs-fb-heading").innerText(),/撤销|已删除|已清空/);
  };
  await checkEmpty();
  await checkMode("original");
  // Simulate a vault theme's press style without depending on any installed theme.
  // A normal click misses layout changes between pointerdown and pointerup.
  const stablePress = async (target, neighbors) => {
    const measure = () => target.evaluate((el, selector) => {
      const rect = node => {
        const {x,y,width,height} = node.getBoundingClientRect();
        return [x,y,width,height];
      };
      const range = document.createRange();
      range.selectNodeContents(el);
      const [x,y,w,h] = rect(el.querySelector("svg") ?? range);
      return [rect(el),[x+w/2,y+h/2],...Array.from(el.closest(".hs-course").querySelectorAll(selector),rect)];
    },neighbors);
    const start = await measure();
    const [x,y,w,h] = start[0];
    await main.mouse.move(x+w/2,y+h/2);
    await main.mouse.down();
    try {
      await main.waitForTimeout(180);
      assert.deepEqual(await measure(),start,"Button or nearby content moved while pressed");
    } finally { await main.mouse.up(); }
    await main.waitForTimeout(380);
    assert.deepEqual(await measure(),start,"Button or nearby content moved on release");
  };
  const stress = await main.addStyleTag({content:
    "button:not(button.clickable-icon):active { padding: 10px 12px 8px; transform: translateY(1px); }"
  });
  try {
    const more = by(".hs-fb-more");
    const arrow = by("[aria-label='选择课件页面']");
    const tabs = by(".hs-course-modes button");
    await stablePress(more,".hs-fb-heading button");
    assert.equal(await more.getAttribute("aria-expanded"),"false");
    for (const state of ["true","false"]) {
      await stablePress(arrow,".html-studio-lecture-picker > *, .html-studio-lecture-nav");
      assert.equal(await arrow.getAttribute("aria-expanded"),state);
      assert.equal(await by(".html-studio-lecture-nav .html-studio-page-menu").isVisible(),state==="true");
    }
    for (const tab of [tabs.last(),tabs.first()]) {
      await stablePress(tab,".hs-course-modes button, .html-studio-view-toggle");
      assert.equal(await tab.getAttribute("aria-pressed"),"true");
    }
    await field.fill("测试菜单");
    for (const state of ["true","false"]) {
      await stablePress(more,".hs-fb-heading button");
      assert.equal(await more.getAttribute("aria-expanded"),state);
      assert.equal(await main.locator(".menu:visible").filter({hasText:"导出 Markdown"}).count(),Number(state==="true"));
    }
    await more.click();
    await main.keyboard.press("Escape");
    assert.equal(await more.getAttribute("aria-expanded"),"false");
    await field.fill("");
  } finally { await stress.evaluate(style=>style.remove()); }
  report("OK held presses, menu toggles, adjacent controls and tab labels");
  const toolbar = by(".hs-fb-heading");
  const labels = ["原稿优化","创建新版","先改这些","全部发给AI","意见选项"];
  assert.deepEqual(await toolbar.locator("button:not([hidden])").evaluateAll(nodes=>nodes.map(el=>el.getAttribute("aria-label"))),labels);
  assert.deepEqual(await toolbar.locator(".hs-fb-mode, .hs-fb-all, .hs-fb-send").allTextContents(),labels.slice(0,4));
  assert(await toolbar.locator(".hs-fb-all svg.lucide-list-checks").isVisible());
  assert(await toolbar.locator(".hs-fb-send svg.lucide-send").isVisible());
  await shot("00-empty");
  assert(await by(".hs-fb-title").evaluate(el=>getComputedStyle(el).color === getComputedStyle(el.closest(".html-studio-feedback")).color));
  const emptyField=await field.boundingBox();
  await by(".hs-fb-page").click();
  assert(await field.evaluate(el=>el===el.ownerDocument.activeElement));
  await field.fill("很长的意见。".repeat(500));
  assert.equal((await by(".hs-course-dock").boundingBox()).height, adjusted.height);
  assert.deepEqual(await field.boundingBox(),emptyField);
  assert(await by(".hs-fb-more").isEnabled());
  assert(await by(".hs-fb-send").isDisabled());
  await mode("new").click();
  assert.equal(await field.inputValue(),"很长的意见。".repeat(500));
  await checkMode("new");
  await mode("original").click();
  await divider.press("Home");
  await main.waitForTimeout(400);
  await add("第一段声音再轻一点。");
  await add("试听完毕后，保留听过的标记。");
  await by(".hs-fb-author").last().fill("林老师");
  await by(".hs-fb-edit").last().click();
  await field.fill("每段试听结束后，在按钮旁保留一个小勾。");
  await field.blur();
  await field.fill("请检查字距。");
  await by(".hs-fb-next").click();
  await main.waitForFunction(()=>app.plugins.plugins["zj-html-studio"].presenter.context?.deck.current===4);
  assert.equal(await by(".hs-fb-copy").count(),0);
  assert(await by(".hs-fb-all").isEnabled() && await by(".hs-fb-send").isEnabled());
  await add("先揭晓答案，再展示四拍。");
  await field.fill("未记下的草稿");
  await jump(3);
  await by(".hs-fb-delete").last().click();
  assert.equal(await by(".hs-fb-copy").count(),2);
  assert.doesNotMatch(await by(".hs-fb-heading").innerText(),/撤销|已删除/);
  const overflow = await by(".html-studio-feedback").evaluate(dock=>{
    const previous = dock.style.width;
    const head = dock.querySelector(".hs-fb-heading");
    const failures = [];
    try {
      for(const width of [280,320,334,335,365,366,375,400,401,440,441,480,481,580,690,691,768,850,851,920,921,940,941,975,976,1026]) {
        dock.style.width = width+"px";
        const rect = head.getBoundingClientRect();
        const seen = [];
        for(const control of head.querySelectorAll(".hs-fb-title, button:not([hidden])")) {
          const box = control.getBoundingClientRect();
          const label = control.getAttribute("aria-label") ?? control.innerText;
          if(!box.width || !box.height || box.right>rect.right+1 || box.bottom>rect.bottom+1 || box.left<rect.left-1 || box.top<rect.top-1) {
            failures.push([width,label,"out of bounds"]);
          }
          // The next action can wrap to a lower row but cannot cover or precede an earlier action.
          for(const prior of seen) {
            if(box.top<prior.box.bottom-1 && (box.bottom<=prior.box.top+1 || box.left<prior.box.right-1)) {
              failures.push([width,prior.label,label,"overlap or wrong order"]);
            }
          }
          seen.push({label,box});
        }
      }
    } finally { dock.style.width = previous; }
    return failures;
  });
  assert.deepEqual(overflow,[]);
  const canMock = await main.evaluate(()=>!!window.testClipboard && navigator.clipboard.writeText===window.testClipboard.mock);
  if(canMock){
  await by(".hs-fb-send").click();
  const full = await main.evaluate(()=>window.testCopied);
  assert.match(full,/原稿优化/);
  assert.doesNotMatch(full,/创建新版/);
  assert.match(full,/林老师｜每段/);
  assert.match(full,/先揭晓答案/);
  assert(!full.includes("未记下的草稿"));
  } else report("Native clipboard cannot be mocked. Exercising Markdown only.");
  await mode("new").click();
  await jump(4);
  await checkMode("new");
  assert.equal(await field.inputValue(),"未记下的草稿");
  await jump(3);
  await checkMode("new");
  if(canMock){
    await by(".hs-fb-send").click();
    const next = await main.evaluate(()=>window.testCopied);
    assert.match(next,/创建新版/);
    assert.doesNotMatch(next,/原稿优化|未记下的草稿/);
    assert.match(next,/第一段声音/);
    report("OK one-click copy, both prompt modes, cross-page persistence");
  }
  await by(".hs-fb-all").click();
  const choices = main.locator(".hs-fb-option");
  await choices.first().waitFor();
  assert.equal(await main.locator(".html-studio-feedback-modal .modal-title").innerText(),"先改这些");
  assert.equal(await choices.count(),3);
  const selectAll=main.locator(".hs-fb-selection input");
  assert(await main.locator(".hs-fb-clipboard").isDisabled());
  await selectAll.click();
  assert.equal(await main.locator(".hs-fb-option input:checked").count(),3);
  await selectAll.click();
  assert(await main.locator(".hs-fb-export").isDisabled());
  await choices.last().click();await choices.nth(1).click();
  const switchInDialog = main.locator(".html-studio-feedback-modal .hs-fb-modes");
  await checkMode("new",switchInDialog);
  assert.equal(await switchInDialog.locator("[aria-pressed=true]").textContent(),"创建新版");
  await switchInDialog.getByText("原稿优化").click();
  await checkMode("original");
  await checkMode("original",switchInDialog);
  await switchInDialog.getByText("创建新版").click();
  await checkMode("new");
  await checkMode("new",switchInDialog);
  assert(await selectAll.evaluate(el=>el.indeterminate));
  assert.equal(await main.locator(".hs-fb-selection [aria-live]").textContent(),"已选 2 / 3");
  if (artifacts) await main.locator(".notice:visible").filter({hasText:"已复制"}).first().waitFor({state:"hidden",timeout:8000});
  await shot("02-selection");
  await main.locator(".hs-fb-export").click();
  if(canMock){
  await main.locator(".hs-fb-clipboard").click();
  const selected = await main.evaluate(()=>window.testCopied);
  assert.match(selected,/\[3-2\] 林老师/);
  assert.match(selected,/\[4-1\] 我/);
  assert(selected.indexOf("[3-2]")<selected.indexOf("[4-1]"));
  assert.match(selected,/修改回执/);
  assert.match(selected,/创建新版/);
  assert.doesNotMatch(selected,/原稿优化/);
  assert(!selected.includes("第一段声音")&&!selected.includes("未记下"));
  }else await main.keyboard.press("Escape");
  await main.waitForFunction(async ()=>{
    const files=app.vault.getMarkdownFiles().filter(f=>f.name.includes("所选修改意见") && !window.priorExports.includes(f.path));
    if(files.length!==1)return false;
    const content=await app.vault.read(files[0]);
    return content.includes("创建新版") && content.includes("林老师") && content.includes("先揭晓答案") && !content.includes("第一段声音") && !content.includes("未记下的草稿");
  });
  report("OK separate suggestions, author, live edits, scope and exports");
  const editor = by(".hs-rail-text .cm-content");
  await editor.click();
  await main.keyboard.insertText("原来逐页记录的讲稿");
  await editor.blur();
  await main.waitForFunction(root=>app.plugins.plugins["zj-html-studio"].settings.lectureNotes[root+"/听节奏.html"],root);
  await by("[aria-label='讲稿选项']").click();
  await menu("关联讲稿");
  const suggest=main.locator(".prompt-input:visible");
  await suggest.fill(root+"/听节奏.md");
  await main.locator(".suggestion-item:visible").filter({hasText:root+"/听节奏.md"}).first().click();
  await main.getByRole("button",{name:"讲课也用这份",exact:true}).click();
  await by(".hs-rail-text").getByText(/接下来有四段/).first().waitFor();
  await shot("01-prep");
  await by(".hs-rail-text .html-studio-lecture-block").first().click();
  await main.keyboard.insertText("听之前先闭上眼睛。");
  await main.waitForFunction(async root=>(await app.vault.read(app.vault.getAbstractFileByPath(root+"/听节奏.md"))).includes("听之前先闭上眼睛。"),root);
  const changed=await fs.readFile(path.join(folder,"听节奏.md"),"utf8");
  assert.equal(changed.replace("听之前先闭上眼睛。",""),manuscript);
  report("OK manual lecture plus original exact write");
  await by(".hs-rail-fold").click();await main.waitForTimeout(420);
  assert(await by(".hs-lecture-toggle").isVisible());
  await by(".hs-lecture-toggle").click();await main.waitForTimeout(420);
  await by(".hs-course-modes").getByText("讲课").click();
  await by(".hs-rail-timer").click();
  await by(".hs-rail-peek").click();
  await by(".hs-rail-preview").getByText(/第 4 页的原稿/).waitFor();
  await shot("03-teach");
  assert(await by(".hs-course-dock").evaluate(el=>el.inert));
  await by(".html-studio-projection-button").click();
  const atAudience = async page=>main.waitForFunction(page=>{
    const output=app.plugins.plugins["zj-html-studio"].presenter.output;
    return output?.ready && output.acknowledgedPage===page;
  },page,{timeout:14000});
  await atAudience(3);
  await by(".hs-course-modes").getByText("备课").click();
  await jump(4);
  await main.waitForTimeout(650);
  assert.deepEqual(await main.evaluate(()=>{const p=app.plugins.plugins["zj-html-studio"].presenter;return [p.output.acknowledgedPage,p.isHeld(p.source)];}),[3,true]);
  await by(".hs-course-held button").click();await atAudience(4);
  await by(".html-studio-view-toggle").click();
  await main.waitForFunction(()=>app.plugins.plugins["zj-html-studio"].presenter.source.viewMode==="source");
  await by(".hs-course-held button").click();
  await main.waitForFunction(()=>app.plugins.plugins["zj-html-studio"].presenter.source.viewMode==="preview");
  await atAudience(4);
  await by(".html-studio-projection-button").click();
  await by(".hs-course-modes").getByText("备课").click();
  await main.waitForTimeout(420);
  assert.equal(await field.inputValue(),"未记下的草稿");
  report("OK dual window, private hold, explicit resync, timer, next page");
  await open();
  await checkMode("original");
  assert.equal(await by(".hs-fb-author").last().inputValue(),"林老师");
  await by(".hs-rail-text").getByText(/听之前先闭上眼睛/).first().waitFor();
  await by(".hs-fb-more").click();await menu("导出 Markdown");
  await main.waitForFunction(async ()=>{
    const files=app.vault.getMarkdownFiles().filter(f=>f.name.includes("修改意见") && !f.name.includes("所选") && !window.priorExports.includes(f.path));
    if(files.length!==1)return false;
    const content=await app.vault.read(files[0]);
    return content.includes("原稿优化") && content.includes("林老师") && content.includes("未记下的草稿") && !content.includes("听之前先闭上眼睛");
  });
  if(canMock) {
    await main.evaluate(()=>{ Object.defineProperty(window.testClipboard.clip,"writeText",{
      configurable:true, value:async()=>{throw new Error("Clipboard blocked for test");}
    }); });
    await mode("new").click();
    await by(".hs-fb-send").click();
    const manual = main.locator(".hs-fb-manual");
    await manual.waitFor();
    assert.match(await manual.inputValue(),/修改回执/);
    assert.match(await manual.inputValue(),/创建新版/);
    assert(!(await manual.inputValue()).includes("未记下的草稿"));
    await main.keyboard.press("Escape");
    report("OK manual copy when clipboard access fails");
  }
  await by(".hs-fb-more").click();await menu("清空全部意见");
  await checkEmpty();
  await add("最后一条");
  await by(".hs-fb-delete").click();
  await checkEmpty();
  await open();
  await checkEmpty();
  await checkMode("original");
  assert.deepEqual(errors,[]);
  report("OK reopen, clear, single deletion, permanent actions with no undo");
} catch(error) {
  await shot("failure");
  report("screen",await main.evaluate(()=>document.body.innerText.slice(-580)));
  throw error;
} finally {
  await main.evaluate(async ({previous,root})=>{
    if (window.testClipboard){
      const {clip,method}=window.testClipboard;
      if(method)Object.defineProperty(clip,"writeText",method);
      else delete clip.writeText;
      delete window.testClipboard;
    }
    delete window.testCopied;
    delete window.priorExports;
    const plugin=app.plugins.plugins["zj-html-studio"];
    plugin.presenter.stopProjection();
    for (const leaf of app.workspace.getLeavesOfType("html-studio-preview")) {
      if (leaf.view.file?.path?.startsWith(root+"/")) leaf.detach();
    }
    if(previous){plugin.settings={...previous,lectureNotes:plugin.settings.lectureNotes};await plugin.saveData(plugin.settings);}
  },{previous,root});
  await browser.close();
}

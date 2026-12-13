import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { injectSearchBridge, type SearchBridgeMessage } from "../../src/server/search-bridge";
import { parseDeckState } from "../../src/presentation/deck-state";

interface Harness { port: MessagePort; state: SearchBridgeMessage }
let browser: Browser;
beforeAll(async () => {
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser = await chromium.launch({ executablePath: process.env.HTML_STUDIO_CHROMIUM_PATH ?? (existsSync(chrome) ? chrome : undefined), headless: true });
});
afterAll(async () => { await browser?.close(); });

function silentTrack(): string {
  const n = 80_000;
  const audio = Buffer.alloc(44 + n, 128);
  audio.write("RIFF");
  audio.writeUInt32LE(n + 36, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8_000, 24);
  audio.writeUInt32LE(8_000, 28);
  audio.writeUInt16LE(1, 32);
  audio.writeUInt16LE(8, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(n, 40);
  return "data:audio/wav;base64," + audio.toString("base64");
}

const html = `<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}.reveal{height:100vh}</style>
<main class="reveal"><section><h1>Page one</h1><button>Reveal fragment</button><span hidden>Content</span>
<video preload="auto" src="${silentTrack()}"></video></section><section hidden><h1>Page two</h1></section></main>
<script>
const pages = [...document.querySelectorAll("section")];
let f = -1;
window.Reveal = {
 getSlides:()=>pages, getTotalSlides:()=>2, getCurrentSlide:()=>pages[0],
 getIndices:(el)=>({h:el?pages.indexOf(el):0,v:0,...(el?{}:{f})}),
 slide:(h,v,fragment)=>{ f=fragment;document.querySelector("span").hidden=f<0; }
};
document.querySelector("button").onclick=()=>Reveal.slide(0,0,0);
</script>`;

describe("independent slide interaction", () => {
  it("observes Reveal fragments, seeks and pauses a muted video in an independent page", async () => {
    const page = await browser.newPage();
    try {
      await page.route("http://projection.test/**", route => route.fulfill({
        contentType: "text/html", body: injectSearchBridge(html, "nonce", "channel", true)
      }));
      await page.setContent(`<script>addEventListener('message',e=>{
        if(e.data?.type!=='html-studio-search-ready')return;
        window.port=e.ports[0];port.onmessage=e=>{if(e.data.type==='html-studio-page-state')window.state=e.data;};port.start();
      })</script><iframe style="width:800px;height:600px" src="http://projection.test/lesson"></iframe>`);
      const frame = page.frameLocator("iframe"), video = frame.locator("video");
      await page.waitForFunction(() => (window as unknown as Harness).state?.deck?.fragment === -1);
      await frame.locator("button").click();
      await video.evaluate((element: HTMLVideoElement) => {element.currentTime = 2;});
      await page.waitForFunction(() => {
        const deck = (window as unknown as Harness).state.deck;
        return deck?.fragment === 0 && deck.videos?.[0]?.time === 2;
      });
      const observed = parseDeckState(await page.evaluate(() => (window as unknown as Harness).state.deck));
      expect(observed?.videos).toEqual([{playing: false, rate: 1, time: 2}]);
      await page.evaluate(() => (window as unknown as Harness).port.postMessage({
        channel: "channel", type: "html-studio-audience-detail", page: 1,
        fragment: -1, videos: [{playing: true, time: 3, rate: 1.25}]
      }));
      await frame.locator("span").waitFor({state: "hidden"});
      await page.waitForFunction(() => (window as unknown as Harness).state.deck?.videos?.[0]?.playing);
      expect(await video.evaluate((element: HTMLVideoElement) => element.muted && element.playbackRate === 1.25 && element.currentTime >= 3)).toBe(true);
      await page.evaluate(() => (window as unknown as Harness).port.postMessage({
        channel: "channel", type: "html-studio-audience-detail", page: 1, held: true
      }));
      await page.waitForFunction(() => !(window as unknown as Harness).state.deck?.videos?.[0]?.playing);
      expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
      await page.evaluate(() => (window as unknown as Harness).port.postMessage({
        channel: "channel", type: "html-studio-audience-detail", page: 2,
        fragment: 0, videos: [{playing: true, time: 0, rate: 1}]
      }));
      await page.waitForTimeout(120);
      expect(await frame.locator("span").isVisible()).toBe(false);
      expect(await video.evaluate((element: HTMLVideoElement) => element.paused && element.currentTime >= 3)).toBe(true);
    } finally { await page.close(); }
  }, 20_000);
});

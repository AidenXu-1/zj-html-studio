import { describe, expect, it, vi } from "vitest";
import { hasDeclarativeClosedShadowRoot } from "../src/server/shadow-root-scan";

describe("byte-based shadow preflight",()=>{
  it("skips media without decoding large strings, retaining a shadow root after it",()=>{
    const source=Buffer.from('<img src="data:image/png;base64,'+'A'.repeat(3*1024*1024)+'"><template shadowrootmode="cl&#111;sed"></template>');
    const native=source.toString.bind(source);
    const decode=vi.spyOn(source,'toString').mockImplementation((encoding,start=0,end=source.length)=>{
      expect(end-start).toBeLessThanOrEqual(64*1024+13);
      return native(encoding,start,end);
    });
    expect(hasDeclarativeClosedShadowRoot(source)).toBe(true);
    decode.mockRestore();
  });
  it("distinguishes comments, scripts, quoted attributes and inert templates from active roots",()=>{
    for(const text of [
      '<!-- shadowrootmode -->'+' '.repeat(1024*1024),
      '<script>"<template shadowrootmode=closed>"</script>',
      '<img title="<template shadowrootmode=closed>">',
      '<template><template shadowrootmode=closed></template></template>',
      '<plaintext><template shadowrootmode=closed>',
      '<!-- <template shadowrootmode=closed> --!>'
    ]) expect(hasDeclarativeClosedShadowRoot(Buffer.from(text))).toBe(false);
    expect(hasDeclarativeClosedShadowRoot(Buffer.from('<template shadowrootmode=open><template ShAdOwRoOtMoDe=closed></template></template>'))).toBe(true);
  });
  it("does not treat quotes inside unquoted attributes as delimiters",()=>{
    expect(hasDeclarativeClosedShadowRoot(Buffer.from(`<img alt=can't><template shadowrootmode=closed></template><p title="after">`))).toBe(true);
  });
  it("uses the first shadow-mode attribute like the HTML parser",()=>{
    expect(hasDeclarativeClosedShadowRoot(Buffer.from('<template shadowrootmode=closed shadowrootmode=open></template>'))).toBe(true);
    expect(hasDeclarativeClosedShadowRoot(Buffer.from('<template shadowrootmode=open shadowrootmode=closed></template>'))).toBe(false);
  });
  it("keeps lexical state across scan boundaries",()=>{
    for(const padding of [65500,65530,65535,65536,65540]) {
      const source=Buffer.from('<script>'+' '.repeat(padding)+'</sCrIpT><template shadowrootmode="closed"></template>');
      expect(hasDeclarativeClosedShadowRoot(source)).toBe(true);
    }
  });
});

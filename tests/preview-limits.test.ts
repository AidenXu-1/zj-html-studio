import { describe, expect, it } from "vitest";
import { htmlLoadTimeoutMs, MAX_HTML_LOAD_TIMEOUT_MS, MAX_HTML_PREVIEW_BYTES } from "../src/server/preview-limits";
describe("large HTML loading budget",()=>{
  it("allows 1 GiB with a finite longer loading window",()=>{
    expect(MAX_HTML_PREVIEW_BYTES).toBe(1024**3);
    expect(htmlLoadTimeoutMs(64*1024**2)).toBe(15_000);
    expect(htmlLoadTimeoutMs(MAX_HTML_PREVIEW_BYTES)).toBeGreaterThan(120_000);
    for(const size of [Number.NaN,Infinity,-1,Number.MAX_SAFE_INTEGER])
      expect(htmlLoadTimeoutMs(size)).toBeLessThanOrEqual(MAX_HTML_LOAD_TIMEOUT_MS);
  });
});

import assert from "node:assert/strict";

// In Electron, CDP can return unscaled child-frame coordinates. Use the
// rendered frame bounds and verify the actual pointer reached the target.
export async function clickInPreview(page, frame, target) {
  await target.waitFor({ state: "visible" });
  // Moving a tab to a popout animates the new panel's grid.
  await frame.evaluate(async el => {
    let previous = "", stable = 0;
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const rect = el.getBoundingClientRect();
      const size = [rect.x, rect.y, rect.width, rect.height].join();
      stable = size === previous ? stable + 1 : 0;
      if (stable >= 5) return;
      previous = size;
    }
    throw Error("Preview never settled");
  });
  const [x, y] = await target.evaluate(el => {
    const rect = el.getBoundingClientRect();
    el.addEventListener("pointerdown", () => { window.__previewPointerTarget = el; }, { once: true });
    window.__previewPointerTarget = null;
    return [(rect.x + rect.width / 2) / innerWidth, (rect.y + rect.height / 2) / innerHeight];
  });
  const box = await frame.boundingBox();
  assert(box && x >= 0 && x <= 1 && y >= 0 && y <= 1);
  await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
  assert(await target.evaluate(el => window.__previewPointerTarget === el), "Pointer missed the rendered target");
}

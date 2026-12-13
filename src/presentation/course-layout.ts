export const STACK_WIDTH = 740;

function limit(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(value, max)));
}

/** Keep the surface usable at small leaf sizes, independent of the window width. */
export function courseLayout(width: number, height: number, dock: number | null, rail: number | null, open: boolean) {
  const stacked = width <= STACK_WIDTH;
  const minRail = 288;
  const maxRail = Math.max(minRail, Math.min(width * 0.47, width - 450));
  const railWidth = limit(rail ?? Math.min(456, width * 0.264), minRail, maxRail);
  const minDock = height < 570 ? 126 : 158;
  const maxDock = Math.max(minDock, Math.min(540, height * 0.49, height - 236));
  const preferred = limit(height * 0.239, minDock, 280);
  const feedback = stacked ? preferred : limit(dock ?? preferred, minDock, maxDock);
  const bottom = stacked && open ? limit(height * .36, Math.min(170, height * .32), 420) : 0;
  return { stacked, minRail, maxRail: Math.round(maxRail), railWidth, minDock, maxDock: Math.round(maxDock), feedback, bottom };
}

export function elapsedLabel(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const two = (n: number): string => String(n).padStart(2, "0");
  return (seconds >= 3600 ? two(Math.floor(seconds / 3600)) + ":" : "") + two(Math.floor(seconds / 60) % 60) + ":" + two(seconds % 60);
}

// One file budget for the preview and its page/search bridge. Search work has
// separate text, node and time budgets; embedded media is not searchable text.
export const MAX_HTML_PREVIEW_BYTES = 1024 * 1024 * 1024;
export const MAX_HTML_LOAD_TIMEOUT_MS = 180_000;

/** Small documents retain prompt failures; media-heavy files get a bounded
 * loading budget, shared by verification, refresh and independent projection.
 */
export function htmlLoadTimeoutMs(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes < 0) return MAX_HTML_LOAD_TIMEOUT_MS;
  const extraMiB = Math.max(0, Math.ceil(bytes / (1024 * 1024)) - 64);
  return Math.min(MAX_HTML_LOAD_TIMEOUT_MS, 15_000 + extraMiB * 150);
}

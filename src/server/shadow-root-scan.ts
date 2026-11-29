import { scanHtmlDocument } from "../scope/bounded-html-parser";

const CHUNK = 64 * 1024;
const MAX_TAG_BYTES = 16 * 1024;
const MAX_STRUCTURE_BYTES = 5 * 1024 * 1024;
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "iframe", "noembed", "noframes", "noscript", "xmp"]);

/** Never decode the whole HTML: a media-heavy document may exceed V8's string limit.
 * Keep only template tags for the existing entity/inert-template parser. Oversized
 * or pathological structure conservatively disables native synchronous find.
 */
export function hasDeclarativeClosedShadowRoot(source: Buffer): boolean {
  let candidate = false;
  for (let start = 0; start < source.length; start += CHUNK) {
    if (/shadowrootmode/i.test(source.toString("latin1", start, Math.min(source.length, start + CHUNK + 13)))) {
      candidate = true; break;
    }
  }
  if (!candidate) return false;

  const templates: string[] = [];
  let position = 0, structureBytes = 0, tags = 0;
  let raw: string | null = null;
  while (position < source.length) {
    const start = source.indexOf(60, position); // '<'; native search skips embedded media.
    if (start < 0) break;
    if (++tags > 100_000) return true;
    position = start + 1;
    const prefix = source.toString("latin1", start, Math.min(source.length, start + 80));
    if (raw) {
      if (!new RegExp(`^</${raw}(?=[\\t\\n\\f\\r />])`, "i").test(prefix)) continue;
      raw = null;
    } else if (prefix.startsWith("<!--")) {
      if (prefix[4] === ">") { position = start + 5; continue; }
      if (prefix.slice(4,6) === "->") { position = start + 6; continue; }
      const normal = source.indexOf("-->", start + 4);
      const alternate = source.indexOf("--!>", start + 4);
      if (normal < 0 && alternate < 0) break;
      position = alternate >= 0 && (normal < 0 || alternate < normal) ? alternate + 4 : normal + 3;
      continue;
    } else if (/^<[!?]/.test(prefix)) {
      const end = source.indexOf(62, start + 2);
      if (end < 0) break;
      position = end + 1; continue;
    }
    const nameMatch = /^<(\/?)([a-z][^\t\n\f\r />]*)(?=[\t\n\f\r />])/i.exec(prefix);
    if (!nameMatch) continue;
    const closing = Boolean(nameMatch[1]), name = nameMatch[2]!.toLowerCase();
    // Quotes delimit a value only immediately after '='. A quote in an
    // unquoted value is literal, and must not hide the next real template.
    let cursor = start + nameMatch[0].length;
    let end = -1;
    for (let attributes = 0; cursor < source.length; attributes++) {
      if (attributes > 10_000) return true;
      cursor = findNext(source, /[^\t\n\f\r /]/, cursor);
      if (source[cursor] === 62) { end = cursor + 1; break; }
      const nameEnd = findNext(source, /[\t\n\f\r />=]/, cursor);
      if (nameEnd === cursor) { cursor++; continue; }
      cursor = findNext(source, /[^\t\n\f\r ]/, nameEnd);
      if (source[cursor] !== 61) continue;
      cursor = findNext(source, /[^\t\n\f\r ]/, cursor + 1);
      if (source[cursor] === 34 || source[cursor] === 39) {
        const close = source.indexOf(source[cursor]!, cursor + 1);
        if (close < 0) return true;
        cursor = close + 1;
      } else {
        cursor = findNext(source, /[\t\n\f\r >]/, cursor);
      }
    }
    if (end < 0) return true;
    position = end;
    if (name === "template") {
      const length = end - start;
      structureBytes += length;
      if (length > MAX_TAG_BYTES || structureBytes > MAX_STRUCTURE_BYTES) return true;
      templates.push(source.toString("utf8", start, end));
    }
    if (!closing) {
      if (name === "plaintext") break;
      if (RAW_TEXT.has(name)) raw = name;
    }
  }
  return scanHtmlDocument(templates.join(""), {
    maxCharacters: MAX_STRUCTURE_BYTES, maxPageScripts: 0, maxReferences: 0
  }).hasDeclarativeClosedShadowRoot;
}

function findNext(source: Buffer, pattern: RegExp, start: number): number {
  for (let position = start; position < source.length; position += CHUNK) {
    const found = pattern.exec(source.toString("latin1", position, Math.min(source.length, position + CHUNK)));
    if (found) return position + found.index;
  }
  return source.length;
}

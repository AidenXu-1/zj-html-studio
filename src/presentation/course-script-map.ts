import { createHash } from "node:crypto";

export interface ScriptMapping {
  starts: number[];
  skip: number[];
}

export interface ScriptParagraph {
  offset: number;
  text: string;
  page: number;
}

export function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const PAGE_HEADING = /^(?:#{1,6}\s+)?(?:第\s*(\d{1,3})\s*页|P(\d{1,3}))(?=\s|$|[·：:|｜、.。-])/i;
const EMPTY_LINES = /^(?:[ \t]*(?:\r\n|\n|\r))+/;
const TRAILING = /(?:(?:\r\n|\n|\r)[ \t]*)+$/;
const LF = /\r\n?|\n/g;
const BAD_SCRIPT = "请选择有效的 UTF-8 讲稿。";

/** Boundaries use offsets in the original string, not offsets after normalising CRLF.
 * Metadata never enters the editor. Fenced examples form a single paragraph. */
export function paragraphs(raw: string, titles: readonly string[]): ScriptParagraph[] {
  if (raw.includes("\0")) throw new Error(BAD_SCRIPT);
  const bom = raw.startsWith("\uFEFF") ? 1 : 0;
  const names = new Map<string, number>();
  titles.forEach((title, i) => {
    const key = title.trim();
    if (key) names.set(key, names.has(key) ? 0 : i + 1);
  });
  const rows: ScriptParagraph[] = [];
  let fenced = "";
  let frontmatter = false;
  let offset = bom;
  const lines = raw.slice(bom).split(/(\r\n|\r|\n)/, 4000);
  if (lines.length > 3_999) throw new Error("讲稿超过 2,000 行，请先按章节拆分。");
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i]!;
    const text = line.trim();
    const start = offset;
    offset += line.length + (lines[i + 1]?.length ?? 0);
    if (i === 0 && text === "---") { frontmatter = true; continue; }
    if (frontmatter) {
      if (text === "---" || text === "...") frontmatter = false;
      continue;
    }
    if (!text) continue;
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fenced) {
      if (marker?.startsWith(fenced) && marker === text) fenced = "";
      continue;
    }
    if (marker) fenced = marker;
    const match = PAGE_HEADING.exec(text);
    const page = match ? Number(match[1] ?? match[2]) : names.get(text.replace(/^#{1,6}\s+/, "")) ?? 0;
    rows.push({ offset: start, text, page });
  }
  if (!rows.length) throw new Error("讲稿里没有可以配页的正文，请先补充内容。");
  return rows;
}

export function suggestScriptMapping(rows: ScriptParagraph[], count: number): ScriptMapping {
  const anchors: { page: number; row: number }[] = [];
  rows.forEach(({ page }, row) => {
    if (page > (anchors.at(-1)?.page ?? 0) && page <= count) anchors.push({ page, row });
  });
  if (anchors[0]?.page !== 1) anchors.unshift({ page: 1, row: 0 });
  anchors.push({ page: count + 1, row: rows.length });
  const starts: number[] = [];
  for (let i = 1; i < anchors.length; i++) {
    const left = anchors[i - 1]!, right = anchors[i]!;
    // A lone, empty heading must not be separated from its first paragraph.
    const numbered = PAGE_HEADING.test(rows[left.row]!.text) || rows[left.row]!.text.startsWith("#");
    for (let page = left.page; page < right.page; page++) {
      let row = left.row + Math.floor((page - left.page) * (right.row - left.row) / (right.page - left.page));
      if (numbered && row === left.row + 1) row = left.row;
      starts.push(rows[row]!.offset);
    }
  }
  return { starts, skip: [] };
}

export function validMapping(mapping: ScriptMapping, raw: string, count: number): boolean {
  const first = raw.startsWith("\uFEFF") ? 1 : 0;
  return Array.isArray(mapping?.starts) && mapping.starts.length === count
    && mapping.starts.every((offset, i, offsets) => Number.isInteger(offset)
      && offset >= (offsets[i - 1] ?? first) && offset <= raw.length
      && (offset === first || /[\r\n]/.test(raw[offset - 1]!)))
    && Array.isArray(mapping.skip) && mapping.skip.every(page => Number.isInteger(page) && page >= 1 && page <= count);
}

export function remap(mapping: ScriptMapping, page: number, start: number, skip = false): ScriptMapping {
  const starts = mapping.starts.slice();
  if (starts[page - 1] === undefined || start < (starts[page - 2] ?? 0)) throw new Error("请按讲稿顺序选择段落。");
  starts[page - 1] = start;
  for (let index = page; index < starts.length && starts[index]! < start; index++) starts[index] = start;
  const silent = mapping.skip.filter(n => n !== page);
  if (skip) silent.push(page);
  return { starts, skip: silent };
}

export function affectedPages(before: ScriptMapping, after: ScriptMapping, page: number): number[] {
  const end = (starts: number[], at: number): number | undefined => starts.find(offset => offset > starts[at]!);
  return before.starts.flatMap((value, i) => page !== i + 1 && (
    value !== after.starts[i] || end(before.starts, i) !== end(after.starts, i)
  ) ? [i + 1] : []);
}

interface Region { from: number; to: number; prefix: string }

/** Keep a fixed editable range while typing. A newly typed heading or newline must
 * not implicitly reassign a page. Equal starts intentionally share a single range. */
export class ScriptDocument {
  private readonly regions = new Map<number, Region>();
  private readonly eol: string;

  constructor(public raw: string, public mapping: ScriptMapping) {
    this.eol = raw.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    if (!validMapping(mapping, raw, mapping.starts.length)) throw new Error("原稿配页记录无效，请重新关联。");
    const unique = Array.from(new Set(mapping.starts));
    unique.forEach((start, i) => {
      const limit = unique[i + 1] ?? raw.length;
      const block = raw.slice(start, limit);
      const line = block.split(/\r\n|\r|\n/, 1)[0]!;
      const headed = PAGE_HEADING.test(line.trim()) || /^ {0,3}#{1,6}\s+/.test(line);
      // Plain text often places the whole script after "第 2 页：" on one
      // line. Keep that label outside the editable range without hiding the speech.
      const inline = !line.trimStart().startsWith("#") && headed
        ? /^(?:[ \t]*)(?:第[ \t]*\d{1,3}[ \t]*页|P\d{1,3})[ \t]*[：:|｜·][ \t]*(?=\S)/i.exec(line)?.[0] : undefined;
      const headingEnd = inline?.length ?? (headed ? line.length : 0);
      const leading = block.slice(headingEnd).match(EMPTY_LINES)?.[0] ?? "";
      const trailing = block.match(TRAILING)?.[0] ?? "";
      const from = start + headingEnd + leading.length;
      this.regions.set(start, { from, to: Math.max(from, limit - trailing.length), prefix: headed && !inline && !leading ? this.eol : "" });
    });
  }

  text(page: number): string {
    const range = this.regions.get(this.mapping.starts[page - 1]!);
    if (!range || this.mapping.skip.includes(page)) return "";
    return this.raw.slice(range.from, range.to).replace(LF, "\n");
  }

  change(page: number, value: string): void {
    const start = this.mapping.starts[page - 1]!;
    const range = this.regions.get(start);
    if (!range || this.mapping.skip.includes(page)) return;
    const { from, to, prefix } = range;
    const local = this.raw.slice(from, to);
    const breaks = local.match(LF) ?? [];
    let line = 0;
    const replaced = prefix + value.replace(LF, () => breaks[line++] ?? this.eol);
    // An empty heading or entirely blank section can abut the next start.
    const adjacent = to === this.mapping.starts.find(n => n > start);
    const inserted = replaced + (adjacent ? this.eol : "");
    this.raw = this.raw.slice(0, from) + inserted + this.raw.slice(to);
    range.from += prefix.length;
    range.prefix = "";
    range.to = from + replaced.length;
    const delta = inserted.length - (to - from);
    if (!delta) return;
    const entries = Array.from(this.regions);
    this.regions.clear();
    for (const [position, part] of entries) {
      if (position <= start) this.regions.set(position, part);
      else this.regions.set(position + delta, { ...part, from: part.from + delta, to: part.to + delta });
    }
    this.mapping = { starts: this.mapping.starts.map(n => n > start ? n + delta : n), skip: this.mapping.skip };
  }
}

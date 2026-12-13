import { Notice, TFolder, type TFile } from "obsidian";
import type HtmlStudioPlugin from "../main";

// Keep teacher-only exports out of the folder packaged for students.
export async function exportCourseMarkdown(plugin: HtmlStudioPlugin, file: TFile, title: string, markdown: string): Promise<void> {
  const vault = plugin.app.vault;
  const folder = "讲义库";
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  const day = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("-");
  const base = Array.from(file.basename.replace(/[\\/:*?"<>|]/g, "_")).slice(0, 54).join("");
  const stem = folder + "/" + base + " · " + title.replace(/[\\/:*?"<>|]/g, "_") + " " + day + " " + time;
  try {
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
    if (!(vault.getAbstractFileByPath(folder) instanceof TFolder)) {
      new Notice("讲义库被同名文件占用。请先重命名该文件，再导出。");
      return;
    }
    let path = stem + ".md", index = 1;
    while (vault.getAbstractFileByPath(path)) path = stem + " (" + (++index) + ").md";
    await vault.create(path, markdown);
    new Notice("已保存到 " + path);
  } catch (error) {
    console.error("[ZJ HTML Studio] Markdown export failed", error);
    new Notice("无法导出，请检查讲义库的写入权限后重试。原内容已保留。");
  }
}

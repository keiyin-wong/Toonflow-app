import { copyFile, constants, lstat, mkdir, readdir, stat } from "@toonflow/file";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { downloadPublicFile } from "@/utils/workspace/download";
import { isWithin, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";

// 剪辑素材的导入与列表，在服务端执行：本机文件 / 文件夹 / 网址复制到工作区 assets/videoEditor/imports，剪辑面板从这里使用。

const kinds = {
  video: ["mp4", "webm", "mov", "m4v", "ogv", "mkv"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"],
  audio: ["mp3", "wav", "ogg", "oga", "opus", "m4a", "flac", "aac"],
} as const;
export type MediaKind = keyof typeof kinds;
export const importFolder = "assets/videoEditor/imports";
const skipped = new Set(["node_modules", ".git", ".toonflowVideo", ".agent"]);
const maxDownload = 500 * 1024 * 1024;
const maxFiles = 500;

export function kindOf(name: string): MediaKind | null {
  const extension = extname(name).slice(1).toLowerCase();
  for (const [kind, list] of Object.entries(kinds)) if ((list as readonly string[]).includes(extension)) return kind as MediaKind;
  return null;
}

const slash = (path: string) => path.split("\\").join("/");

/** 不覆盖已有文件：重名时追加序号。 */
async function freeName(folder: string, name: string) {
  const extension = extname(name);
  const stem = basename(name, extension).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "media";
  for (let index = 0; index < 1000; index++) {
    const path = join(folder, `${index ? `${stem} (${index})` : stem}${extension}`);
    if (!(await lstat(path).catch(() => null))) return path;
  }
  throw new Error("同名文件过多");
}

/** 文件夹里的媒体文件（递归，最多 500 个）。 */
async function mediaIn(folder: string, found: string[] = []) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (found.length >= maxFiles) break;
    const path = join(folder, entry.name);
    if (entry.isDirectory() && !skipped.has(entry.name) && !entry.name.startsWith(".")) await mediaIn(path, found);
    else if (entry.isFile() && kindOf(entry.name)) found.push(path);
  }
  return found;
}

/**
 * 导入素材：本机绝对路径（文件或文件夹）、工作区内路径（原样使用，不复制）或 http(s) 网址。
 * 返回每个来源得到的工作区相对路径。
 */
export async function importMedia(cwd: string, sources: string[], signal: AbortSignal) {
  const root = resolve(cwd);
  const folder = join(root, importFolder);
  await mkdir(folder, { recursive: true });
  const results: { source: string; paths: string[]; error?: string }[] = [];
  for (const source of sources) {
    signal.throwIfAborted();
    try {
      if (/^https?:\/\//i.test(source)) {
        const url = new URL(source);
        let name = decodeURIComponent(basename(url.pathname)) || "download";
        const bytes = await downloadPublicFile(source, { signal, maxBytes: maxDownload, label: "素材" });
        if (!kindOf(name)) name = `${name}.${sniff(bytes) ?? "mp4"}`;
        const target = await freeName(folder, name);
        await writeWorkspaceFile(target, bytes, true);
        results.push({ source, paths: [slash(relative(root, target))] });
        continue;
      }
      const absolute = isAbsolute(source) ? resolve(source) : (await resolveWorkspacePath(root, source)).path;
      const info = await stat(absolute);
      const files = info.isDirectory() ? await mediaIn(absolute) : [absolute];
      if (!files.length) throw new Error("没有视频、图片或音频文件");
      const paths: string[] = [];
      for (const file of files) {
        signal.throwIfAborted();
        if (!kindOf(file)) throw new Error(`${basename(file)} 不是视频、图片或音频`);
        if (isWithin(root, file)) {
          paths.push(slash(relative(root, file)));
          continue;
        }
        const target = await freeName(folder, basename(file));
        await copyFile(file, target, constants.COPYFILE_EXCL);
        paths.push(slash(relative(root, target)));
      }
      results.push({ source, paths });
    } catch (error) {
      if (signal.aborted) throw error;
      results.push({ source, paths: [], error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { folder: importFolder, results, paths: results.flatMap(item => item.paths) };
}

/** 按文件头判断下载内容的类型（网址没有扩展名时）。 */
function sniff(bytes: Buffer): string | null {
  const head = bytes.subarray(0, 12);
  if (head.subarray(4, 8).toString("latin1") === "ftyp") return head.subarray(8, 12).toString("latin1").startsWith("M4A") ? "m4a" : "mp4";
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "webm";
  if (head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG") return "png";
  if (head[0] === 0xff && head[1] === 0xd8) return "jpg";
  if (head.subarray(0, 4).toString("latin1") === "RIFF") return head.subarray(8, 12).toString("latin1") === "WEBP" ? "webp" : "wav";
  if (head.subarray(0, 3).toString("latin1") === "ID3" || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0)) return "mp3";
  if (head.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
  return null;
}

/** 工作区里的媒体文件（不含剪辑缓存），按修改时间新到旧。 */
export async function listMedia(cwd: string, options: { kind?: MediaKind; query?: string; folder?: string; limit?: number }) {
  const root = resolve(cwd);
  const base = options.folder ? (await resolveWorkspacePath(root, options.folder)).path : root;
  const files = await mediaIn(base);
  const query = options.query?.toLowerCase();
  const items = await Promise.all(files.filter(file => (!options.kind || kindOf(file) === options.kind) && (!query || slash(relative(root, file)).toLowerCase().includes(query)))
    .map(async file => {
      const info = await stat(file);
      return { path: slash(relative(root, file)), kind: kindOf(file)!, size: info.size, modified: info.mtimeMs };
    }));
  items.sort((a, b) => b.modified - a.modified);
  const limit = options.limit ?? 200;
  return { total: items.length, items: items.slice(0, limit).map(item => ({ ...item, modified: new Date(item.modified).toISOString() })), ...(items.length > limit && { truncated: true }) };
}

/** 工作区 exports/ 里的导出结果（文件与剪映草稿文件夹），最新在前。 */
export async function listExports(cwd: string, limit: number) {
  const folder = join(resolve(cwd), "exports");
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const items = await Promise.all(entries.filter(entry => entry.isFile() || entry.isDirectory()).map(async entry => {
    const info = await stat(join(folder, entry.name));
    return { path: `exports/${entry.name}`, type: entry.isDirectory() ? "folder" : extname(entry.name).slice(1).toLowerCase(), size: entry.isFile() ? info.size : undefined, modified: info.mtimeMs };
  }));
  items.sort((a, b) => b.modified - a.modified);
  return { total: items.length, items: items.slice(0, limit).map(item => ({ ...item, modified: new Date(item.modified).toISOString() })) };
}

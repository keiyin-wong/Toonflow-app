// 共享项目服务端回收站、全项目引用扫描（含文本与 .blend 外部链接）、防时钟跳变的 14 天清理、崩溃恢复与审计日志。见 docs/sharedProjects.md。
import { randomUUID } from "node:crypto";
import { dirname, posix, resolve, sep } from "node:path";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { mkdir, readFile, rename, rm, stat } from "@toonflow/file";

export type Entries = Record<string, string>;
export type FileInfo = { size: number; hash: string; version: number; updatedAt: number };

export type TrashEntry = {
  path: string;
  trashId: string;
  size: number;
  hash: string;
  version: number;
  updatedAt: number;
  trashedAt: number;
  elapsedMs: number;
  lastTickAt: number;
  actionId: string;
  reason: string;
  actor?: string;
};

export type TombstoneEntry = {
  hash: string;
  hashes?: string[];
  deletedAt: number;
  actionId: string;
};

export type TrashLogEntry = {
  at: number;
  event: "trashed" | "restored" | "purged" | "blocked" | "repaired";
  path?: string;
  actionId?: string;
  reason: string;
  actor?: string;
  detail?: string;
};

export type PendingMove =
  | { kind: "trash"; path: string; trashId: string; entry: TrashEntry }
  | { kind: "restore"; path: string; trashId: string; entry: TrashEntry; nextInfo: FileInfo; reason: string; actor?: string };

export type TrashProject = {
  id: string;
  docs: Record<string, Entries>;
  files: Record<string, FileInfo>;
  /** 按 trashId 索引，支持同一路径多个历史版本各自保留满 14 天。 */
  trash: Record<string, TrashEntry>;
  tombstones: Record<string, TombstoneEntry>;
  trashLog: TrashLogEntry[];
  pendingMoves?: PendingMove[];
};

export type ShareClock = {
  now(): number;
  monotonic(): number;
};

export const trashRetentionMs = 14 * 24 * 60 * 60 * 1000;
const maxTrashLogEntries = 500;
const maxTombstoneEntries = 5000;
const maxTombstoneHashesPerPath = 20;
const maxTextScanBytes = 2 * 1024 * 1024;
const maxBlendScanBytes = 256 * 1024 * 1024;
const maxBlendUncompressedBytes = 512 * 1024 * 1024;
const maxJsonDepth = 128;
/** 进程运行中若墙钟与单调时钟偏差超过 5 分钟，视为发生时钟跳变，按单调时钟增量计。 */
const clockDriftToleranceMs = 5 * 60 * 1000;
/** 跨重启离线推进上限：超过 365 天视为异常系统跳表，不推进过期计时。 */
const maxOfflineAdvanceMs = 365 * 24 * 60 * 60 * 1000;
const textDocumentExt = /\.(?:md|markdown|txt|json|yaml|yml|xml|html|htm|csv|srt|vtt|ass)$/i;
const blendLinkedExt = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|tga|exr|hdr|psd|svg|avif|heic|heif|dpx|cin|jp2|j2k|j2c|jxl|sgi|rgba?|bw|iris|dds|tx|pic|p[bgpnf]m|ico|cur|qoi|raw|dng|mp4|mov|mkv|webm|avi|m4v|mpe?g|mp2|m2v|m2?ts|ts|flv|wmv|og[vm]|3gp|mxf|vob|asf|dv|r3d|braw|mp3|wav|flac|ogg|oga|opus|aac|m4a|aiff?|wma|ac3|mka|wv|ape|caf|au|blend|abc|usd[acz]?|vdb|bphys|uni|mdd|pc2|bobj|bvel|fbx|obj|mtl|glb|gltf|ply|stl|dae|3ds|x3d|wrl|lwo|dxf|off|la[sz]|pcd|gz|osl|oso|cube|3dl|lut|ocio|spi[13]d|spimtx|clf|ctf|csp|ic[cm]|ies|ttf|otf|ttc|woff2?|pf[ba]|bdf|pcf|py|srt|vtt|ass|ssa|sub|csv)$/i;
const blendSequenceExt = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|tga|exr|hdr|psd|avif|heic|heif|dpx|cin|jp2|j2k|j2c|jxl|sgi|rgba?|bw|iris|dds|tx|pic|p[bgpnf]m|qoi|raw|dng|vdb|abc|usd[acz]?|bphys|uni|mdd|pc2|bobj|bvel|obj|ply|stl|gz)$/i;

export const systemClock: ShareClock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
};

/** 规范化相对路径；允许空格、括号、中文，过滤绝对路径、协议 URL、隐藏项与上级目录。 */
export function normalizeRelativePath(raw: string): string | null {
  let text = raw.trim();
  if (!text || text.length > 512) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(text)) return null;
  const cut = text.search(/[?#]/);
  if (cut >= 0) text = text.slice(0, cut);
  try { text = decodeURIComponent(text); } catch { /* 保留原文本继续检查 */ }
  text = text.replaceAll("\\", "/").trim();
  if (!text || text.startsWith("/") || /^[a-z]:/i.test(text)) return null;
  const parts = text.split("/").filter(part => part && part !== ".");
  if (!parts.length || parts.some(part => part === ".." || part.startsWith(".") || /[\u0000-\u001f<>:"|?*]/.test(part))) return null;
  return parts.join("/");
}

/** 去掉外层不成对的包裹括号，同时保留文件名内部成对的 (...) / [...]（如 "图 (1).png"）。 */
function trimUnbalancedWrappers(raw: string): string {
  let text = raw.trim();
  while (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === "(" && last === ")") || (first === "[" && last === "]") || (first === "<" && last === ">")) {
      text = text.slice(1, -1).trim();
      continue;
    }
    break;
  }
  while (text.endsWith(")") && countChar(text, ")") > countChar(text, "(")) text = text.slice(0, -1).trim();
  while (text.endsWith("]") && countChar(text, "]") > countChar(text, "[")) text = text.slice(0, -1).trim();
  return text;
}

function countChar(text: string, ch: string) {
  let count = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === ch) count++;
  return count;
}

/** 解析 Markdown 链接 `[alt](target)`，支持目标路径包含空格、尖括号与成对圆括号。 */
function extractMarkdownLinkTargets(text: string): string[] {
  const results: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "]" || text[i + 1] !== "(") continue;
    let cursor = i + 2;
    while (cursor < text.length && /\s/.test(text[cursor]!)) cursor++;
    if (cursor >= text.length) break;
    if (text[cursor] === "<") {
      const end = text.indexOf(">", cursor + 1);
      if (end > cursor + 1) results.push(text.slice(cursor + 1, end));
      continue;
    }
    let depth = 1;
    let end = cursor;
    while (end < text.length && depth > 0) {
      const ch = text[end]!;
      if (ch === "\r" || ch === "\n") break;
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      }
      end++;
    }
    if (depth === 0 && end > cursor) {
      let target = text.slice(cursor, end).trim();
      // 去掉 Markdown 可选标题 `path "title"` / `path 'title'`
      target = target.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "").trim();
      if (target) results.push(target);
    }
  }
  return results;
}

/** 从普通文本（Markdown、提示词、HTML、JSON 等）中提取可能指向工作区文件的相对路径。支持中文相邻、@ 引用、空格与括号。 */
export function extractPathsFromText(text: string): Set<string> {
  const found = new Set<string>();
  const add = (candidate: string) => {
    const cleaned = normalizeRelativePath(trimUnbalancedWrappers(candidate));
    if (cleaned && /\.[a-z0-9]{1,8}$/i.test(cleaned)) found.add(cleaned);
  };
  // 1. 整段字符串本身就是路径
  if (text.length < 512 && !/[\r\n]/.test(text)) add(text);
  // 2. Markdown 链接与图片（支持空格与配对括号）
  for (const target of extractMarkdownLinkTargets(text)) add(target);
  // 3. HTML src / href 属性
  for (const match of text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    if (match[1]) add(match[1]);
  }
  // 4. 正文或提示词中出现的目录路径（允许紧贴中文、@、标点，允许路径内含空格与成对括号/方括号）
  const folderPattern = /(?<![A-Za-z0-9_/-])((?:assets|media|images|videos|audio|docs|files|refs|textures|scenes|models)\/[^\r\n"'`<>，。；！？、（）【】《》“”‘’]{1,360}?\.[a-z0-9]{1,8})(?=$|[^A-Za-z0-9_/-])/gi;
  for (const match of text.matchAll(folderPattern)) {
    if (match[1]) add(match[1]);
  }
  // 5. @ 提及任意相对路径（包括不含预设目录前缀或含空格/括号/中文的路径）
  const mentionPattern = /@([^\r\n@"'`<>，。；！？、（）【】《》“”‘’]{1,360}?\.[a-z0-9]{1,8})(?=$|[^A-Za-z0-9_/-])/gi;
  for (const match of text.matchAll(mentionPattern)) {
    if (match[1]) add(match[1]);
  }
  return found;
}

/** 从任意 JSON 值使用显式栈遍历收集相对路径与文本；支持超过 12 层的深层嵌套，超过安全上限时显式报告而非静默丢弃。 */
export function extractPathsFromValue(value: unknown, target: Set<string>, texts?: string[]): { depthExceeded: boolean } {
  let depthExceeded = false;
  const stack: { val: unknown; depth: number }[] = [{ val: value, depth: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    const item = current.val;
    if (item === null || item === undefined) continue;
    if (typeof item === "string") {
      if (texts && item) texts.push(item);
      for (const path of extractPathsFromText(item)) target.add(path);
      continue;
    }
    if (current.depth >= maxJsonDepth) {
      depthExceeded = true;
      continue;
    }
    if (Array.isArray(item)) {
      for (let i = item.length - 1; i >= 0; i--) stack.push({ val: item[i], depth: current.depth + 1 });
    } else if (typeof item === "object") {
      const values = Object.values(item);
      for (let i = values.length - 1; i >= 0; i--) stack.push({ val: values[i], depth: current.depth + 1 });
    }
  }
  return { depthExceeded };
}

const leftPathBoundaryRe = /[a-z0-9_/-]/;
const rightPathBoundaryRe = /[a-z0-9_]/;

/**
 * 边界安全子串匹配：只要候选路径真实出现在文本中，且前面不是路径字符（因此中文、@、空格、标点、引号、括号、行首都通过），
 * 后面不是字母/数字/下划线，就判定为可能被引用（宁可保留也不误删）。
 */
export function textContainsPath(haystackLower: string, candidateLower: string): boolean {
  if (!candidateLower || !haystackLower) return false;
  let from = 0;
  while (from <= haystackLower.length - candidateLower.length) {
    const idx = haystackLower.indexOf(candidateLower, from);
    if (idx < 0) return false;
    const prev = idx > 0 ? haystackLower[idx - 1]! : "";
    const next = idx + candidateLower.length < haystackLower.length ? haystackLower[idx + candidateLower.length]! : "";
    if ((!prev || !leftPathBoundaryRe.test(prev)) && (!next || !rightPathBoundaryRe.test(next))) return true;
    from = idx + 1;
  }
  return false;
}

function encodePathSegments(path: string) {
  return path.split("/").map(part => encodeURIComponent(part)).join("/").toLowerCase();
}

export type BlendReferenceResult =
  | {
    ok: true;
    relativePaths: Set<string>;
    absolutePaths: Set<string>;
    basenames: Set<string>;
    filenamePatterns: RegExp[];
    pathPatterns: RegExp[];
  }
  | { ok: false; reason: string };

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function templateToRegex(templateLower: string) {
  let out = "";
  const tokenRe = /<udim>|<uvtile>|#{2,}/gi;
  let last = 0;
  for (const match of templateLower.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    out += escapeRegExp(templateLower.slice(last, idx));
    const token = match[0]!.toLowerCase();
    if (token === "<udim>") out += "\\d{4}";
    else if (token === "<uvtile>") out += "u\\d+_v\\d+";
    else out += "\\d+";
    last = idx + token.length;
  }
  out += escapeRegExp(templateLower.slice(last));
  return new RegExp(`^${out}$`, "i");
}

function templateRegexVariants(templateLower: string): RegExp[] {
  const patterns: RegExp[] = [templateToRegex(templateLower)];
  if (!blendSequenceExt.test(templateLower)) return patterns;
  const slash = templateLower.lastIndexOf("/");
  const prefixDir = slash >= 0 ? templateLower.slice(0, slash + 1) : "";
  const base = slash >= 0 ? templateLower.slice(slash + 1) : templateLower;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return patterns;
  const stem = base.slice(0, dot);
  const ext = base.slice(dot);
  const tokenRe = /<udim>|<uvtile>|#{2,}/gi;
  const spans: { start: number; end: number }[] = [];
  for (const m of stem.matchAll(tokenRe)) {
    const start = m.index ?? 0;
    spans.push({ start, end: start + m[0]!.length });
  }
  const digitRuns = [...stem.matchAll(/\d+/g)].filter(m => {
    const start = m.index ?? 0;
    const end = start + m[0]!.length;
    return !spans.some(span => start < span.end && end > span.start);
  });
  const selected = digitRuns.length <= 16 ? digitRuns : [...digitRuns.slice(0, 8), ...digitRuns.slice(-8)];
  for (const run of selected) {
    const start = run.index ?? 0;
    const end = start + run[0]!.length;
    const mutated = `${prefixDir}${stem.slice(0, start)}##${stem.slice(end)}${ext}`;
    patterns.push(templateToRegex(mutated));
  }
  return patterns;
}

function hasBlendTemplateToken(text: string) {
  return /<udim>|<uvtile>|#{2,}/i.test(text);
}

/** 解压并提取 `.blend` 场景文件内部引用的外部文件（贴图、VSE 音视频/图片条带、<UDIM> 分块、图片序列与链接库）。支持未压缩、gzip 与 zstd。 */
export function extractBlendReferencesFromBuffer(raw: Buffer, blendRelPath: string): BlendReferenceResult {
  if (!raw.length) return { ok: false, reason: `场景文件为空，无法确认外部引用：${blendRelPath}` };
  let data: Buffer;
  try {
    if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
      data = gunzipSync(raw, { maxOutputLength: maxBlendUncompressedBytes });
    } else if (raw.length >= 4 && raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd) {
      data = zstdDecompressSync(raw, { maxOutputLength: maxBlendUncompressedBytes });
    } else {
      data = raw;
    }
  } catch {
    return { ok: false, reason: `无法解压 .blend 场景文件以扫描外部引用：${blendRelPath}` };
  }

  if (data.length < 7 || data.subarray(0, 7).toString("ascii") !== "BLENDER") {
    return { ok: false, reason: `无法识别 .blend 场景文件格式：${blendRelPath}` };
  }

  const relativePaths = new Set<string>();
  const absolutePaths = new Set<string>();
  const basenames = new Set<string>();
  const filenamePatternSources = new Set<string>();
  const pathPatternSources = new Set<string>();
  const filenamePatterns: RegExp[] = [];
  const pathPatterns: RegExp[] = [];
  const blendDir = posix.dirname(blendRelPath.replaceAll("\\", "/"));

  const addFilenamePattern = (re: RegExp) => {
    if (filenamePatternSources.has(re.source)) return;
    filenamePatternSources.add(re.source);
    filenamePatterns.push(re);
  };
  const addPathPattern = (re: RegExp) => {
    if (pathPatternSources.has(re.source)) return;
    pathPatternSources.add(re.source);
    pathPatterns.push(re);
  };

  const registerSequenceFromBasename = (baseLower: string, relDirLower?: string) => {
    if (!blendSequenceExt.test(baseLower)) return;
    const dot = baseLower.lastIndexOf(".");
    if (dot <= 0) return;
    const stem = baseLower.slice(0, dot);
    const escapedExt = escapeRegExp(baseLower.slice(dot));
    // 识别文件名中任意位置的帧号（任意位数、数字前后均可有文字，亦支持含多个数字如 v1_001_L.png -> v1_002_L.png 及 .abc/.vdb/.usd/.bphys 等缓存序列）。
    const digitRuns = [...stem.matchAll(/\d+/g)];
    if (!digitRuns.length) return;
    const selected = digitRuns.length <= 16 ? digitRuns : [...digitRuns.slice(0, 8), ...digitRuns.slice(-8)];
    for (const run of selected) {
      const start = run.index ?? 0;
      const end = start + run[0]!.length;
      const before = escapeRegExp(stem.slice(0, start));
      const after = escapeRegExp(stem.slice(end));
      addFilenamePattern(new RegExp(`^${before}\\d+${after}${escapedExt}$`, "i"));
      if (relDirLower) {
        addPathPattern(new RegExp(`^${escapeRegExp(relDirLower)}/${before}\\d+${after}${escapedExt}$`, "i"));
      }
    }
  };

  const normalizeBlendRelativePath = (raw: string): string | null => {
    const text = raw.replaceAll("\\", "/").trim();
    if (!text || text.length > 512 || text.startsWith("/") || /^[a-z]:/i.test(text)) return null;
    const parts = text.split("/").filter(part => part && part !== ".");
    if (!parts.length || parts.some(part => part === ".." || part.startsWith(".") || /[\u0000-\u001f<>:"|?*]/.test(part))) return null;
    return parts.join("/");
  };

  const recordCandidate = (rawStr: string) => {
    const trimmed = rawStr.trim();
    if (!trimmed || trimmed.length < 4 || trimmed.length > 1024) return;
    if (!blendLinkedExt.test(trimmed)) return;
    const slashNormalized = trimmed.replaceAll("\\", "/");
    const base = posix.basename(slashNormalized);
    const baseLower = base.toLowerCase();

    // 处理 <UDIM> / <UVTILE> / #### 模板路径；不提前返回，确保真实含 `##` 的文件名与路径也能按字面和序列登记
    if (hasBlendTemplateToken(slashNormalized)) {
      if (base && !base.startsWith(".") && !/[\u0000-\u001f:"|?*]/.test(base)) {
        for (const re of templateRegexVariants(baseLower)) addFilenamePattern(re);
      }
      if (slashNormalized.startsWith("//")) {
        const relPart = slashNormalized.slice(2);
        const joined = blendDir === "." ? posix.normalize(relPart) : posix.normalize(posix.join(blendDir, relPart));
        if (joined && !joined.startsWith("..") && !joined.startsWith("/")) {
          for (const re of templateRegexVariants(joined.toLowerCase())) addPathPattern(re);
        }
      } else if (!slashNormalized.startsWith("/") && !/^[a-z]:\//i.test(slashNormalized)) {
        const joined = posix.normalize(slashNormalized);
        if (joined && !joined.startsWith("..") && !joined.startsWith("/")) {
          for (const re of templateRegexVariants(joined.toLowerCase())) addPathPattern(re);
        }
      }
    }

    // 记录有效裸文件名，覆盖 Blender VSE 将目录与文件名分字段存储的情况（如 clip.mp4、strip.png、seq_0001.png、take##2_01.png）
    if (base && !base.startsWith(".") && !/[\u0000-\u001f<>:"|?*]/.test(base)) {
      basenames.add(baseLower);
      registerSequenceFromBasename(baseLower);
    }

    // 1. Blender 相对路径 `//...`（相对于当前 .blend 文件所在目录）
    if (slashNormalized.startsWith("//")) {
      const relPart = slashNormalized.slice(2);
      const joined = blendDir === "." ? posix.normalize(relPart) : posix.normalize(posix.join(blendDir, relPart));
      const clean = normalizeBlendRelativePath(joined);
      if (clean) {
        const cleanLower = clean.toLowerCase();
        relativePaths.add(cleanLower);
        const dirLower = posix.dirname(cleanLower);
        registerSequenceFromBasename(posix.basename(cleanLower), dirLower === "." ? undefined : dirLower);
      }
      return;
    }
    // 2. 绝对路径（Windows 盘符或 POSIX 根路径），用于按后缀匹配项目内文件
    if (slashNormalized.startsWith("/") || /^[a-z]:\//i.test(slashNormalized)) {
      if (!/[<>]/.test(slashNormalized)) absolutePaths.add(slashNormalized.toLowerCase());
      return;
    }
    // 3. 项目内相对路径
    const clean = normalizeBlendRelativePath(slashNormalized);
    if (clean) {
      const cleanLower = clean.toLowerCase();
      relativePaths.add(cleanLower);
      const dirLower = posix.dirname(cleanLower);
      registerSequenceFromBasename(posix.basename(cleanLower), dirLower === "." ? undefined : dirLower);
    }
  };

  // 扫描 .blend 中的零结尾 UTF-8 字符串片段，零正则回溯，支持中文、空格、括号路径。
  let start = -1;
  let hasDot = false;
  let tooLong = false;
  for (let i = 0; i <= data.length; i++) {
    const byte = i < data.length ? data[i]! : 0;
    const printable = byte >= 0x20 && byte !== 0x7f;
    if (printable) {
      if (start < 0) {
        start = i;
        hasDot = byte === 0x2e;
        tooLong = false;
      } else {
        if (byte === 0x2e) hasDot = true;
        if (i - start > 1024) tooLong = true;
      }
      continue;
    }
    if (start >= 0 && !tooLong && hasDot && i - start >= 4) {
      const segment = data.subarray(start, i).toString("utf8");
      if (!segment.includes("\uFFFD")) {
        recordCandidate(segment);
        // 若结构体前部紧邻非零字节，额外从 `//` 或盘符处切分一次兜底。
        const blendRelIdx = segment.indexOf("//");
        if (blendRelIdx > 0) recordCandidate(segment.slice(blendRelIdx));
        const driveMatch = /[a-z]:[\\/]/i.exec(segment);
        if (driveMatch && driveMatch.index > 0) recordCandidate(segment.slice(driveMatch.index));
      }
    }
    start = -1;
    hasDot = false;
    tooLong = false;
  }

  return { ok: true, relativePaths, absolutePaths, basenames, filenamePatterns, pathPatterns };
}

/** 读取并扫描磁盘上的 `.blend` 文件的外部链接。 */
export async function extractBlendReferencesFromFile(absPath: string, blendRelPath: string, knownSize?: number): Promise<BlendReferenceResult> {
  let size = knownSize;
  if (size === undefined) {
    const info = await stat(absPath).catch(() => null);
    if (!info?.isFile()) return { ok: false, reason: `无法读取 .blend 场景文件：${blendRelPath}` };
    size = info.size;
  }
  if (size > maxBlendScanBytes) {
    return { ok: false, reason: `.blend 场景文件过大无法安全扫描外部引用：${blendRelPath}` };
  }
  let raw: Buffer;
  try {
    raw = await readFile(absPath);
  } catch {
    return { ok: false, reason: `无法读取 .blend 场景文件：${blendRelPath}` };
  }
  return extractBlendReferencesFromBuffer(raw, blendRelPath);
}

export type ProjectReferenceScan =
  | { ok: true; activeNodeIds: Set<string>; referencedPaths: Set<string>; isReferenced(path: string): boolean }
  | { ok: false; reason: string };

/**
 * 扫描共享项目当前全部结构文档、文本文档与活跃 `.blend` 场景文件的资产引用。
 * 只要任一文档或活跃 `.blend` 无法解析/读取，即返回 ok: false，中止该项目的全部移入回收站与永久清理。
 */
export async function collectProjectReferences(
  project: Pick<TrashProject, "docs" | "files">,
  projectDir: string,
  extraActiveNodeIds: Iterable<string> = [],
): Promise<ProjectReferenceScan> {
  const activeNodeIds = new Set<string>();
  for (const id of extraActiveNodeIds) {
    if (typeof id === "string" && id.trim()) activeNodeIds.add(id.toLowerCase());
  }
  const referencedLower = new Set<string>();
  const blendAbsolutePaths = new Set<string>();
  const blendBasenames = new Set<string>();
  const blendFilenamePatterns: RegExp[] = [];
  const blendPathPatterns: RegExp[] = [];
  const rawPaths = new Set<string>();
  const rawTexts: string[] = [];

  for (const [docPath, entries] of Object.entries(project.docs)) {
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
      return { ok: false, reason: `文档结构异常，无法理解：${docPath}` };
    }
    let hasCanvasFlag = false;
    let hasVideoFlag = false;
    const keys = Object.keys(entries);
    if (!keys.length) return { ok: false, reason: `文档为空且缺少类型标记：${docPath}` };

    for (const [key, raw] of Object.entries(entries)) {
      if (typeof raw !== "string") return { ok: false, reason: `文档条目不是文本：${docPath} (${key})` };
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { ok: false, reason: `文档条目 JSON 损坏：${docPath} (${key})` };
      }
      if (key === "toonflowCanvas" && parsed === true) hasCanvasFlag = true;
      if (key === "toonflowVideo" && parsed === true) hasVideoFlag = true;
      if (key.startsWith("nodes/")) {
        const nodeId = key.slice("nodes/".length);
        if (nodeId) activeNodeIds.add(nodeId.toLowerCase());
        if (parsed && typeof parsed === "object" && typeof (parsed as { id?: unknown }).id === "string") {
          activeNodeIds.add((parsed as { id: string }).id.toLowerCase());
        }
      }
      const walk = extractPathsFromValue(parsed, rawPaths, rawTexts);
      if (walk.depthExceeded) return { ok: false, reason: `文档嵌套层级过深，无法安全确认全部引用：${docPath} (${key})` };
    }
    if (!hasCanvasFlag && !hasVideoFlag) {
      return { ok: false, reason: `无法识别文档类型标记：${docPath}` };
    }
  }

  for (const path of rawPaths) referencedLower.add(path.toLowerCase());

  const filesRoot = resolve(projectDir, "files");
  const normalizedTexts: string[] = rawTexts.map(text => text.replaceAll("\\", "/").toLowerCase());

  const isReferenced = (path: string) => {
    const lower = path.replaceAll("\\", "/").toLowerCase();
    if (referencedLower.has(lower)) return true;
    const parts = lower.split("/");
    // 节点专属目录 assets/<nodeId>/...（含生成历史版本 mediaHistory、预览图、.blend、content.md 等辅助文件）
    if (parts[0] === "assets" && parts.length >= 3 && activeNodeIds.has(parts[1]!)) return true;
    // .blend 内部以绝对路径引用的项目文件（按路径后缀匹配）
    const suffix = `/${lower}`;
    for (const abs of blendAbsolutePaths) {
      if (abs === lower || abs.endsWith(suffix)) return true;
    }
    // .blend 内部引用的裸文件名（VSE 音视频/图片条带）、<UDIM> 分块与图片序列
    const base = posix.basename(lower);
    if (blendBasenames.has(base)) return true;
    if (blendPathPatterns.some(re => re.test(lower))) return true;
    if (blendFilenamePatterns.some(re => re.test(base))) return true;
    // 边界安全全文兜底匹配：处理中文相邻、@、空格、括号、任意自定义目录等情况，不确定时保留
    const encoded = encodePathSegments(lower);
    for (const text of normalizedTexts) {
      if (textContainsPath(text, lower)) return true;
      if (encoded !== lower && textContainsPath(text, encoded)) return true;
    }
    return false;
  };

  const isActiveFileForScan = (path: string) => {
    const lower = path.replaceAll("\\", "/").toLowerCase();
    const parts = lower.split("/");
    if (parts[0] !== "assets") return true;
    return isReferenced(path);
  };

  // 不动点循环扫描全部活跃文本文档与 `.blend` 场景文件，直至不再发现新引用文件，彻底消除上传/遍历顺序依赖。
  const scanCandidates = Object.entries(project.files).filter(([path]) => textDocumentExt.test(path) || /\.blend$/i.test(path));
  const scanned = new Set<string>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const [path, info] of scanCandidates) {
      if (scanned.has(path)) continue;
      if (!isActiveFileForScan(path)) continue;
      scanned.add(path);
      progress = true;
      const target = resolve(filesRoot, ...path.split("/"));
      if (!target.startsWith(filesRoot + sep)) return { ok: false, reason: `文档路径非法：${path}` };

      if (/\.blend$/i.test(path)) {
        const blendRefs = await extractBlendReferencesFromFile(target, path, info.size);
        if (!blendRefs.ok) return blendRefs;
        for (const found of blendRefs.relativePaths) referencedLower.add(found);
        for (const abs of blendRefs.absolutePaths) blendAbsolutePaths.add(abs);
        for (const base of blendRefs.basenames) blendBasenames.add(base);
        blendFilenamePatterns.push(...blendRefs.filenamePatterns);
        blendPathPatterns.push(...blendRefs.pathPatterns);
      } else {
        if (info.size > maxTextScanBytes) {
          return { ok: false, reason: `文档文件过大无法安全扫描引用：${path}` };
        }
        let text: string;
        try {
          text = await readFile(target, "utf8");
        } catch {
          return { ok: false, reason: `无法读取项目文档文件：${path}` };
        }
        if (/\.json$/i.test(path) && text.trim()) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return { ok: false, reason: `JSON 文档无法解析：${path}` };
          }
          const jsonPaths = new Set<string>();
          const jsonTexts: string[] = [];
          const walk = extractPathsFromValue(parsed, jsonPaths, jsonTexts);
          if (walk.depthExceeded) return { ok: false, reason: `JSON 文档嵌套层级过深，无法安全确认全部引用：${path}` };
          for (const found of jsonPaths) referencedLower.add(found.toLowerCase());
          for (const piece of jsonTexts) normalizedTexts.push(piece.replaceAll("\\", "/").toLowerCase());
        } else {
          normalizedTexts.push(text.replaceAll("\\", "/").toLowerCase());
          for (const found of extractPathsFromText(text)) referencedLower.add(found.toLowerCase());
        }
      }
    }
  }

  return {
    ok: true,
    activeNodeIds,
    referencedPaths: referencedLower,
    isReferenced,
  };
}

/** 写入每项目受控上限的回收站日志；严禁记录任何密码或访问凭证。 */
export function appendTrashLog(project: Pick<TrashProject, "trashLog">, entry: TrashLogEntry) {
  project.trashLog.push(entry);
  if (project.trashLog.length > maxTrashLogEntries) {
    project.trashLog.splice(0, project.trashLog.length - maxTrashLogEntries);
  }
}

export function recordTombstone(project: Pick<TrashProject, "tombstones">, path: string, entry: TombstoneEntry) {
  const previous = project.tombstones[path];
  const mergedHashes: string[] = [];
  const pushHash = (hash?: string) => {
    if (!hash) return;
    const idx = mergedHashes.indexOf(hash);
    if (idx >= 0) mergedHashes.splice(idx, 1);
    mergedHashes.push(hash);
  };
  if (previous) {
    for (const h of previous.hashes ?? [previous.hash]) pushHash(h);
  }
  for (const h of entry.hashes ?? [entry.hash]) pushHash(h);
  if (mergedHashes.length > maxTombstoneHashesPerPath) {
    mergedHashes.splice(0, mergedHashes.length - maxTombstoneHashesPerPath);
  }
  project.tombstones[path] = {
    hash: entry.hash,
    hashes: mergedHashes,
    deletedAt: entry.deletedAt,
    actionId: entry.actionId,
  };
  const keys = Object.keys(project.tombstones);
  if (keys.length > maxTombstoneEntries) {
    keys.sort((a, b) => (project.tombstones[a]!.deletedAt) - (project.tombstones[b]!.deletedAt));
    for (const key of keys.slice(0, keys.length - maxTombstoneEntries)) delete project.tombstones[key];
  }
}

export function ensureTrashState<T extends Partial<TrashProject>>(project: T) {
  project.trash ??= {};
  project.tombstones ??= {};
  project.trashLog ??= [];
  // 兼容旧版以 path 为键的回收站记录，平滑迁移为以 trashId 为键。
  for (const [key, entry] of Object.entries(project.trash)) {
    if (!entry || typeof entry !== "object") { delete project.trash[key]; continue; }
    if (entry.trashId && key !== entry.trashId) {
      project.trash[entry.trashId] = entry;
      delete project.trash[key];
    }
  }
  for (const [path, entry] of Object.entries(project.tombstones)) {
    if (!entry || typeof entry !== "object") { delete project.tombstones[path]; continue; }
    if (!Array.isArray(entry.hashes) || !entry.hashes.length) {
      entry.hashes = entry.hash ? [entry.hash] : [];
    } else if (entry.hash && !entry.hashes.includes(entry.hash)) {
      entry.hashes.push(entry.hash);
    }
  }
  return project as T & Pick<TrashProject, "trash" | "tombstones" | "trashLog">;
}

/** 某路径当前留在回收站的全部版本，按移入时间降序（最新在前）。 */
export function trashEntriesForPath(project: Pick<TrashProject, "trash">, path: string): TrashEntry[] {
  return Object.values(project.trash)
    .filter(entry => entry.path === path)
    .sort((a, b) => b.trashedAt - a.trashedAt);
}

/** 某路径已知被删除过的所有版本哈希（含回收站各版本与墓碑）。 */
export function deletedHashesForPath(project: Pick<TrashProject, "trash" | "tombstones">, path: string): Set<string> {
  const hashes = new Set<string>();
  for (const entry of Object.values(project.trash)) {
    if (entry.path === path && entry.hash) hashes.add(entry.hash);
  }
  const tomb = project.tombstones[path];
  if (tomb) {
    if (tomb.hash) hashes.add(tomb.hash);
    for (const h of tomb.hashes ?? []) if (h) hashes.add(h);
  }
  return hashes;
}

/** 生成给客户端对账使用的按路径聚合回收站摘要（保留全部版本哈希供精确校验）。 */
export function summarizeTrashByPath(project: Pick<TrashProject, "trash">) {
  const summary: Record<string, { hash: string; hashes: string[]; trashedAt: number; actionId: string }> = {};
  const sorted = Object.values(project.trash).sort((a, b) => b.trashedAt - a.trashedAt);
  for (const entry of sorted) {
    const existing = summary[entry.path];
    if (!existing) {
      summary[entry.path] = {
        hash: entry.hash,
        hashes: entry.hash ? [entry.hash] : [],
        trashedAt: entry.trashedAt,
        actionId: entry.actionId,
      };
    } else if (entry.hash && !existing.hashes.includes(entry.hash)) {
      existing.hashes.push(entry.hash);
    }
  }
  return summary;
}

function addPendingMove(project: TrashProject, move: PendingMove) {
  project.pendingMoves ??= [];
  project.pendingMoves.push(move);
}

function removePendingMove(project: TrashProject, kind: PendingMove["kind"], trashId: string) {
  if (!project.pendingMoves?.length) return;
  project.pendingMoves = project.pendingMoves.filter(item => !(item.kind === kind && item.trashId === trashId));
  if (!project.pendingMoves.length) delete project.pendingMoves;
}

async function fileExists(path: string) {
  const info = await stat(path).catch(() => null);
  return Boolean(info?.isFile());
}

/**
 * 启动时修复上次崩溃前未完成的文件移动（Write-Ahead Intent）：
 * - kind === "trash"：若物理文件已移到 trash/<trashId> 且原路径已无文件，则前滚写入 trash 并清理 files；若原文件还在则回滚意图。
 * - kind === "restore"：若已移回 files/<path>，前滚写入 files 并清除该 trash 条目；若仍在 trash/<trashId>，继续完成恢复移动。
 */
export async function repairPendingMoves(project: TrashProject, projectDir: string, clock: ShareClock = systemClock) {
  ensureTrashState(project);
  const pending = project.pendingMoves;
  if (!pending?.length) return { repaired: false, count: 0 };

  const filesRoot = resolve(projectDir, "files");
  const trashRoot = resolve(projectDir, "trash");
  const now = clock.now();
  let count = 0;

  for (const move of [...pending]) {
    const activeTarget = resolve(filesRoot, ...move.path.split("/"));
    const trashTarget = resolve(trashRoot, move.trashId);
    if (!activeTarget.startsWith(filesRoot + sep) || !trashTarget.startsWith(trashRoot + sep)) {
      removePendingMove(project, move.kind, move.trashId);
      count++;
      continue;
    }
    const activeExists = await fileExists(activeTarget);
    const trashExists = await fileExists(trashTarget);

    if (move.kind === "trash") {
      if (trashExists && !activeExists) {
        // 崩溃发生在 rename 之后、project.json 最终保存之前：前滚补全回收站记录。
        if (project.files[move.path]?.hash === move.entry.hash) delete project.files[move.path];
        project.trash[move.trashId] = move.entry;
        recordTombstone(project, move.path, { hash: move.entry.hash, deletedAt: move.entry.trashedAt, actionId: move.entry.actionId });
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "recoverTrashMove" });
      } else if (trashExists && activeExists) {
        // 两侧都存在：保留活跃文件不丢数据，把回收站物理文件也记入回收站以防孤立。
        project.trash[move.trashId] = move.entry;
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "recoverTrashBothExist" });
      } else if (!trashExists && !activeExists) {
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "recoverTrashMissing" });
      }
      // activeExists && !trashExists：崩溃发生在 rename 之前，直接撤销意图即可，files[path] 完好无损。
      removePendingMove(project, move.kind, move.trashId);
      count++;
    } else if (move.kind === "restore") {
      if (activeExists && !trashExists) {
        project.files[move.path] = move.nextInfo;
        delete project.trash[move.trashId];
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "recoverRestoreMove", actor: move.actor });
      } else if (trashExists && !activeExists) {
        await mkdir(dirname(activeTarget), { recursive: true });
        await rename(trashTarget, activeTarget);
        project.files[move.path] = move.nextInfo;
        delete project.trash[move.trashId];
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "completeRestoreMove", actor: move.actor });
      } else if (activeExists && trashExists) {
        // 活跃文件已在位，保留 trash 条目不动避免丢任何副本，仅清掉未完成标记。
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "recoverRestoreBothExist" });
      } else {
        delete project.trash[move.trashId];
        appendTrashLog(project, { at: now, event: "repaired", path: move.path, actionId: move.entry.actionId, reason: "recoverRestoreMissing" });
      }
      removePendingMove(project, move.kind, move.trashId);
      count++;
    }
  }

  return { repaired: count > 0, count };
}

/**
 * 根据文件路径从 files/ 移入 trash/<trashId>，返回成功移入与保留列表。
 * 遵循 Write-Ahead Intent：先记录移动意图并持久化，再物理 rename，最后持久化完成态。
 * 缺失源文件绝不覆盖或破坏任何已有回收站条目；同路径历史回收站版本全部独立保留满 14 天。
 */
export async function moveUnusedFilesToTrash(
  project: TrashProject,
  projectDir: string,
  candidates: {
    paths: string[];
    prefixes?: string[];
    reason: string;
    actionId?: string;
    actor?: string;
    extraActiveNodeIds?: Iterable<string>;
    persist?: () => Promise<void>;
  },
  clock: ShareClock = systemClock,
) {
  ensureTrashState(project);
  const now = clock.now();
  const actionId = candidates.actionId?.trim() || randomUUID();
  const targetSet = new Set<string>();
  for (const path of candidates.paths) if (project.files[path]) targetSet.add(path);
  for (const prefix of candidates.prefixes ?? []) {
    const clean = prefix.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    if (!clean) continue;
    for (const path of Object.keys(project.files)) {
      const lower = path.toLowerCase();
      if (lower === clean || lower.startsWith(`${clean}/`)) targetSet.add(path);
    }
  }
  const allTargets = [...targetSet];
  if (!allTargets.length) return { actionId, trashed: [] as string[], kept: [] as string[], blocked: undefined as string | undefined };

  const scan = await collectProjectReferences(project, projectDir, candidates.extraActiveNodeIds);
  if (!scan.ok) {
    appendTrashLog(project, { at: now, event: "blocked", actionId, reason: candidates.reason, actor: candidates.actor, detail: scan.reason });
    await candidates.persist?.();
    return { actionId, trashed: [] as string[], kept: allTargets, blocked: scan.reason };
  }

  const kept: string[] = [];
  const filesRoot = resolve(projectDir, "files");
  const trashRoot = resolve(projectDir, "trash");
  const planned: { path: string; source: string; destination: string; entry: TrashEntry }[] = [];

  for (const path of allTargets) {
    const info = project.files[path];
    if (!info) continue;
    if (scan.isReferenced(path)) {
      kept.push(path);
      continue;
    }
    const source = resolve(filesRoot, ...path.split("/"));
    if (!source.startsWith(filesRoot + sep)) { kept.push(path); continue; }
    // 源文件缺失时绝不写入空壳回收站条目，也不覆盖已有回收站版本。
    if (!await fileExists(source)) {
      appendTrashLog(project, { at: now, event: "blocked", path, actionId, reason: candidates.reason, actor: candidates.actor, detail: "磁盘源文件缺失，跳过移入回收站以防破坏已有记录" });
      kept.push(path);
      continue;
    }
    const trashId = randomUUID();
    const entry: TrashEntry = {
      path, trashId, ...info,
      trashedAt: now, elapsedMs: 0, lastTickAt: now,
      actionId, reason: candidates.reason, actor: candidates.actor,
    };
    planned.push({ path, source, destination: resolve(trashRoot, trashId), entry });
  }

  if (!planned.length) {
    return { actionId, trashed: [] as string[], kept, blocked: undefined as string | undefined };
  }

  await mkdir(trashRoot, { recursive: true });
  // 1. Write-Ahead：先记录全部待移动意图并原子落盘，再做物理移动。
  for (const item of planned) {
    addPendingMove(project, { kind: "trash", path: item.path, trashId: item.entry.trashId, entry: item.entry });
  }
  await candidates.persist?.();

  // 2. 执行物理移动；只有 rename 真正成功才更新 files / trash。
  const trashed: string[] = [];
  for (const item of planned) {
    try {
      await rename(item.source, item.destination);
    } catch {
      removePendingMove(project, "trash", item.entry.trashId);
      kept.push(item.path);
      continue;
    }
    delete project.files[item.path];
    project.trash[item.entry.trashId] = item.entry;
    recordTombstone(project, item.path, { hash: item.entry.hash, deletedAt: now, actionId });
    appendTrashLog(project, { at: now, event: "trashed", path: item.path, actionId, reason: candidates.reason, actor: candidates.actor });
    removePendingMove(project, "trash", item.entry.trashId);
    trashed.push(item.path);
  }

  // 3. 最终状态原子落盘。
  await candidates.persist?.();
  return { actionId, trashed, kept, blocked: undefined as string | undefined };
}

/**
 * 把回收站中的文件恢复回活跃目录 files/。
 * 支持按 trashIds、paths（恢复最新一版）、actionId 或 since（含）恢复。
 * 遵循 Write-Ahead Intent；若目标路径已有不同内容的活跃文件，先将当前活跃文件转入回收站保存满 14 天，绝不静默丢弃。
 */
export async function restoreFromTrash(
  project: TrashProject,
  projectDir: string,
  selector: {
    trashIds?: string[];
    paths?: string[];
    actionId?: string;
    since?: number;
    reason: string;
    actor?: string;
    persist?: () => Promise<void>;
  },
  clock: ShareClock = systemClock,
) {
  ensureTrashState(project);
  const now = clock.now();
  const chosenById = new Map<string, TrashEntry>();
  const missing: string[] = [];

  if (selector.trashIds?.length) {
    for (const id of selector.trashIds) {
      const entry = project.trash[id];
      if (entry) chosenById.set(entry.trashId, entry);
      else missing.push(id);
    }
  }
  if (selector.paths?.length) {
    for (const path of selector.paths) {
      const latest = trashEntriesForPath(project, path)[0];
      if (latest) chosenById.set(latest.trashId, latest);
      else missing.push(path);
    }
  }
  if (selector.actionId) {
    for (const entry of Object.values(project.trash)) {
      if (entry.actionId === selector.actionId) chosenById.set(entry.trashId, entry);
    }
  }
  if (typeof selector.since === "number" && Number.isFinite(selector.since)) {
    for (const entry of Object.values(project.trash)) {
      if (entry.trashedAt >= selector.since) chosenById.set(entry.trashId, entry);
    }
  }

  // 同一次恢复若命中同一路径的多个历史版本，只恢复其中最新的一个到活跃路径，旧版本继续留在回收站。
  const chosenByPath = new Map<string, TrashEntry>();
  for (const entry of chosenById.values()) {
    const existing = chosenByPath.get(entry.path);
    if (!existing || entry.trashedAt >= existing.trashedAt) chosenByPath.set(entry.path, entry);
  }

  const restored: { path: string; info: FileInfo; trashId: string; entry: TrashEntry }[] = [];
  const filesRoot = resolve(projectDir, "files");
  const trashRoot = resolve(projectDir, "trash");

  // 1. 若恢复目标路径当前存在不同内容的活跃文件，先把活跃文件安全移入回收站（保满 14 天）。
  const displaced: { path: string; source: string; destination: string; entry: TrashEntry }[] = [];
  const toRestore: { entry: TrashEntry; source: string; target: string; nextInfo: FileInfo }[] = [];

  for (const entry of chosenByPath.values()) {
    const source = resolve(trashRoot, entry.trashId);
    const target = resolve(filesRoot, ...entry.path.split("/"));
    if (!target.startsWith(filesRoot + sep)) { missing.push(entry.path); continue; }
    if (!await fileExists(source)) {
      missing.push(entry.path);
      delete project.trash[entry.trashId];
      continue;
    }
    const active = project.files[entry.path];
    if (active && active.hash === entry.hash && await fileExists(target)) {
      // 活跃区已是相同内容，保留活跃文件，移出本次恢复条目即可。
      restored.push({ path: entry.path, info: active, trashId: entry.trashId, entry });
      continue;
    }
    if (active && await fileExists(target)) {
      const displacedId = randomUUID();
      displaced.push({
        path: entry.path,
        source: target,
        destination: resolve(trashRoot, displacedId),
        entry: {
          path: entry.path, trashId: displacedId, ...active,
          trashedAt: now, elapsedMs: 0, lastTickAt: now,
          actionId: randomUUID(), reason: "displacedByRestore", actor: selector.actor,
        },
      });
    }
    const maxVersion = Math.max(
      entry.version,
      project.files[entry.path]?.version ?? 0,
      ...trashEntriesForPath(project, entry.path).map(item => item.version),
    );
    const nextInfo: FileInfo = { size: entry.size, hash: entry.hash, version: maxVersion + 1, updatedAt: now };
    toRestore.push({ entry, source, target, nextInfo });
  }

  // 先把被替换的活跃文件安全迁入回收站（单独 Write-Ahead）。
  if (displaced.length) {
    await mkdir(trashRoot, { recursive: true });
    for (const item of displaced) addPendingMove(project, { kind: "trash", path: item.path, trashId: item.entry.trashId, entry: item.entry });
    await selector.persist?.();
    for (const item of displaced) {
      await rename(item.source, item.destination);
      delete project.files[item.path];
      project.trash[item.entry.trashId] = item.entry;
      appendTrashLog(project, { at: now, event: "trashed", path: item.path, actionId: item.entry.actionId, reason: "displacedByRestore", actor: selector.actor });
      removePendingMove(project, "trash", item.entry.trashId);
    }
    await selector.persist?.();
  }

  if (!toRestore.length) {
    if (missing.length) await selector.persist?.();
    return { restored, missing };
  }

  // 2. Write-Ahead 恢复：先记意图落盘，再 rename，最后落盘完成态。
  for (const item of toRestore) {
    addPendingMove(project, {
      kind: "restore",
      path: item.entry.path,
      trashId: item.entry.trashId,
      entry: item.entry,
      nextInfo: item.nextInfo,
      reason: selector.reason,
      actor: selector.actor,
    });
  }
  await selector.persist?.();

  for (const item of toRestore) {
    await mkdir(dirname(item.target), { recursive: true });
    try {
      await rename(item.source, item.target);
    } catch (error) {
      removePendingMove(project, "restore", item.entry.trashId);
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        missing.push(item.entry.path);
        delete project.trash[item.entry.trashId];
        continue;
      }
      throw error;
    }
    project.files[item.entry.path] = item.nextInfo;
    delete project.trash[item.entry.trashId];
    appendTrashLog(project, { at: now, event: "restored", path: item.entry.path, actionId: item.entry.actionId, reason: selector.reason, actor: selector.actor });
    removePendingMove(project, "restore", item.entry.trashId);
    restored.push({ path: item.entry.path, info: item.nextInfo, trashId: item.entry.trashId, entry: item.entry });
  }

  await selector.persist?.();
  return { restored, missing };
}

/** 找出新改动 ops 中重新引用了哪些当前回收站里的、且活跃区尚不存在的文件路径。 */
export function findTrashedPathsReferencedByOps(
  project: Pick<TrashProject, "trash" | "files">,
  ops: { k: string; v: string | null }[],
) {
  const candidatePaths = [...new Set(Object.values(project.trash).map(entry => entry.path).filter(path => !project.files[path]))];
  if (!candidatePaths.length) return [];
  const activeNodes = new Set<string>();
  const paths = new Set<string>();
  const rawTexts: string[] = [];
  for (const op of ops) {
    if (op.v === null) continue;
    if (op.k.startsWith("nodes/")) {
      const nodeId = op.k.slice("nodes/".length);
      if (nodeId) activeNodes.add(nodeId.toLowerCase());
    }
    try {
      extractPathsFromValue(JSON.parse(op.v), paths, rawTexts);
    } catch { /* 无效 JSON 由引用检查阶段处理 */ }
  }
  const lowerPaths = new Set([...paths].map(item => item.toLowerCase()));
  const normalizedTexts = rawTexts.map(text => text.replaceAll("\\", "/").toLowerCase());
  return candidatePaths.filter(path => {
    const lower = path.toLowerCase();
    if (lowerPaths.has(lower)) return true;
    const parts = lower.split("/");
    if (parts[0] === "assets" && parts.length >= 3 && activeNodes.has(parts[1]!)) return true;
    const encoded = encodePathSegments(lower);
    return normalizedTexts.some(text => textContainsPath(text, lower) || (encoded !== lower && textContainsPath(text, encoded)));
  });
}

/**
 * 推进回收站过期计时并永久删除满 14 天的无引用文件。
 * - 运行期间有上次单调时钟基准：若墙钟跳变超过 5 分钟，改用单调时钟增量，防止调快系统时间提前删文件。
 * - 重启后无运行期单调基准：使用墙钟差值支持关机超过 14 天后清理，拒绝倒退或超过 365 天的异常跳表，且同时校验 wallNow - trashedAt >= 14 天。
 * - 永久删除前再次扫描全项目引用；若有文档或活跃 .blend 不可读则中止该项目清理并记录日志；若无活跃文件但已被重新引用则自动恢复。
 * - 先落盘删除元数据与墓碑，再物理删除 trash/<trashId>，避免崩溃后残留空壳记录。
 */
export async function sweepProjectTrash(
  project: TrashProject,
  projectDir: string,
  runtimeState: Map<string, { wall: number; mono: number }>,
  options: { extraActiveNodeIds?: Iterable<string>; clock?: ShareClock; persist?: () => Promise<void> } = {},
) {
  ensureTrashState(project);
  const clock = options.clock ?? systemClock;
  const wallNow = clock.now();
  const monoNow = clock.monotonic();
  const entries = Object.values(project.trash);
  if (!entries.length) {
    runtimeState.set(project.id, { wall: wallNow, mono: monoNow });
    return { purged: [] as string[], restored: [] as { path: string; info: FileInfo; trashId: string }[], blocked: undefined as string | undefined, changed: false };
  }

  let changed = false;
  let clockWarning = false;
  const prev = runtimeState.get(project.id);
  runtimeState.set(project.id, { wall: wallNow, mono: monoNow });

  for (const entry of entries) {
    let delta = 0;
    if (prev) {
      const monoDelta = Math.max(0, monoNow - prev.mono);
      const wallDelta = wallNow - prev.wall;
      if (Math.abs(wallDelta - monoDelta) > clockDriftToleranceMs) {
        clockWarning = true;
        delta = monoDelta;
      } else {
        delta = Math.max(0, Math.min(wallDelta, monoDelta + clockDriftToleranceMs));
      }
    } else {
      const offlineDelta = wallNow - entry.lastTickAt;
      if (offlineDelta > 0 && offlineDelta <= maxOfflineAdvanceMs) {
        delta = offlineDelta;
      } else if (offlineDelta > maxOfflineAdvanceMs) {
        clockWarning = true;
      }
    }
    if (delta > 0) {
      entry.elapsedMs += delta;
      changed = true;
    }
    if (entry.lastTickAt !== wallNow) {
      entry.lastTickAt = wallNow;
      changed = true;
    }
  }

  if (clockWarning) {
    appendTrashLog(project, { at: wallNow, event: "blocked", reason: "clockJump", detail: "检测到系统时钟异常跳变，已保护回收站文件不被提前删除" });
    changed = true;
  }

  const expired = entries.filter(entry => entry.elapsedMs >= trashRetentionMs && (wallNow - entry.trashedAt) >= trashRetentionMs);
  if (!expired.length) {
    if (changed) await options.persist?.();
    return { purged: [] as string[], restored: [] as { path: string; info: FileInfo; trashId: string }[], blocked: undefined as string | undefined, changed };
  }

  // 永久删除前再次检查全项目文档引用，任一文档或活跃 .blend 不可读时中止整项目清理。
  const scan = await collectProjectReferences(project, projectDir, options.extraActiveNodeIds);
  if (!scan.ok) {
    appendTrashLog(project, { at: wallNow, event: "blocked", reason: "purgeCheck", detail: scan.reason });
    await options.persist?.();
    return { purged: [] as string[], restored: [] as { path: string; info: FileInfo; trashId: string }[], blocked: scan.reason, changed: true };
  }

  const toRestorePaths = new Set<string>();
  const toPurge: TrashEntry[] = [];
  for (const entry of expired) {
    if (scan.isReferenced(entry.path) && !project.files[entry.path]) {
      // 该路径被项目重新引用且活跃区没有文件：保护并自动恢复最新一版（不删掉）。
      toRestorePaths.add(entry.path);
    } else {
      toPurge.push(entry);
    }
  }

  const restored = toRestorePaths.size
    ? (await restoreFromTrash(project, projectDir, { paths: [...toRestorePaths], reason: "autoRestoreBeforePurge", persist: options.persist }, clock)).restored
    : [];

  const restoredIds = new Set(restored.map(item => item.trashId));
  const actualPurge = toPurge.filter(entry => !restoredIds.has(entry.trashId) && project.trash[entry.trashId]);

  const trashRoot = resolve(projectDir, "trash");
  const purged: string[] = [];
  if (actualPurge.length) {
    // 先更新元数据并落盘，再物理删除文件，防止崩溃后留下指向已删文件的幽灵条目。
    for (const entry of actualPurge) {
      delete project.trash[entry.trashId];
      recordTombstone(project, entry.path, { hash: entry.hash, deletedAt: wallNow, actionId: entry.actionId });
      appendTrashLog(project, { at: wallNow, event: "purged", path: entry.path, actionId: entry.actionId, reason: "expired14d" });
      purged.push(entry.path);
      changed = true;
    }
    await options.persist?.();
    for (const entry of actualPurge) {
      await rm(resolve(trashRoot, entry.trashId), { force: true });
    }
  } else if (changed && !restored.length) {
    await options.persist?.();
  }

  return { purged, restored, blocked: undefined as string | undefined, changed: changed || restored.length > 0 };
}

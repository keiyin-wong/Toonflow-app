// 网页版 Blender（HeyPuter/blender-wasm 官方发布包，GPL）装在数据目录的 blender 文件夹，首次使用时下载，不随应用分发。
// 页面经 /api/blender/app 隔离加载；bridge.py 在网页版 Blender 里执行打开、保存和导出。
// 本机 Blender 由这里启动；AI 经 MCP for Blender 插件操作它，插件的安装和后台画面渲染在 plugin.ts。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Request } from "express";
import { createReadStream, createWriteStream, existsSync, mkdir, readdir, rename, rm, stat } from "@toonflow/file";
import conf from "@/utils/conf";
import { isLocalWorkspaceRequest } from "@/utils/workspace";
import { launchArgs } from "./plugin";

export { pluginStatus, renderPreview, startPluginInstall } from "./plugin";

// 校验值来自 GitHub Release API（HeyPuter/blender-wasm 1.0.0 的 blender8-1.tar.gz）。
export const runtimeVersion = "8-1";
const archive = { asset: "blender8-1.tar.gz", bytes: 65_287_308, sha256: "a2ea27d43657450d2fb3309f5e453bf103e35442e0281ccb362b5689555b4d91" };
const downloadPrefixes = ["", "https://ghfast.top/", "https://gh-proxy.org/"];
const root = join(dirname(conf.path), "blender");
export const runtimeDirectory = join(root, runtimeVersion);

type InstallState = { phase: "idle" | "running" | "error"; received: number; total: number; error?: string };
let install: InstallState = { phase: "idle", received: 0, total: archive.bytes };

const isInstalled = () => existsSync(join(runtimeDirectory, "blender.wasm.zst"));

async function newestWindowsBlender() {
  const base = join(process.env.ProgramFiles ?? "C:\\Program Files", "Blender Foundation");
  const names = (await readdir(base).catch(() => [] as string[])).filter(name => /^Blender \d/.test(name))
    .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
  return names.map(name => join(base, name, "blender.exe")).find(existsSync);
}

/** 本机 Blender：优先环境变量 BLENDER_PATH，其次各系统默认安装位置。 */
export async function findDesktopBlender() {
  const configured = process.env.BLENDER_PATH;
  if (configured && existsSync(configured)) return configured;
  if (process.platform === "win32") return newestWindowsBlender();
  if (process.platform === "darwin") return ["/Applications/Blender.app/Contents/MacOS/Blender"].find(existsSync);
  return Bun.which("blender") ?? undefined;
}

export async function getStatus(req: Request) {
  // 只有浏览器和服务在同一台电脑时，启动的 Blender 窗口用户才看得见。
  const desktop = isLocalWorkspaceRequest(req) && !!await findDesktopBlender();
  return { installed: isInstalled(), version: runtimeVersion, bytes: archive.bytes, install: { ...install }, desktop };
}

async function verifyArchive(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  if ((await stat(path)).size !== archive.bytes || hash.digest("hex") !== archive.sha256) throw new Error("网页版 Blender 下载不完整或校验不一致");
}

async function downloadArchive(target: string) {
  let lastError: unknown;
  for (const prefix of downloadPrefixes) {
    try {
      const response = await fetch(`${prefix}https://github.com/HeyPuter/blender-wasm/releases/download/1.0.0/${archive.asset}`);
      if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`);
      install.received = 0;
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, output) { install.received += chunk.byteLength; output.enqueue(chunk); },
      });
      await pipeline(Readable.fromWeb(response.body.pipeThrough(counter) as never), createWriteStream(target));
      return await verifyArchive(target);
    } catch (error) { lastError = error; }
  }
  throw lastError;
}

async function extractArchive(path: string, target: string) {
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(tar, ["-xzf", path, "-C", target, "--strip-components=1"], { windowsHide: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", code => code ? reject(new Error(`网页版 Blender 解压失败（${code}）`)) : resolve());
  });
}

/** 场景引用的系统字体，只按文件名在系统字体目录里找；找不到时网页版改用自带的思源黑体。 */
export function findSystemFont(name: string) {
  if (basename(name) !== name || !/\.(ttf|ttc|otf)$/i.test(name)) return undefined;
  const home = homedir();
  const directories = process.platform === "win32" ? [join(process.env.SystemRoot ?? "C:\\Windows", "Fonts"), join(home, "AppData", "Local", "Microsoft", "Windows", "Fonts")]
    : process.platform === "darwin" ? ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts", join(home, "Library", "Fonts")] : [];
  return directories.map(directory => join(directory, name)).find(existsSync);
}

export function startInstall() {
  if (install.phase === "running" || isInstalled()) return;
  install = { phase: "running", received: 0, total: archive.bytes };
  const staging = join(root, `staging-${crypto.randomUUID()}`);
  void (async () => {
    const files = join(staging, "files");
    await mkdir(files, { recursive: true });
    const path = join(staging, archive.asset);
    await downloadArchive(path);
    await extractArchive(path, files);
    await rm(runtimeDirectory, { recursive: true, force: true });
    await rename(files, runtimeDirectory);
    install = { phase: "idle", received: 0, total: archive.bytes };
  })().catch(error => {
    console.error("网页版 Blender 安装失败：", error);
    install = { ...install, phase: "error", error: error instanceof Error ? error.message : String(error) };
  }).finally(() => rm(staging, { recursive: true, force: true }).catch(error => console.error("清理安装临时文件失败：", error)));
}

export async function openDesktop(req: Request, path: string) {
  if (!isLocalWorkspaceRequest(req)) throw Object.assign(new Error("只能在运行 Toonflow 的电脑上直接打开 Blender"), { status: 403 });
  const executable = await findDesktopBlender();
  if (!executable) throw Object.assign(new Error("没有找到本机 Blender，请先安装，或用环境变量 BLENDER_PATH 指定位置"), { status: 404 });
  // 节点还没有场景文件时，用本机默认启动场景新建一份；路径走环境变量，不拼进代码。
  const args = existsSync(path) ? [path] : ["--python-expr", "import bpy, os; bpy.ops.wm.save_as_mainfile(filepath=os.environ['TOONFLOW_BLEND'])"];
  const child = spawn(executable, [...await launchArgs(), ...args], { detached: true, stdio: "ignore", env: { ...process.env, TOONFLOW_BLEND: path } });
  await new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("spawn", resolve); });
  child.unref();
  return { path };
}

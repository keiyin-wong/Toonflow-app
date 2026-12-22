// AI 操作本机 Blender 用社区插件 MCP for Blender（Siddharth Ahuja，GPL）：Toonflow 只负责替用户装好它，不随应用分发。
// 一键安装：没有 uv 时装 uv，用插件自带的 install-addon 把插件放进 Blender，再放入白模积木模块、登记 MCP 服务。
// 另外用后台 Blender 渲染节点画面，不必打开网页版。
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { existsSync, mkdir, readFile, rm, writeFile } from "@toonflow/file";
import conf from "@/utils/conf";
import { saveMcpServer } from "@/utils/mcp/servers";
import { findDesktopBlender } from "./index";
import blockoutSource from "./toonflow_blockout.py" with { type: "text" };
import previewSource from "./preview.py" with { type: "text" };

type Run = { code: number | null; output: string };
type PluginStep = "uv" | "addon" | "blockout" | "enable" | "mcp";
type PluginInstall = { phase: "idle" | "running" | "error"; step?: PluginStep; error?: string };
let install: PluginInstall = { phase: "idle" };

function run(command: string, args: string[], options: { timeout?: number; env?: Record<string, string> } = {}) {
  return new Promise<Run>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, env: { ...process.env, ...options.env } });
    let output = "";
    const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-20000); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = options.timeout ? setTimeout(() => child.kill(), options.timeout) : undefined;
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); resolve({ code, output }); });
  });
}

/** uv 的默认安装位置不一定在服务进程的 PATH 里。 */
function findUvx() {
  const name = process.platform === "win32" ? "uvx.exe" : "uvx";
  return Bun.which("uvx") ?? [join(homedir(), ".local", "bin", name), join(homedir(), ".cargo", "bin", name)].find(existsSync);
}

/** Blender 版本和用户脚本目录，由 Blender 自己回答（便携版、自定义配置目录也对）。按程序路径缓存。 */
const blenderInfos = new Map<string, Promise<{ version: string; scripts: string }>>();
function blenderInfo(executable: string) {
  let info = blenderInfos.get(executable);
  if (!info) {
    info = run(executable, ["-b", "--factory-startup", "--python-expr", "import bpy, json; print('TOONFLOW_INFO ' + json.dumps({'version': bpy.app.version_string, 'scripts': bpy.utils.user_resource('SCRIPTS')}))"], { timeout: 60000 })
      .then(({ output }) => {
        const line = output.split(/\r?\n/).find(item => item.startsWith("TOONFLOW_INFO "));
        if (!line) throw new Error(`没能读取 Blender 信息：${output.slice(-500)}`);
        return JSON.parse(line.slice(14)) as { version: string; scripts: string };
      });
    info.catch(() => blenderInfos.delete(executable));
    blenderInfos.set(executable, info);
  }
  return info;
}

/** 插件装在哪里、Blender 用什么模块名载入它：install-addon 装在 scripts/addons，用户也可能装成扩展。 */
function addonModule(scripts: string) {
  if (existsSync(join(scripts, "addons", "blender_mcp.py")) || existsSync(join(scripts, "addons", "blender_mcp"))) return "blender_mcp";
  const extensions = join(dirname(scripts), "extensions", "user_default");
  if (existsSync(join(extensions, "blender_mcp.py")) || existsSync(join(extensions, "blender_mcp"))) return "bl_ext.user_default.blender_mcp";
  return undefined;
}

const findMcpServer = () => conf.get("mcpServers", []).find(server => server.transport === "stdio" && [server.command, ...server.args ?? []].some(value => /(?<![\w-])mcp-for-blender(?![\w-])/.test(value)));

export async function pluginStatus() {
  const executable = await findDesktopBlender();
  if (!executable) return { blender: false as const, install: { ...install } };
  const { version, scripts } = await blenderInfo(executable);
  const blockout = join(scripts, "modules", "toonflow_blockout.py");
  const server = findMcpServer();
  const addon = addonModule(scripts);
  const status = {
    blender: true as const, version, uv: !!findUvx(), addon: !!addon, module: addon,
    blockout: (await readFile(blockout, "utf8").catch(() => "")) === blockoutSource,
    mcp: server ? server.enabled ? "enabled" as const : "disabled" as const : "missing" as const,
    install: { ...install },
  };
  return { ...status, ready: status.uv && status.addon && status.blockout && status.mcp === "enabled" };
}

async function installUv() {
  const result = process.platform === "win32"
    ? await run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://astral.sh/uv/install.ps1 | iex"], { timeout: 600000 })
    : await run("sh", ["-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"], { timeout: 600000 });
  const uvx = findUvx();
  if (!uvx) throw new Error(`安装 uv 失败（${result.code}），请检查网络后重试：${result.output.slice(-800)}`);
  return uvx;
}

/** 在 Blender 偏好设置里启用插件，用户自己打开 Blender 时也能用。Blender 开着时偏好会被它覆盖，留到 Toonflow 启动时用 --addons 启用。 */
async function enableAddon(executable: string, module: string) {
  const running = process.platform === "win32"
    ? (await run("tasklist", ["/FI", "IMAGENAME eq blender.exe", "/NH"]).catch(() => ({ output: "" }))).output.toLowerCase().includes("blender.exe")
    : (await run("pgrep", ["-xi", "blender"]).catch(() => ({ code: 1 }))).code === 0;
  if (running) return;
  const script = "import addon_utils, bpy, sys; module = sys.argv[-1]\nif module not in {item.module for item in bpy.context.preferences.addons} and addon_utils.enable(module, default_set=True): bpy.ops.wm.save_userpref()";
  await run(executable, ["-b", "--python-expr", script, "--", module], { timeout: 180000, env: { BLENDERMCP_NO_UPDATE_CHECK: "1" } });
}

export function startPluginInstall() {
  if (install.phase === "running") return;
  install = { phase: "running" };
  const step = (name: PluginStep) => { install = { phase: "running", step: name }; };
  void (async () => {
    const executable = await findDesktopBlender();
    if (!executable) throw new Error("没有找到本机 Blender，请先从 blender.org 下载安装，或用环境变量 BLENDER_PATH 指定位置");
    const { scripts } = await blenderInfo(executable);
    step("uv");
    const uvx = findUvx() ?? await installUv();
    if (!addonModule(scripts)) {
      step("addon");
      // 第一次运行要从 PyPI 下载插件包，可能要一两分钟。
      const result = await run(uvx, ["mcp-for-blender", "install-addon", "--addons-dir", join(scripts, "addons")], { timeout: 600000, env: { BLENDERMCP_NO_UPDATE_CHECK: "1" } });
      if (result.code !== 0 || !addonModule(scripts)) throw new Error(`安装 MCP for Blender 插件失败（${result.code}），请检查网络后重试：${result.output.slice(-800)}`);
    }
    step("blockout");
    await mkdir(join(scripts, "modules"), { recursive: true });
    await writeFile(join(scripts, "modules", "toonflow_blockout.py"), blockoutSource);
    step("enable");
    await enableAddon(executable, addonModule(scripts)!).catch(error => console.warn("在 Blender 偏好设置里启用插件失败：", error));
    step("mcp");
    const server = findMcpServer();
    if (!server) {
      // 插件的数据收集默认关闭，这里再用环境变量关掉，避免误开。
      await saveMcpServer({ name: "blender", transport: "stdio", enabled: true, command: uvx, args: ["mcp-for-blender"], env: { BLENDER_MCP_DISABLE_TELEMETRY: "1" } });
    } else if (!server.enabled) await saveMcpServer({ ...server, enabled: true });
    install = { phase: "idle" };
  })().catch(error => {
    console.error("安装 MCP for Blender 失败：", error);
    install = { ...install, phase: "error", error: error instanceof Error ? error.message : String(error) };
  });
}

/** 启动本机 Blender 时附加的参数：插件已装时用 --addons 确保启用，打开场景后插件自动开始连接。 */
export async function launchArgs() {
  const executable = await findDesktopBlender();
  if (!executable) return [];
  const module = addonModule((await blenderInfo(executable)).scripts);
  return module ? ["--addons", module] : [];
}

const previews = new Map<string, Promise<Buffer>>();

/** 后台 Blender 用 Workbench 渲染活动摄像机画面，约 3 秒；同一场景同时只渲染一次。 */
export function renderPreview(scene: string, limit = 1280) {
  const pending = previews.get(scene);
  if (pending) return pending;
  const task = (async () => {
    const executable = await findDesktopBlender();
    if (!executable) throw Object.assign(new Error("没有找到本机 Blender"), { status: 404 });
    const directory = join(tmpdir(), "toonflowBlender");
    await mkdir(directory, { recursive: true });
    const id = randomUUID();
    const script = join(directory, `preview-${id}.py`);
    const output = join(directory, `preview-${id}.jpg`);
    await writeFile(script, previewSource);
    try {
      const result = await run(executable, ["-b", "--factory-startup", scene, "--python", script], { timeout: 120000, env: { TOONFLOW_PREVIEW: output, TOONFLOW_PREVIEW_LIMIT: String(limit) } });
      if (!result.output.includes("TOONFLOW_PREVIEW_DONE")) throw new Error(`Blender 没能渲染画面：${result.output.slice(-800)}`);
      return await readFile(output);
    } finally {
      await rm(script, { force: true });
      await rm(output, { force: true });
    }
  })().finally(() => previews.delete(scene));
  previews.set(scene, task);
  return task;
}

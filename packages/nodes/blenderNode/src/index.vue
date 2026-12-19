<template>
  <nodeSkeleton v-bind="nodeProps" :topVisible="node.selected" topWidth="max-content" :fullscreenVisible="false" :downloadUrl="previewUrl" downloadName="blender.jpg" style="width: 340px">
    <template #topActions>
      <el-dropdown trigger="click" :disabled="busy" @command="runExport">
        <el-button :icon="IconFileExport" text>导出</el-button>
        <template #dropdown><exportMenu /></template>
      </el-dropdown>
      <el-button :icon="IconFileImport" :disabled="busy || !!holder" text @click.stop="fileInput?.click()">导入 .blend</el-button>
    </template>
    <div class="blenderContent">
      <button type="button" class="blenderCover nopan" :disabled="busy" aria-label="打开 Blender 编辑" @dblclick.stop @click.stop="openEditor()">
        <img v-if="previewUrl" :src="previewUrl" alt="Blender 场景画面" draggable="false" />
        <icon-brand-blender v-else :size="46" stroke="1.2" />
        <span v-if="workText" class="coverStatus" role="status">{{ workText }}</span>
      </button>
      <div class="blenderActions nodrag nopan" @pointerdown.stop @mousedown.stop @dblclick.stop>
        <el-button type="primary" size="small" :disabled="busy" @click.stop="openEditor()">打开编辑</el-button>
        <el-button size="small" :icon="IconExternalLink" :disabled="busy" @click.stop="openInDesktop">用 Blender 打开</el-button>
        <el-switch :modelValue="mcpEnabled" size="small" inlinePrompt activeText="MCP" inactiveText="MCP" title="允许 Agent 和外部 MCP 客户端操作这个场景" aria-label="MCP 开关" @update:modelValue="data.blender = { ...state, mcp: !!$event }" />
      </div>
      <div v-if="desktopUpdated" class="blenderNotice nodrag nopan" role="status" @pointerdown.stop>
        场景内容已更新
        <el-button link type="primary" size="small" :disabled="busy" @click.stop="refreshPreview">更新画面</el-button>
      </div>
      <p v-if="errorMessage" class="blenderError" role="alert">{{ errorMessage }}</p>
    </div>
    <input ref="fileInput" class="fileInput" type="file" accept=".blend,.blend1,.blend2,.blend3" aria-label="选择 .blend 文件" @change="importScene" />
  </nodeSkeleton>
  <mcpTools v-if="mcpEnabled" :call="callTool" :execute="executeCode" :look="look" :save="saveFromTool" :exportImage="exportImage" :exportVideo="exportVideoJob" :exportModel="exportModelJob" :exportStatus="exportStatus" :cancelExport="cancelExport" :loadScene="loadScene" />
  <teleport to="body">
    <section v-if="view" class="blenderEditor" :class="{ mini: view === 'mini' }" aria-label="Blender 编辑器" @keydown.stop @wheel.stop @contextmenu.stop>
      <header class="editorHeader">
        <icon-brand-blender :size="18" aria-hidden="true" />
        <strong>{{ nodeProps.label }}</strong>
        <span class="saveStatus" role="status">{{ workText || (dirty ? "有未保存的改动" : ready ? "已保存" : "") }}</span>
        <template v-if="view === 'full'">
          <el-button size="small" :icon="IconDeviceFloppy" :disabled="!ready || busy" @click="run('正在保存', () => save())">保存</el-button>
          <el-dropdown trigger="click" :disabled="!ready || busy" @command="runExport">
            <el-button size="small" :icon="IconFileExport" :disabled="!ready || busy">导出</el-button>
            <template #dropdown><exportMenu /></template>
          </el-dropdown>
          <el-button size="small" :icon="IconExternalLink" :disabled="busy" @click="openInDesktop">用 Blender 打开</el-button>
          <el-button v-if="exportController" size="small" type="danger" @click="exportController.abort(new Error('已取消输出'))">取消输出</el-button>
        </template>
        <el-button v-if="!inWindow" size="small" :icon="view === 'mini' ? IconMaximize : IconMinimize" :title="view === 'mini' ? '展开' : '收起为小窗'" :aria-label="view === 'mini' ? '展开' : '收起为小窗'" @click="view = view === 'mini' ? 'full' : 'mini'" />
        <el-button size="small" :icon="IconX" title="保存并关闭" aria-label="保存并关闭" :disabled="busy" @click="closeEditor()" />
      </header>
      <div class="editorBody">
        <iframe v-if="frameUrl" :src="frameUrl" title="Blender" allow="cross-origin-isolated; fullscreen; clipboard-read; clipboard-write" />
        <button v-if="view === 'mini'" type="button" class="expandMini" aria-label="展开 Blender" @click="view = 'full'" />
        <div v-if="!ready || inWindow" class="editorCover">
          <icon-brand-blender :size="64" stroke="1.1" />
          <template v-if="unsupported === 'isolation'">
            <p>当前浏览器不能把 Blender 嵌在页面里，需要单独开一个窗口。</p>
            <el-button type="primary" @click="startInWindow">在新窗口打开</el-button>
          </template>
          <p v-else-if="unsupported === 'webgpu'">当前浏览器没有 WebGPU。请使用新版 Chrome 或 Edge 并开启硬件加速，或改用本机 Blender。</p>
          <p v-else-if="inWindow && ready">Blender 已在单独窗口中打开，保存后画面会回到节点。</p>
          <p v-else>{{ loadingText }}</p>
        </div>
      </div>
    </section>
  </teleport>
</template>

<script setup lang="ts">
import { computed, h, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElMessage, ElMessageBox, ElSwitch } from "element-plus";
import { IconBrandBlender, IconDeviceFloppy, IconExternalLink, IconFileExport, IconFileImport, IconMaximize, IconMinimize, IconX } from "@tabler/icons-vue";
import { nodeEditMessage, nodeSkeleton, uploadNodeFile, useNode, useNodeEditLock, type NodeHandle, type NodeMediaValue } from "@toonflow/nodes-scaffold/runtime";
import { createSession, type BlenderReply, type BlenderSession } from "./blenderSession";
import { downloadFile, getFileRevision, getStatus, openDesktop, startInstall } from "./blenderApi";
import mcpTools, { type ExportFormat } from "./mcpTools.vue";

type SceneInfo = { frames: { start: number; end: number; fps: number } };
/** owner 是场景文件所属的节点；复制出来的节点 owner 仍是原节点，挂载后据此复制出自己的文件。 */
type BlenderState = { owner?: string; path?: string; mcp?: boolean };

defineOptions({
  inheritAttrs: false,
  icon: IconBrandBlender,
  handles: [
    { id: "image", type: "source", dataType: "IMAGE", label: "镜头画面" },
    { id: "video", type: "source", dataType: "VIDEO", label: "运镜视频" },
  ] satisfies NodeHandle[],
});
const { id, node, nodeProps, outputs, files, ffmpeg, nodeEvent } = useNode({ label: "Blender" });
const getDirectory = inject<(() => string) | undefined>("workspaceDirectory", undefined);
const { holder, claim } = useNodeEditLock();

const data = computed(() => node.data as typeof node.data & { blender?: BlenderState });
const state = computed(() => data.value.blender ?? {});
const mcpEnabled = computed(() => state.value.mcp !== false);
const scenePath = `assets/${id}/scene.blend`;
const previewUrl = files.useFileUrl(() => outputs.value.image?.value as NodeMediaValue | undefined, error => { errorMessage.value = readError(error); });

const fileInput = ref<HTMLInputElement>();
const view = ref<"full" | "mini">();
const frameUrl = ref("");
const inWindow = ref(false);
const ready = ref(false);
const sceneChanged = ref(false);
/** Blender 已在自己的临时目录存盘、但还没成功写回节点；此时 Blender 会报告“没有改动”。 */
const writePending = ref(false);
const dirty = computed(() => sceneChanged.value || writePending.value);
const unsupported = ref<"isolation" | "webgpu">();
const loadingText = ref("");
const workText = ref("");
const errorMessage = ref("");
const desktopUpdated = ref(false);
const exportController = shallowRef<AbortController>();
const busy = computed(() => !!workText.value);

let session: BlenderSession | undefined;
let starting: Promise<void> | undefined;
let rejectStart: ((error: Error) => void) | undefined;
let resolveStart: (() => void) | undefined;
let releaseClaim: (() => void) | undefined;
/** 打开场景时文件的版本；保存前比对，避免覆盖桌面版 Blender 或别人的新内容。 */
let revision = "";
let saving: Promise<unknown> = Promise.resolve();
let toolSaveTimer: ReturnType<typeof setTimeout> | undefined;
let desktopTimer: ReturnType<typeof setInterval> | undefined;
let disposed = false;

const exportMenu = () => h(ElDropdownMenu, () => ([
  ["image", "镜头画面 → 图片端口"], ["video", "运镜视频 MP4 → 视频端口"],
  ["blend", "下载 .blend"], ["glb", "下载 GLB"], ["fbx", "下载 FBX"], ["obj", "下载 OBJ"], ["stl", "下载 STL"],
] as const).map(([command, label], index) => h(ElDropdownItem, { command, divided: index === 2 }, () => label)));

function readError(error: unknown) {
  const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
  return message || (error instanceof Error ? error.message : String(error));
}

function directory() {
  if (!getDirectory) throw new Error("请先在项目画布中使用 Blender 节点");
  return getDirectory();
}

/** 界面操作：同一时间只做一件，失败显示在节点和编辑器上。 */
async function run(text: string, action: () => Promise<unknown>) {
  if (busy.value) return;
  workText.value = text;
  errorMessage.value = "";
  try { await action(); }
  catch (error) {
    errorMessage.value = readError(error);
    if (view.value) ElMessage.error(errorMessage.value);
  } finally { workText.value = ""; }
}

async function writeScene(content: ArrayBuffer | Blob) {
  const workspace = files.getWorkspaceFiles();
  for (const path of ["assets", `assets/${id}`]) {
    await workspace.mkdir(path).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
      if (error.response?.data?.data?.code !== "EEXIST") throw error;
    });
  }
  await workspace.write(scenePath, content);
  revision = await getFileRevision(directory(), scenePath);
  data.value.blender = { ...state.value, owner: id, path: scenePath };
}

/** 复制、粘贴得到的节点还指向原节点的文件：复制一份到自己名下，之后互不影响。 */
async function adoptScene() {
  const { owner, path } = state.value;
  if (!path || owner === id) return;
  await writeScene(await files.getWorkspaceFiles().read(path));
}
const adopted = adoptScene().catch(error => { errorMessage.value = `复制 Blender 场景失败：${readError(error)}`; throw error; });
adopted.catch(() => {});

async function ensureRuntime() {
  let status = await getStatus();
  if (status.installed) return status.version;
  if (status.install.phase !== "running") {
    await ElMessageBox.confirm(`首次使用需要下载网页版 Blender（约 ${Math.round(status.bytes / 1048576)} MB），安装在 Toonflow 的数据目录，所有项目共用。它是 HeyPuter 发布的 GPL 开源构建。`, "下载 Blender", { confirmButtonText: "下载", cancelButtonText: "取消" })
      .catch(() => { throw new Error("已取消下载网页版 Blender"); });
    await startInstall();
  }
  for (;;) {
    status = await getStatus();
    if (status.installed) return status.version;
    if (status.install.phase === "error") throw new Error(`网页版 Blender 安装失败：${status.install.error}`);
    if (disposed) throw new Error("节点已关闭");
    loadingText.value = `正在下载网页版 Blender ${Math.round(status.install.received / status.install.total * 100)}%`;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

function start(mode: "full" | "mini", ownWindow?: Window | null) {
  if (holder.value) return Promise.reject(new Error(nodeEditMessage(holder.value)));
  if (session?.running) { if (mode === "full") view.value = "full"; return Promise.resolve(); }
  if (starting) { if (mode === "full") view.value = "full"; return starting; }
  view.value = mode;
  loadingText.value = "正在准备 Blender";
  unsupported.value = undefined;
  inWindow.value = !!ownWindow;
  starting = (async () => {
    const version = await ensureRuntime();
    await adopted;
    if (!view.value) throw new Error("已取消打开 Blender");
    // ACT: 每个 Blender 约占 1 GB 内存，同一页面只运行一个；打开另一个节点时先保存并关闭前一个。
    await activeEditor.close?.();
    releaseClaim = claim({ label: "Blender 场景", idle: false });
    const scene = state.value.path ? await files.getWorkspaceFiles().read(scenePath) : undefined;
    revision = scene ? await getFileRevision(directory(), scenePath) : "";
    const opened = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
    const current = session = createSession(version, scene, {
      progress: text => { loadingText.value = `正在启动 Blender ${text}`; },
      ready: () => { ready.value = true; resolveStart?.(); },
      dirty: value => { sceneChanged.value = value; },
      userSaved: () => void run("正在保存", () => save()),
      unsupported: reason => {
        unsupported.value = reason;
        view.value = "full";
        current.close(reason === "isolation" ? "当前浏览器需要在单独窗口打开 Blender，请在节点上点“打开编辑”" : "当前浏览器没有 WebGPU，无法运行网页版 Blender");
      },
      closed: message => {
        if (session !== current) return;
        session = undefined;
        const failed = new Error(message ?? "Blender 已关闭");
        rejectStart?.(failed);
        if (message && !unsupported.value) errorMessage.value = message;
        reset(!unsupported.value);
      },
    });
    activeEditor.close = () => closeEditor(true);
    if (ownWindow) ownWindow.location.href = current.url;
    else frameUrl.value = current.url;
    await opened;
    desktopUpdated.value = false;
    // 新场景先落一次盘，Blender 里的 Ctrl+S 才有确定的保存位置。
    if (!scene) await save();
    (document.activeElement as HTMLElement | null)?.blur();
  })().catch(error => {
    if (!session && !unsupported.value) reset(true);
    throw error;
  }).finally(() => { starting = undefined; });
  return starting;
}

function reset(hide: boolean) {
  ready.value = false;
  sceneChanged.value = writePending.value = false;
  frameUrl.value = "";
  clearTimeout(toolSaveTimer);
  releaseClaim?.();
  releaseClaim = undefined;
  delete activeEditor.close;
  if (hide) { view.value = undefined; inWindow.value = false; }
}

async function openEditor() {
  if (busy.value) return;
  errorMessage.value = "";
  try { await start("full"); }
  catch (error) { if (!unsupported.value) errorMessage.value = readError(error); }
}

function startInWindow() {
  // 必须在点击事件里同步打开窗口，否则会被浏览器拦截。
  const opened = window.open("about:blank", "_blank");
  if (!opened) { ElMessage.error("浏览器拦截了新窗口，请允许本站弹出窗口后重试"); return; }
  void start("full", opened).catch(error => { opened.close(); errorMessage.value = readError(error); });
}

async function closeEditor(force = false) {
  if (!session?.running) {
    unsupported.value = undefined;
    session?.close();
    reset(true);
    return;
  }
  const finish = async () => { if (dirty.value) await save(); session?.close(); };
  if (force) return finish();
  await run("正在保存", finish);
  if (errorMessage.value && session?.running) {
    await ElMessageBox.confirm(`${errorMessage.value}。仍要关闭并放弃未保存的改动吗？`, "没有保存成功", { confirmButtonText: "放弃改动并关闭", cancelButtonText: "继续编辑", type: "warning" })
      .then(() => session?.close(), () => {});
  }
}

function callSession<T = Record<string, unknown>>(name: string, args?: Record<string, unknown>, timeout?: number): Promise<BlenderReply<T>> {
  return session ? session.call<T>(name, args, timeout) : Promise.reject(new Error("Blender 尚未打开"));
}

async function setImage(bytes: ArrayBuffer, mimeType: "image/jpeg" | "image/png") {
  const path = await uploadNodeFile(files.getWorkspaceFiles(), id, new File([bytes], mimeType === "image/png" ? "image.png" : "image.jpg", { type: mimeType }));
  outputs.value = { ...outputs.value, image: { dataType: "IMAGE", value: { url: path, mimeType } } };
  node.data.outputs = { ...node.data.outputs, ...outputs.value };
  return path;
}

/** 保存场景文件；preview 同时更新节点画面。串行执行，避免两次保存交错写同一文件。 */
function save(preview = true) {
  const next = saving.then(async () => {
    clearTimeout(toolSaveTimer);
    const image = preview ? await callSession("capture", { view: "camera" }).catch(error => { console.warn("Blender 画面未更新：", error); return undefined; }) : undefined;
    const { bytes } = await callSession("save");
    writePending.value = true;
    if (!bytes?.byteLength) throw new Error("Blender 没有返回场景文件");
    if (revision && await getFileRevision(directory(), scenePath) !== revision) {
      await ElMessageBox.confirm("场景文件已被桌面版 Blender 或其他人更新。要用当前网页里的内容覆盖它吗？", "场景文件有更新", { confirmButtonText: "覆盖", cancelButtonText: "不保存", type: "warning" })
        .catch(() => { throw new Error("没有保存：场景文件已有更新的版本"); });
    }
    await writeScene(bytes);
    writePending.value = false;
    if (image?.bytes) await setImage(image.bytes, "image/jpeg");
  });
  saving = next.catch(() => {});
  return next;
}

async function exportImage(): Promise<Record<string, unknown>> {
  await start("mini");
  // ACT: 网页版 EEVEE 的阴影结果与桌面版不一致，只输出视口画面；正式渲染用本机 Blender。
  const { bytes, result } = await callSession("capture", { view: "camera", limit: 1920, kind: "PNG" });
  return { path: await setImage(bytes!, "image/png"), width: result.width, height: result.height };
}

async function exportVideo(range: { start?: number; end?: number } = {}, signal?: AbortSignal, onProgress?: (percent: number) => void): Promise<Record<string, unknown>> {
  await start("mini");
  const controller = exportController.value = new AbortController();
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const workspace = files.getWorkspaceFiles();
  let source: string | undefined;
  try {
    const { frames } = (await callSession<SceneInfo>("sceneInfo")).result;
    const first = range.start ?? frames.start, last = range.end ?? frames.end;
    if (last < first) throw new Error("结束帧不能早于起始帧");
    const parts: ArrayBuffer[] = [];
    const total = last - first + 1, text = workText.value;
    for (let frame = first; frame <= last; frame += 8) {
      stop.throwIfAborted();
      parts.push((await callSession("frames", { start: frame, count: Math.min(8, last - frame + 1) }, 300000)).bytes!);
      const percent = Math.round((Math.min(frame + 8, last + 1) - first) / total * 90);
      onProgress?.(percent);
      if (text) workText.value = `正在输出运镜 ${percent}%`;
    }
    source = await uploadNodeFile(workspace, id, new File(parts, "frames.mjpeg"));
    const path = `assets/${id}/${crypto.randomUUID()}.mp4`;
    const command = (await ffmpeg(stop))(source).inputOptions("-f", "mjpeg", "-framerate", String(frames.fps))
      .output(path).noAudio().videoCodec("libx264").format("mp4").outputOptions("-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart");
    await new Promise<void>((resolve, reject) => {
      command.on("error", (error: unknown) => reject(stop.aborted ? stop.reason : error));
      command.on("end", () => resolve());
      command.run();
    });
    outputs.value = { ...outputs.value, video: { dataType: "VIDEO", value: { url: path, mimeType: "video/mp4" } } };
    node.data.outputs = { ...node.data.outputs, ...outputs.value };
    return { path, frames: total, fps: frames.fps, duration: total / frames.fps };
  } finally {
    if (exportController.value === controller) exportController.value = undefined;
    if (source) await workspace.remove(source).catch(error => console.warn("清理临时帧文件失败：", error));
  }
}

async function readModel(format: ExportFormat) {
  // 没有打开编辑器时，.blend 就是磁盘上的场景文件（可能是桌面版刚保存的）。
  if (format === "blend" && !session?.running && state.value.path) { await adopted; return files.getWorkspaceFiles().read(scenePath); }
  await start("mini");
  // 大场景（内嵌贴图的 FBX 等）可能要几分钟，不设上限；Blender 关闭时会结束等待。
  return (await callSession(format === "blend" ? "save" : "export", format === "blend" ? {} : { kind: format }, 0)).bytes!;
}

async function exportModel(format: ExportFormat): Promise<Record<string, unknown>> {
  const content = await readModel(format);
  return { path: await uploadNodeFile(files.getWorkspaceFiles(), id, new File([content], `scene.${format}`)), bytes: content.byteLength };
}

// ACT: Agent 调用节点函数最长等 120 秒，长导出改成后台任务：先等一段，没完成就返回 jobId，再用 getExportStatus 取结果。
type ExportJob = {
  id: string; kind: "video" | "model"; status: "running" | "done" | "error" | "cancelled"; progress: number; startedAt: number;
  controller: AbortController; done: Promise<void>; result?: Record<string, unknown>; error?: string;
};
const exportJobs = new Map<string, ExportJob>();
const jobWait = 90000;

function jobInfo(job: ExportJob): Record<string, unknown> {
  const base = { jobId: job.id, kind: job.kind, status: job.status, progress: job.progress, elapsedSeconds: Math.round((Date.now() - job.startedAt) / 1000) };
  if (job.status === "done") return { ...base, ...job.result };
  if (job.status !== "running") return { ...base, error: job.error };
  return { ...base, hint: "仍在后台导出。用 getExportStatus 传入 jobId 继续等待结果，不要重新调用导出" };
}

function waitJob(job: ExportJob, signal?: AbortSignal) {
  // 调用方超时或取消只结束这次等待，导出继续进行。
  return new Promise<Record<string, unknown>>(resolve => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", finish); resolve(jobInfo(job)); };
    const timer = setTimeout(finish, jobWait);
    signal?.addEventListener("abort", finish, { once: true });
    void job.done.then(finish);
  });
}

function startJob(kind: ExportJob["kind"], task: (job: ExportJob) => Promise<Record<string, unknown>>) {
  const running = [...exportJobs.values()].find(job => job.status === "running");
  if (running) throw new Error(`已有导出在进行（jobId ${running.id}，${running.progress}%），用 getExportStatus 等待结果，或 cancelExport 取消后再导出`);
  const job: ExportJob = { id: crypto.randomUUID().slice(0, 8), kind, status: "running", progress: 0, startedAt: Date.now(), controller: new AbortController(), done: Promise.resolve() };
  const aborted = new Promise<never>((_resolve, reject) => job.controller.signal.addEventListener("abort", () => reject(job.controller.signal.reason), { once: true }));
  job.done = Promise.race([task(job), aborted]).then(result => {
    Object.assign(job, { status: "done", progress: 100, result });
  }, error => {
    Object.assign(job, { status: job.controller.signal.aborted ? "cancelled" : "error", error: readError(error) });
  });
  exportJobs.set(job.id, job);
  // 只保留最近几次的结果。
  for (const old of [...exportJobs.values()].filter(item => item.status !== "running").slice(0, -5)) exportJobs.delete(old.id);
  return job;
}

function exportVideoJob(range: { start?: number; end?: number }, signal?: AbortSignal) {
  const job = startJob("video", current => exportVideo(range, current.controller.signal, percent => { current.progress = percent; }));
  return waitJob(job, signal);
}

function exportModelJob(format: ExportFormat, signal?: AbortSignal) {
  return waitJob(startJob("model", () => exportModel(format)), signal);
}

function exportStatus(jobId: string, signal?: AbortSignal) {
  const job = exportJobs.get(jobId);
  if (!job) throw new Error(`没有这个导出任务：${jobId}（节点重新加载后任务会丢失，请重新导出）`);
  return job.status === "running" ? waitJob(job, signal) : Promise.resolve(jobInfo(job));
}

function cancelExport(jobId: string) {
  const job = exportJobs.get(jobId);
  if (!job) throw new Error(`没有这个导出任务：${jobId}`);
  if (job.status === "running") job.controller.abort(new Error("已取消导出"));
  return jobInfo(job);
}

function runExport(command: string) {
  const wasOpen = !!view.value;
  void run("正在导出", async () => {
    if (command === "image") await exportImage();
    else if (command === "video") await exportVideo();
    else downloadFile(await readModel(command as ExportFormat), `${node.data.label || "Blender"}.${command}`);
    // 为导出临时启动的小窗用完即关，画布里打开的编辑器保持原样。
    if (!wasOpen) await closeEditor(true);
  });
}

async function callTool(name: string, args?: Record<string, unknown>) {
  await start("mini");
  return (await callSession(name, args)).result;
}

async function executeCode(code: string) {
  await start("mini");
  const { result } = await callSession("execute", { code }, 110000);
  // 连续执行多段代码时只在停下后存一次。
  clearTimeout(toolSaveTimer);
  toolSaveTimer = setTimeout(() => void run("正在保存", () => save()), 2500);
  return result;
}

async function look(direction: "camera" | "viewport", maxSize: number) {
  await start("mini");
  const { bytes, result } = await callSession("capture", { view: direction, limit: maxSize });
  const path = `assets/${id}/look.jpg`;
  await files.getWorkspaceFiles().write(path, bytes!);
  return { path, width: result.width, height: result.height, view: result.camera ? "camera" : "viewport" };
}

async function saveFromTool() {
  await start("mini");
  await save();
  return { path: scenePath };
}

function refreshPreview() {
  void run("正在更新画面", async () => {
    await start("mini");
    const { bytes } = await callSession("capture", { view: "camera" });
    await setImage(bytes!, "image/jpeg");
    session?.close();
  });
}

function watchDesktop(read: () => Promise<string>, onChange: () => Promise<void> | void) {
  clearInterval(desktopTimer);
  let known: string | undefined;
  let reading = false;
  desktopTimer = setInterval(async () => {
    if (reading) return;
    reading = true;
    try {
      const current = await read();
      if (known !== undefined && current && current !== known) await onChange();
      known = current;
    } catch (error) { console.warn("检查桌面版保存状态失败：", error); }
    finally { reading = false; }
  }, 2000);
}

async function openInDesktop() {
  type FilePicker = (options: object) => Promise<FileSystemFileHandle>;
  const picker = (window as Window & { showSaveFilePicker?: FilePicker }).showSaveFilePicker;
  await run("正在打开 Blender", async () => {
    await adopted;
    if (holder.value) throw new Error(nodeEditMessage(holder.value));
    const { desktop } = await getStatus();
    // 同一个文件不同时在两处编辑：先保存并关闭网页编辑器。
    if (session?.running) await closeEditor(true);
    if (desktop) {
      if (!state.value.path) {
        const workspace = files.getWorkspaceFiles();
        for (const path of ["assets", `assets/${id}`]) await workspace.mkdir(path).catch(() => {});
        data.value.blender = { ...state.value, owner: id, path: scenePath };
      }
      await openDesktop(directory(), scenePath);
      watchDesktop(() => getFileRevision(directory(), scenePath), () => { if (!session) desktopUpdated.value = true; });
      ElMessage.success("已在本机 Blender 打开，保存后节点会自动使用新内容");
      return;
    }
    // Toonflow 跑在另一台电脑上，浏览器不能直接启动程序：存一份到本机，双击打开；之后每次保存自动传回。
    const content = await readModel("blend");
    const name = `${node.data.label || "Blender"}.blend`;
    // 保存框必须在点击后几秒内弹出；前面的保存耗时过长、被浏览器拒绝时改为下载。
    const handle = await picker?.({ suggestedName: name, types: [{ description: "Blender 场景", accept: { "application/octet-stream": [".blend"] } }] })
      .catch(error => { if (error?.name === "AbortError") throw new Error("已取消"); return undefined; });
    if (!handle) {
      downloadFile(content, name);
      ElMessage.info("已下载场景文件，用 Blender 编辑保存后，点“导入 .blend”传回节点");
      return;
    }
    const writer = await handle.createWritable();
    await writer.write(content);
    await writer.close();
    watchDesktop(async () => String((await handle.getFile()).lastModified), async () => {
      if (session) throw new Error("网页编辑器正在使用此场景，暂不传回");
      await writeScene(await handle.getFile());
      desktopUpdated.value = true;
    });
    ElMessage.success(`已保存到本机。请双击 ${name} 用 Blender 编辑，保存后会自动传回节点`);
  });
}

/** 未压缩的 .blend 以 BLENDER 开头，压缩保存的是 zstd 或旧版 gzip。 */
function isBlend(head: Uint8Array) {
  return new TextDecoder().decode(head.subarray(0, 7)) === "BLENDER" || (head[0] === 0x28 && head[1] === 0xb5) || (head[0] === 0x1f && head[1] === 0x8b);
}

/** Agent 用：把工作区里的 .blend（通常是另一个 Blender 节点的场景）复制为本节点场景，原文件不受影响。 */
async function loadScene(path: string) {
  if (path === scenePath) throw new Error("这就是本节点自己的场景文件");
  if (busy.value) throw new Error(`节点正在${workText.value}，稍后再试`);
  if ([...exportJobs.values()].some(job => job.status === "running")) throw new Error("导出进行中，完成或取消后再替换场景");
  const content = await files.getWorkspaceFiles().read(path) as ArrayBuffer;
  if (!isBlend(new Uint8Array(content.slice(0, 7)))) throw new Error(`${path} 不是有效的 .blend 文件`);
  await adopted;
  // 替换整个场景，编辑器里未保存的改动一并放弃。
  session?.close();
  await writeScene(content);
  return { path: scenePath, bytes: content.byteLength, source: path };
}

async function importScene(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!isBlend(new Uint8Array(await file.slice(0, 7).arrayBuffer()))) {
    errorMessage.value = "这不是有效的 .blend 文件";
    return;
  }
  if (state.value.path) {
    const confirmed = await ElMessageBox.confirm(`用“${file.name}”替换当前场景吗？`, "导入 .blend", { confirmButtonText: "替换", cancelButtonText: "取消", type: "warning" }).then(() => true, () => false);
    if (!confirmed) return;
  }
  session?.close();
  await run("正在导入", () => writeScene(file));
  if (!errorMessage.value) refreshPreview();
}

nodeEvent.on("copy", async () => {
  await adopted;
  if (session?.running && dirty.value) await save();
  return { blender: JSON.parse(JSON.stringify(state.value)) };
});
nodeEvent.on("save", async () => {
  if (session?.running && dirty.value) await save(false);
});
nodeEvent.on("delete", () => session?.close());

// 崩溃或断电时最多丢失两分钟的改动。
const autosaveTimer = setInterval(() => { if (session?.running && dirty.value && !busy.value && !document.hidden) void save(false).catch(error => { errorMessage.value = readError(error); }); }, 120000);
onMounted(() => void nextTick(() => { if (state.value.path && !outputs.value.image) desktopUpdated.value = true; }));
function warnUnsaved(event: BeforeUnloadEvent) { if (dirty.value) event.preventDefault(); }
function closeSession() { session?.close(); }
window.addEventListener("beforeunload", warnUnsaved);
window.addEventListener("pagehide", closeSession);
onBeforeUnmount(() => {
  disposed = true;
  for (const job of exportJobs.values()) if (job.status === "running") job.controller.abort(new Error("节点已关闭"));
  window.removeEventListener("beforeunload", warnUnsaved);
  window.removeEventListener("pagehide", closeSession);
  clearInterval(autosaveTimer);
  clearInterval(desktopTimer);
  session?.close();
});
</script>

<script lang="ts">
const activeEditor: { close?: () => Promise<void> } = {};
</script>

<style lang="scss" scoped>
.blenderContent {
  display: grid;
  gap: 8px;

  .blenderCover {
    position: relative;
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 16 / 9;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: var(--el-border-radius-base);
    background: var(--el-fill-color-light);
    color: var(--el-text-color-secondary);
    cursor: pointer;

    img { width: 100%; height: 100%; object-fit: contain; }

    .coverStatus {
      position: absolute;
      inset: auto 8px 8px;
      padding: 4px 8px;
      border-radius: var(--el-border-radius-base);
      background: rgb(0 0 0 / 65%);
      color: #fff;
      font-size: 12px;
    }
  }

  .blenderActions {
    display: flex;
    align-items: center;
    gap: 8px;

    .el-button { margin: 0; }
    .el-switch { margin-left: auto; }
  }

  .blenderNotice, .blenderError { margin: 0; font-size: 12px; overflow-wrap: anywhere; }
  .blenderNotice { color: var(--el-text-color-secondary); }
  .blenderError { color: var(--el-color-danger); }
}

.fileInput { display: none; }

.blenderEditor {
  position: fixed;
  inset: 0;
  z-index: 1900;
  display: flex;
  flex-direction: column;
  background: #303030;
  color: #e6e6e6;

  .editorHeader {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 12px;
    background: #1d1d1d;
    font-size: 13px;

    strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .saveStatus { flex: 1; overflow: hidden; color: #a0a0a0; text-overflow: ellipsis; white-space: nowrap; }
    .el-button { margin: 0; }
  }

  .editorBody {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;

    iframe { display: block; width: 100%; height: 100%; border: 0; }

    .expandMini { position: absolute; inset: 0; border: 0; background: transparent; cursor: zoom-in; }

    .editorCover {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 16px;
      background: #303030;
      color: #c8c8c8;
      text-align: center;

      p { margin: 0; }
    }
  }

  // 小窗仍按正常大小排版再缩小，Blender 的界面和视口比例不变。
  &.mini {
    inset: auto auto 76px 16px;
    width: 384px;
    height: 256px;
    overflow: hidden;
    border: 1px solid var(--el-border-color);
    border-radius: 8px;
    box-shadow: var(--el-box-shadow);

    .editorBody iframe { width: 1280px; height: 720px; transform: scale(0.3); transform-origin: 0 0; }
  }
}
</style>

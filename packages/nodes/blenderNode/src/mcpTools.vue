<template></template>

<script setup lang="ts">
// 开启 MCP 时才挂载，卸载即注销函数；工具划分参照社区 blender-mcp。
import { nodeTools, z } from "@toonflow/nodes-scaffold/runtime";

export type ExportFormat = "blend" | "glb" | "fbx" | "obj" | "stl";
const props = defineProps<{
  call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  execute: (code: string) => Promise<Record<string, unknown>>;
  look: (view: "camera" | "viewport", maxSize: number) => Promise<Record<string, unknown>>;
  save: () => Promise<Record<string, unknown>>;
  exportImage: () => Promise<Record<string, unknown>>;
  exportVideo: (range: { start?: number; end?: number }, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  exportModel: (format: ExportFormat, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  exportStatus: (jobId: string, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  cancelExport: (jobId: string) => Record<string, unknown>;
  loadScene: (path: string) => Promise<Record<string, unknown>>;
}>();
const jobNote = "导出在后台进行，最多等 90 秒：完成时直接返回结果；没完成时返回 status: running 和 jobId，再用 getExportStatus 等待，不要重复导出。同一时间只能有一个导出。";
const empty = z.strictObject({});

nodeTools.register({
  name: "getSceneInfo",
  description: "读取本节点 Blender 场景：物体名称、类型、世界位置、尺寸，材质，活动摄像机，帧范围与帧率，分辨率，渲染引擎。Blender 没开时会自动以小窗启动（约 10 秒）。修改场景前先调用。",
  parameters: empty,
  execute: () => props.call("sceneInfo"),
});
nodeTools.register({
  name: "getObjectInfo",
  description: "读取一个物体的详细信息：变换、世界包围盒、材质、修改器、网格数量、摄像机参数、是否有动画。",
  parameters: z.strictObject({ name: z.string().min(1).describe("物体名称，来自 getSceneInfo") }),
  execute: ({ name }) => props.call("objectInfo", { name }),
});
nodeTools.register({
  name: "executeCode",
  description: "在本节点的 Blender（5.3，网页版）里执行 Python，可用完整 bpy：建模、材质、灯光、摄像机、关键帧动画与运镜。用 print 返回需要的数据；分小步执行，改完用 look 查看画面。Z 轴向上，单位米。按类型而不是名称查找着色器节点。网页版不能联网、不能启动进程，文件只能写到 /tmp。成功后自动存盘并更新节点画面。",
  parameters: z.strictObject({ code: z.string().min(1).max(200000).describe("Python 代码，已导入 bpy") }),
  execute: ({ code }) => props.execute(code),
});
nodeTools.register({
  name: "look",
  description: "查看当前画面，返回图片的工作区相对路径，用 read 工具读取该图片。camera 是活动摄像机画面，viewport 是用户当前视角。",
  parameters: z.strictObject({ view: z.enum(["camera", "viewport"]).default("camera"), maxSize: z.number().int().min(128).max(1920).default(960) }),
  execute: ({ view, maxSize }) => props.look(view, maxSize),
});
nodeTools.register({
  name: "loadScene",
  description: "用工作区里的 .blend 替换本节点场景（复制一份，原文件不变），未保存的改动会丢弃。用来从基础场景或上一段的 Blender 节点接着做：先对来源节点调用 saveScene，再用 getCanvasNodes 读取来源节点的 data.blender.path（形如 assets/<节点ID>/scene.blend）传入。",
  parameters: z.strictObject({ path: z.string().min(1).describe("工作区相对路径，.blend 文件") }),
  execute: ({ path }) => props.loadScene(path),
});
nodeTools.register({
  name: "saveScene",
  description: "立即把场景保存为节点的 .blend 文件，并更新节点画面。",
  parameters: empty,
  execute: () => props.save(),
});
nodeTools.register({
  name: "exportImage",
  description: "把活动摄像机画面输出到节点的图片端口，供下游图片、视频生成节点使用。输出的是视口画面；网页版的 EEVEE 渲染结果不准确，需要正式渲染时请用户用本机 Blender 打开。",
  parameters: empty,
  execute: () => props.exportImage(),
});
nodeTools.register({
  name: "exportVideo",
  description: `按活动摄像机逐帧输出运镜 MP4 到节点的视频端口。默认使用场景帧范围，每帧约 0.2 秒。${jobNote}`,
  parameters: z.strictObject({ start: z.number().int().optional().describe("起始帧"), end: z.number().int().optional().describe("结束帧，含") }),
  execute: (range, { signal }) => props.exportVideo(range, signal),
});
nodeTools.register({
  name: "exportModel",
  description: `把场景导出为模型文件写入工作区，完成后返回相对路径。${jobNote}`,
  parameters: z.strictObject({ format: z.enum(["blend", "glb", "fbx", "obj", "stl"]) }),
  execute: ({ format }, { signal }) => props.exportModel(format, signal),
});
nodeTools.register({
  name: "getExportStatus",
  description: "等待 exportVideo / exportModel 的后台导出，最多等 90 秒。完成时返回与导出相同的结果（path 等），失败时返回 error，仍在进行时返回 status: running 和进度 progress（0-100），可再次调用继续等。",
  parameters: z.strictObject({ jobId: z.string().min(1).describe("导出返回的 jobId") }),
  execute: ({ jobId }, { signal }) => props.exportStatus(jobId, signal),
});
nodeTools.register({
  name: "cancelExport",
  description: "取消进行中的后台导出。",
  parameters: z.strictObject({ jobId: z.string().min(1).describe("导出返回的 jobId") }),
  execute: ({ jobId }) => props.cancelExport(jobId),
});
</script>

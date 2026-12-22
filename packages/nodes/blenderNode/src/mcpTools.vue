<template></template>

<script setup lang="ts">
// 本机有 Blender 且开着 MCP 开关时才挂载，卸载即注销函数。场景的具体操作交给 MCP for Blender 插件的工具（execute_blender_code、look 等）。
import { nodeTools, z } from "@toonflow/nodes-scaffold/runtime";

export type ExportFormat = "blend" | "glb" | "fbx" | "obj" | "stl";
const props = defineProps<{
  open: () => Promise<Record<string, unknown>>;
  refresh: () => Promise<Record<string, unknown>>;
  loadScene: (path: string) => Promise<Record<string, unknown>>;
  setVideo: (path: string) => Promise<Record<string, unknown>>;
}>();
const empty = z.strictObject({});

nodeTools.register({
  name: "openBlender",
  description: "用本机 Blender 打开本节点的场景文件，返回它的绝对路径 scene、渲染视频可用的绝对目录 videoDirectory（对应工作区 assets/<节点ID>/）和插件是否就绪 pluginReady。之后用 MCP for Blender 的工具（execute_blender_code、look、get_scene_info）操作：先执行 print(bpy.data.filepath) 确认打开的就是 scene（同一时间只有一个 Blender 能连上插件），改完执行 bpy.ops.wm.save_mainfile() 保存，节点画面会自动更新。白模可用 from toonflow_blockout import tf。pluginReady 为 false 时请用户在节点上点“一键安装”。",
  parameters: empty,
  execute: () => props.open(),
});
nodeTools.register({
  name: "refreshImage",
  description: "用本机 Blender 在后台渲染场景文件里活动摄像机的画面（Workbench，约 3 秒），写到节点的图片端口，返回图片的工作区路径。只读已保存的文件，先在 Blender 里保存。",
  parameters: empty,
  execute: () => props.refresh(),
});
nodeTools.register({
  name: "setVideo",
  description: "把工作区里的 MP4（通常是用 execute_blender_code 在本机 Blender 渲染出的运镜视频，建议输出到 videoDirectory）设为节点的运镜视频输出端口。",
  parameters: z.strictObject({ path: z.string().min(1).regex(/\.mp4$/i).describe("工作区相对路径，.mp4 文件") }),
  execute: ({ path }) => props.setVideo(path),
});
nodeTools.register({
  name: "loadScene",
  description: "用工作区里的 .blend 替换本节点场景（复制一份，原文件不变）。用来从基础场景或上一段的 Blender 节点接着做：用 getCanvasNodes 读取来源节点的 data.blender.path（形如 assets/<节点ID>/scene.blend）传入。本机 Blender 正开着本节点场景时，替换后要在 Blender 里重新打开文件（bpy.ops.wm.revert_mainfile()）。",
  parameters: z.strictObject({ path: z.string().min(1).describe("工作区相对路径，.blend 文件") }),
  execute: ({ path }) => props.loadScene(path),
});
</script>

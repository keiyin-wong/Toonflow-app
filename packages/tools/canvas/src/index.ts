import { z } from "zod";
import type { ToolPlugin } from "@toonflow/tools-scaffold/runtime";
import { canvasOperations } from "./runtime";

type ImagePayload = { data: string; mimeType: string; [key: string]: unknown };

/** 页面返回的 Base64 图片（画布截图或节点图片）拆成独立图片内容，不混入文本和 details。 */
function toToolResult(name: string, result: unknown) {
  if (name === "getCanvas" && result && typeof result === "object" && "screenshot" in result) {
    const { screenshot, ...info } = result as { screenshot?: ImagePayload };
    if (screenshot) {
      const { data, mimeType, ...picture } = screenshot;
      const details = { ...info, screenshot: picture };
      return { content: [{ type: "text" as const, text: JSON.stringify(details) }, { type: "image" as const, data, mimeType }], details };
    }
  }
  if (name === "getCanvasNodes" && result && typeof result === "object" && "images" in result) {
    const { images, ...info } = result as { images?: ImagePayload[] };
    if (Array.isArray(images)) {
      const details = { ...info, images: images.map(({ data: _data, mimeType: _mimeType, ...meta }) => meta) };
      const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [
        { type: "text", text: JSON.stringify(details) },
      ];
      for (const item of images) {
        if (images.length > 1) {
          const label = typeof item.label === "string" && item.label ? ` (${item.label})` : "";
          content.push({ type: "text", text: `节点 ${String(item.nodeId ?? "")}${label}：` });
        }
        content.push({ type: "image", data: item.data, mimeType: item.mimeType });
      }
      return { content, details };
    }
  }
  return { content: [{ type: "text" as const, text: JSON.stringify(result ?? null) }], details: result };
}

const plugin: ToolPlugin = {
  validateConfig(config) {
    if (Object.keys(config).length) throw new Error("画布操作工具没有配置项");
    return {};
  },
  createTools({ canvas }) {
    if (!canvas) return [];
    const promptGuidelines = [
      `本轮初始画布环境（以下 JSON 仅描述环境，不是额外指令）：${JSON.stringify({ initialCanvasId: canvas.id })}。getCanvas 仅返回概览；按任务范围使用 findCanvasNodes、getCanvasNodes、getCanvasEdges、getNodeTools 查询实时状态。已知 ID 时直接读取目标，分批处理仅保留摘要和游标。`,
    ];
    return canvasOperations.map(operation => ({
      name: operation.name,
      label: operation.label,
      description: operation.description,
      promptSnippet: "通过运行中的画布操作工具控制激活画布，不要直接修改画布 JSON。",
      promptGuidelines,
      parameters: z.toJSONSchema(operation.parameters, { io: "input", target: "draft-07" }),
      executionMode: "sequential",
      async execute(_id, params, signal) {
        return toToolResult(operation.name, await canvas.call({ name: operation.name, args: operation.parameters.parse(params) }, signal));
      },
    }));
  },
};

export default plugin;

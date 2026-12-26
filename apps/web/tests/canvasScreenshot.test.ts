import { describe, expect, test } from "bun:test";
import { canvasSchemas, maxNodeImages } from "@toonflow/tool-canvas/runtime";
import { captureCanvas, captureNodeImages } from "../src/pages/workspace/panels/canvas/canvasCapture";
import { nodeImagePixels, planNodeImageSize, planScreenshot, resolveNodeMedia } from "../src/pages/workspace/panels/canvas/screenshotPlan";
import plugin from "../../../packages/tools/canvas/src/index";

type Items = Parameters<typeof planScreenshot>[0];
const createItem = (id: string, x: number, y: number, width = 200, height = 100, parentId?: string): Items[number] => ({
  id, label: `名称 ${id}`, parentId, isGroup: id.startsWith("group"), rect: { x, y, width, height },
});
const plan = (items: Items, screenshot: object = {}) => planScreenshot(items, canvasSchemas.getCanvas.parse({ screenshot }).screenshot!);
const scene = [
  createItem("group1", 0, 0, 548, 164), createItem("a", 24, 40, 200, 100, "group1"), createItem("b", 324, 40, 200, 100, "group1"),
  createItem("group2", 700, 0, 248, 164), createItem("c", 724, 40, 200, 100, "group2"), createItem("d", 700, 250),
];
/** 8 个分组，每组 4 个节点，共 40 项。 */
const large = Array.from({ length: 8 }, (_, index) => {
  const x = (index % 4) * 1500;
  const y = Math.floor(index / 4) * 1200;
  return [createItem(`group${index}`, x, y, 1100, 800), ...Array.from({ length: 4 }, (_, child) =>
    createItem(`n${index}${child}`, x + 24 + (child % 2) * 540, y + 40 + Math.floor(child / 2) * 380, 500, 340, `group${index}`))];
}).flat();

describe("截图区域", () => {
  test("省略目标时包含全部节点和分组名称", () => {
    const { area, readable, visible, width, height } = plan(scene);
    expect(area).toEqual({ x: -48, y: -80, width: 1044, height: 478 });
    expect({ readable, count: visible.length, width }).toEqual({ readable: true, count: 6, width: 1280 });
    expect(height).toBe(Math.round(478 * 1280 / 1044));
  });

  test("单个分组包含组内超出边框的节点", () => {
    const items = [...scene, createItem("e", 500, 40, 200, 300, "group1")];
    expect(plan(items, { groupId: "group1" }).area).toEqual({ x: -48, y: -80, width: 796, height: 468 });
  });

  test("按节点截取局部，周围未指定的节点和分组也在画面内", () => {
    const { area, visible, scale } = plan(scene, { nodeIds: ["b"] });
    expect(area).toEqual({ x: 276, y: -8, width: 296, height: 196 });
    expect(visible.map(item => item.id)).toEqual(["group1", "b"]);
    expect(scale).toBe(2);
    expect(plan(scene, { nodeIds: ["b", "c"] }).visible.map(item => item.id)).toEqual(["group1", "b", "group2", "c"]);
  });

  test("按坐标截取局部，与 layout 使用相同的画布坐标", () => {
    const area = { x: 600, y: -40, width: 500, height: 500 };
    const result = plan(scene, { area });
    expect(result.area).toEqual(area);
    expect(result.visible.map(item => item.id)).toEqual(["group2", "c", "d"]);
  });

  test("空白区域直接说明，并给出内容范围", () => {
    expect(() => plan(scene, { area: { x: 5000, y: 5000, width: 400, height: 400 } })).toThrow("该区域没有节点，未截图；节点所在范围为 x -48、y -80、width 1044、height 478");
    expect(() => plan([])).toThrow("画布上没有可截取的节点");
    expect(() => plan(scene, { nodeIds: ["missing"] })).toThrow("missing");
  });

  test("区域太大时标记看不清，并给出各自可读的分块", () => {
    const { readable, scale, takeInstead } = plan(large);
    expect(readable).toBe(false);
    expect(scale).toBeLessThan(0.6);
    expect(takeInstead).toHaveLength(8);
    expect(takeInstead![0]).toEqual({ groupId: "group0", label: "名称 group0" });
    for (const part of takeInstead!) expect(plan(large, "area" in part ? part : { groupId: part.groupId }).readable).toBe(true);
    expect(plan(large, { size: "large" }).width).toBe(2000);
  });

  test("没有分组或分组本身过大时改用坐标分块，覆盖全部节点", () => {
    const loose = Array.from({ length: 40 }, (_, index) => createItem(`n${index}`, (index % 10) * 400, Math.floor(index / 10) * 500, 300, 300));
    for (const items of [loose, [createItem("group1", -24, -40, 4000, 1900), ...loose.map(item => ({ ...item, parentId: "group1" }))]]) {
      const { takeInstead, takeInsteadCount } = plan(items);
      expect(takeInsteadCount).toBeUndefined();
      const parts = takeInstead!.map(part => plan(items, part));
      expect(parts.every(part => part.readable)).toBe(true);
      const covered = new Set(parts.flatMap(part => part.visible.map(item => item.id)));
      expect(loose.every(item => covered.has(item.id))).toBe(true);
    }
  });

  test("一次只能选择一种目标", () => {
    const parse = (screenshot: object) => canvasSchemas.getCanvas.safeParse({ screenshot }).success;
    expect(parse({ groupId: "g", nodeIds: ["a"] })).toBe(false);
    expect(parse({ area: { x: 0, y: 0, width: 0, height: 10 } })).toBe(false);
    expect(parse({ nodeIds: ["a"], size: "large" })).toBe(true);
  });
});

describe("截图结果", () => {
  const callGetCanvas = async (call: () => Promise<unknown>) => {
    const tools = plugin.createTools!({ canvas: { id: "canvas.json", tools: [], call } } as never) as unknown as { name: string; execute(id: string, params: unknown): Promise<{ content: { type: string; text?: string; data?: string; mimeType?: string }[]; details: unknown }> }[];
    return tools.find(tool => tool.name === "getCanvas")!.execute("1", { screenshot: {} });
  };

  test("以图片内容返回，文本和 details 不含图片数据", async () => {
    const area = { x: 0, y: 0, width: 10, height: 10 };
    const { content, details } = await callGetCanvas(async () => ({ canvasId: "canvas.json", screenshot: { data: "QUJDRA==", mimeType: "image/jpeg", area } }));
    expect(content[1]).toEqual({ type: "image", data: "QUJDRA==", mimeType: "image/jpeg" });
    expect(JSON.parse(content[0]!.text!)).toEqual({ canvasId: "canvas.json", screenshot: { area } });
    expect(JSON.stringify(details)).not.toContain("QUJDRA==");
  });

  test("普通查询结果保持不变", async () => {
    const result = { canvasId: "canvas.json", nodeCount: 0 };
    expect(await callGetCanvas(async () => result)).toEqual({ content: [{ type: "text", text: JSON.stringify(result) }], details: result });
  });

  test("画布没有显示时返回错误，不返回空白图片", async () => {
    const state = { unsettledIds: new Set<string>(), pending: [] };
    const message = "画布当前没有显示，无法截图";
    await expect(captureCanvas(null, plan(scene), state, new AbortController().signal)).rejects.toThrow(message);
    await expect(callGetCanvas(() => captureCanvas(null, plan(scene), state, new AbortController().signal))).rejects.toThrow(message);
  });
});

describe("节点图片查看", () => {
  const callGetCanvasNodes = async (params: unknown, call: () => Promise<unknown>) => {
    const tools = plugin.createTools!({ canvas: { id: "canvas.json", tools: [], call } } as never) as unknown as { name: string; execute(id: string, params: unknown): Promise<{ content: { type: string; text?: string; data?: string; mimeType?: string }[]; details: unknown }> }[];
    return tools.find(tool => tool.name === "getCanvasNodes")!.execute("1", params);
  };

  test("参数校验：默认 normal、支持 large、限制最多返回张数且不与文本分页混用", () => {
    expect(canvasSchemas.getCanvasNodes.parse({ nodeIds: ["a"], image: {} }).image).toEqual({ size: "normal" });
    expect(canvasSchemas.getCanvasNodes.parse({ nodeIds: ["a"], image: { size: "large" } }).image).toEqual({ size: "large" });
    expect(canvasSchemas.getCanvasNodes.safeParse({ nodeIds: ["a", "b", "c", "d"], image: {} }).success).toBe(true);
    expect(maxNodeImages).toBe(4);
    const overLimit = canvasSchemas.getCanvasNodes.safeParse({ nodeIds: ["a", "b", "c", "d", "e"], image: {} });
    expect(overLimit.success).toBe(false);
    expect(canvasSchemas.getCanvasNodes.safeParse({ nodeIds: ["a"], image: {}, path: ["data"] }).success).toBe(false);
    expect(canvasSchemas.getCanvasNodes.safeParse({ nodeIds: ["a"], image: {}, dataKeys: ["prompt"] }).success).toBe(false);
    expect(canvasSchemas.getCanvasNodes.safeParse({ nodeIds: ["a"], image: {}, cursor: "c" }).success).toBe(false);
  });

  test("尺寸规划：默认适中尺寸、支持更大尺寸、小图不放大、无效尺寸报错", () => {
    expect(nodeImagePixels).toEqual({ normal: 1024, large: 2048 });
    expect(planNodeImageSize(4000, 2000, "normal")).toEqual({ width: 1024, height: 512 });
    expect(planNodeImageSize(4000, 2000, "large")).toEqual({ width: 2048, height: 1024 });
    expect(planNodeImageSize(640, 480, "normal")).toEqual({ width: 640, height: 480 });
    expect(planNodeImageSize(1600, 900, "large")).toEqual({ width: 1600, height: 900 });
    expect(() => planNodeImageSize(0, 100, "normal")).toThrow("媒体尺寸无效");
  });

  test("解析节点媒体：优先图片、其次视频、无图或非法路径明确报错", () => {
    expect(resolveNodeMedia({ id: "img1", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/img1/a.png", mimeType: "image/png" } } } } }))
      .toEqual({ kind: "image", outputKey: "image", path: "assets/img1/a.png", mimeType: "image/png" });
    expect(resolveNodeMedia({ id: "vid1", data: { outputs: { video: { dataType: "VIDEO", value: { url: "assets/vid1/clip.mp4", mimeType: "video/mp4" } } } } }))
      .toEqual({ kind: "video", outputKey: "video", path: "assets/vid1/clip.mp4", mimeType: "video/mp4" });
    expect(resolveNodeMedia({
      id: "blend1",
      data: {
        outputs: {
          video: { dataType: "VIDEO", value: { url: "assets/blend1/v.mp4", mimeType: "video/mp4" } },
          image: { dataType: "IMAGE", value: { url: "assets/blend1/p.png", mimeType: "image/png" } },
        },
      },
    }).kind).toBe("image");
    expect(() => resolveNodeMedia({ id: "aud1", data: { outputs: { audio: { dataType: "AUDIO", value: { url: "assets/aud1/a.mp3" } } } } })).toThrow("音频节点");
    expect(() => resolveNodeMedia({ id: "empty1", data: { outputs: {} } })).toThrow("没有可查看的图片或视频");
    expect(() => resolveNodeMedia({ id: "bad1", data: { outputs: { image: { dataType: "IMAGE", value: { url: "../secret.png" } } } } })).toThrow("不在工作区内");
  });

  test("单张节点图片：返回图片内容，文本与 details 不含 base64", async () => {
    const { content, details } = await callGetCanvasNodes({ nodeIds: ["n1"], image: {} }, async () => ({
      canvasId: "canvas.json",
      images: [{ nodeId: "n1", label: "主角正面", type: "remote-imageNode", kind: "image", path: "assets/n1/hero.png", width: 1024, height: 576, originalWidth: 2048, originalHeight: 1152, data: "QUJDRA==", mimeType: "image/jpeg" }],
    }));
    expect(content).toEqual([
      { type: "text", text: JSON.stringify({ canvasId: "canvas.json", images: [{ nodeId: "n1", label: "主角正面", type: "remote-imageNode", kind: "image", path: "assets/n1/hero.png", width: 1024, height: 576, originalWidth: 2048, originalHeight: 1152 }] }) },
      { type: "image", data: "QUJDRA==", mimeType: "image/jpeg" },
    ]);
    expect(JSON.stringify(details)).not.toContain("QUJDRA==");
  });

  test("多张节点图片：依次返回对应标签与真实图片内容", async () => {
    const { content, details } = await callGetCanvasNodes({ nodeIds: ["n1", "n2"], image: { size: "large" } }, async () => ({
      canvasId: "canvas.json",
      images: [
        { nodeId: "n1", label: "角色", type: "remote-imageNode", kind: "image", path: "assets/n1/a.png", width: 1600, height: 900, originalWidth: 1600, originalHeight: 900, data: "SU1HMQ==", mimeType: "image/jpeg" },
        { nodeId: "n2", label: "分镜视频", type: "remote-videoNode", kind: "video", path: "assets/n2/b.mp4", width: 1920, height: 1080, originalWidth: 1920, originalHeight: 1080, data: "SU1HMg==", mimeType: "image/jpeg" },
      ],
    }));
    expect(content.map(item => item.type)).toEqual(["text", "text", "image", "text", "image"]);
    expect(content[1]?.text).toContain("n1");
    expect(content[2]).toEqual({ type: "image", data: "SU1HMQ==", mimeType: "image/jpeg" });
    expect(content[3]?.text).toContain("n2");
    expect(content[4]).toEqual({ type: "image", data: "SU1HMg==", mimeType: "image/jpeg" });
    expect(JSON.stringify(details)).not.toContain("SU1H");
  });

  test("缺失或空文件返回明确错误，不返回空白图片", async () => {
    const node = { id: "missing1", data: { label: "丢失图", outputs: { image: { dataType: "IMAGE", value: { url: "assets/missing1/gone.png", mimeType: "image/png" } } } } };
    const signal = new AbortController().signal;
    await expect(captureNodeImages([node], { size: "normal" }, async () => { throw new Error("Request failed with status code 404"); }, signal))
      .rejects.toThrow("节点 missing1 的媒体文件不存在或无法读取：assets/missing1/gone.png");
    await expect(captureNodeImages([node], { size: "normal" }, async () => new ArrayBuffer(0), signal))
      .rejects.toThrow("节点 missing1 的媒体文件为空：assets/missing1/gone.png");
  });
});

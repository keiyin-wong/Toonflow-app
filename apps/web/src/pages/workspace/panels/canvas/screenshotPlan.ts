import type { canvasSchemas } from "@toonflow/tool-canvas/runtime";
import { merge, overlaps, type createLayout, type Rect } from "./layoutCheck";

export type ScreenshotRequest = NonNullable<ReturnType<typeof canvasSchemas.getCanvas.parse>["screenshot"]>;
export type NodeImageRequest = NonNullable<ReturnType<typeof canvasSchemas.getCanvasNodes.parse>["image"]>;
type LayoutItem = ReturnType<ReturnType<typeof createLayout>["getItems"]>[number];
export type NodeMediaSource = { id: string; type?: string; label?: unknown; data?: Record<string, unknown> };
export type ResolvedNodeMedia = { kind: "image" | "video"; outputKey: string; path: string; mimeType?: string };

const pixels = { normal: 1280, large: 2000 };
export const nodeImagePixels = { normal: 1024, large: 2048 } as const;
/** 低于此比例时 14px 的节点名称已难以辨认。 */
const readableScale = 0.6;
const maxScale = 2;
const margin = 48;
/** 分组名称显示在边框上方。 */
const groupTitleHeight = 32;
const partLimit = 12;

function expand(rect: Rect, size: number): Rect {
  return { x: rect.x - size, y: rect.y - size, width: rect.width + size * 2, height: rect.height + size * 2 };
}

function roundArea({ x, y, width, height }: Rect): Rect {
  const left = Math.floor(x);
  const top = Math.floor(y);
  return { x: left, y: top, width: Math.ceil(x + width) - left, height: Math.ceil(y + height) - top };
}

function clip(rect: Rect, area: Rect): Rect {
  const x = Math.max(rect.x, area.x);
  const y = Math.max(rect.y, area.y);
  return { x, y, width: Math.min(rect.x + rect.width, area.x + area.width) - x, height: Math.min(rect.y + rect.height, area.y + area.height) - y };
}

/** 确定截图的画布区域和缩放；区域太大看不清时给出可分块截取的分组或区域。 */
export function planScreenshot(items: LayoutItem[], { groupId, nodeIds, area: requested, size }: ScreenshotRequest) {
  const byId = new Map(items.map(item => [item.id, item]));
  const parents = new Map(items.map(item => {
    const ids: string[] = [];
    for (let id = item.parentId; id && !ids.includes(id); id = byId.get(id)?.parentId) ids.push(id);
    return [item.id, ids];
  }));
  if (!items.length) throw new Error("画布上没有可截取的节点");

  // 包含分组名称，以及超出分组边框的组内节点。
  const getBounds = (item: LayoutItem): Rect => {
    if (!item.isGroup) return item.rect;
    const titled = { ...item.rect, y: item.rect.y - groupTitleHeight, height: item.rect.height + groupTitleHeight };
    return items.filter(child => parents.get(child.id)!.includes(item.id)).reduce((rect, child) => merge(rect, child.rect), titled);
  };
  const cover = (targets: LayoutItem[]) => roundArea(expand(targets.map(getBounds).reduce(merge), margin));
  const pick = (id: string) => {
    const item = byId.get(id);
    if (!item) throw new Error(`节点尚未显示，无法截图：${id}`);
    return item;
  };
  const area = roundArea(requested ?? cover(groupId ? [pick(groupId)] : nodeIds ? nodeIds.map(pick) : items));
  const visible = items.filter(item => overlaps(item.rect, area));
  if (!visible.length) {
    const { x, y, width, height } = cover(items);
    throw new Error(`该区域没有节点，未截图；节点所在范围为 x ${x}、y ${y}、width ${width}、height ${height}`);
  }

  const longest = pixels[size];
  const getScale = (rect: Rect) => Math.min(maxScale, longest / Math.max(rect.width, rect.height));
  const scale = getScale(area);
  const readable = scale >= readableScale;
  return {
    area,
    scale,
    width: Math.max(1, Math.round(area.width * scale)),
    height: Math.max(1, Math.round(area.height * scale)),
    readable,
    /** 含边缘外少许范围，保留伸出节点的端口和连线。 */
    nodeIds: items.filter(item => overlaps(item.rect, expand(area, margin))).map(item => item.id),
    visible,
    ...(readable ? {} : getParts()),
  };

  function getParts() {
    const visibleIds = new Set(visible.map(item => item.id));
    const parts: ({ groupId: string; label: string } | { area: Rect })[] = [];
    const span = longest / readableScale;
    function split(parentId?: string) {
      const loose: LayoutItem[] = [];
      for (const item of visible) {
        const parent = parents.get(item.id)!.find(id => visibleIds.has(id));
        if (parent !== parentId) continue;
        if (!item.isGroup) loose.push(item);
        else if (getScale(cover([item])) >= readableScale) parts.push({ groupId: item.id, label: item.label });
        else split(item.id);
      }
      // 散落的节点按网格归并，每块收缩到节点实际范围；留出余量，避免边缘节点使分块再次过大。
      const cells = new Map<string, LayoutItem[]>();
      for (const item of loose) {
        const { x, y, width, height } = item.rect;
        const key = [(x + width / 2 - area.x) / (span * 0.7), (y + height / 2 - area.y) / (span * 0.7)].map(Math.floor).join();
        cells.set(key, [...cells.get(key) ?? [], item]);
      }
      for (const cell of cells.values()) {
        const part = roundArea(clip(cover(cell), area));
        if (part.width < area.width || part.height < area.height) parts.push({ area: part });
      }
    }
    split();
    return { takeInstead: parts.slice(0, partLimit), ...(parts.length > partLimit ? { takeInsteadCount: parts.length } : {}) };
  }
}

function isWorkspaceMediaPath(path: string) {
  const normalized = path.replaceAll("\\", "/").trim();
  return Boolean(normalized) && !/^[a-z][a-z0-9+.-]*:/i.test(normalized) && !normalized.startsWith("/") && !normalized.split("/").includes("..");
}

/** 按原图比例计算节点图片输出尺寸，不放大原图；原图尺寸无效时报错。 */
export function planNodeImageSize(originalWidth: number, originalHeight: number, size: NodeImageRequest["size"]) {
  if (!Number.isFinite(originalWidth) || !Number.isFinite(originalHeight) || originalWidth <= 0 || originalHeight <= 0) {
    throw new Error("媒体尺寸无效，无法返回图片");
  }
  const ratio = Math.min(1, nodeImagePixels[size] / Math.max(originalWidth, originalHeight));
  return { width: Math.max(1, Math.round(originalWidth * ratio)), height: Math.max(1, Math.round(originalHeight * ratio)) };
}

/** 从节点 outputs 提取工作区内的图片或视频路径；优先返回图片，其次返回视频以抽取静帧。 */
export function resolveNodeMedia(node: NodeMediaSource): ResolvedNodeMedia {
  const outputs = node.data?.outputs;
  if (!outputs || typeof outputs !== "object") throw new Error(`节点 ${node.id} 没有可查看的图片或视频`);
  let video: ResolvedNodeMedia | undefined;
  let hasAudio = false;
  for (const [outputKey, entry] of Object.entries(outputs as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { dataType, value } = entry as { dataType?: unknown; value?: unknown };
    if (dataType === "AUDIO") { hasAudio = true; continue; }
    if (dataType !== "IMAGE" && dataType !== "VIDEO") continue;
    if (!value || typeof value !== "object") continue;
    const { url, mimeType } = value as { url?: unknown; mimeType?: unknown };
    if (typeof url !== "string" || !url.trim()) continue;
    if (!isWorkspaceMediaPath(url)) throw new Error(`节点 ${node.id} 的媒体路径不在工作区内，无法读取：${url}`);
    const resolved: ResolvedNodeMedia = {
      kind: dataType === "IMAGE" ? "image" : "video",
      outputKey,
      path: url.replaceAll("\\", "/"),
      mimeType: typeof mimeType === "string" && mimeType.trim() ? mimeType : undefined,
    };
    if (resolved.kind === "image") return resolved;
    if (!video) video = resolved;
  }
  if (video) return video;
  if (hasAudio) throw new Error(`节点 ${node.id} 是音频节点，没有可查看的图片`);
  throw new Error(`节点 ${node.id} 没有可查看的图片或视频`);
}

import type { XYPosition } from "@vue-flow/core";
import { overlaps, type Rect } from "./layoutCheck";
import { getNodeElements } from "./previewSettle";
import { planNodeImageSize, resolveNodeMedia, type NodeImageRequest, type NodeMediaSource, type planScreenshot } from "./screenshotPlan";

type Problem = { nodeId: string; label: string; reason: string };
type LoadState = { unsettledIds: Set<string>; pending: { id: string; label: string; position: XYPosition }[] };

/** 仅供操作或选择时出现、不属于画面内容的元素；视频和内嵌页面另行处理。 */
const excluded = ".floatingSlot, .nodeActions, .resizeCorner, .nodeStar:not(.starred), .vue-flow__nodesselection, .vue-flow__selection, .vue-flow__connection, video, iframe";
const videoStyles = ["position", "inset", "display", "width", "height", "margin", "border-radius", "background-color", "object-fit", "object-position", "opacity", "transform", "z-index", "grid-area", "flex"];
const videoMark = "data-screenshot-video";
const problemLimit = 20;
const placeholder = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#808080"/></svg>')}`;

function loadImage(src: string, signal: AbortSignal, errorMessage = "画布画面生成失败，请重试或改截较小的区域") {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(errorMessage));
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    image.src = src;
  });
}

function loadVideoFrame(src: string, signal: AbortSignal, errorMessage: string) {
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let settled = false;
    const timer = setTimeout(() => fail(new Error(errorMessage)), 8000);
    const cleanup = () => {
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      signal.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      video.pause();
      video.removeAttribute("src");
      video.load();
      reject(error);
    };
    const onAbort = () => fail(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    video.onloadeddata = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(video);
    };
    video.onerror = () => fail(new Error(errorMessage));
    video.src = src;
    video.load();
  });
}

function createSurface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("浏览器无法创建截图画布");
  return { canvas, context };
}

/** 按显示大小重绘已载入的画面；无需重新读取文件，也避免把原图塞进截图。跨域内容会抛出异常。 */
function drawPicture(source: CanvasImageSource, width: number, height: number, displayed: { width: number; height: number }) {
  const ratio = Math.min(1, Math.max(displayed.width / width, displayed.height / height));
  const { canvas, context } = createSurface(width * ratio, height * ratio);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return { width: canvas.width, url: canvas.toDataURL("image/webp", 0.9) };
}

function isEmpty(source: CanvasImageSource) {
  const { canvas, context } = createSurface(64, 64);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return !context.getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0);
}

function getBackground(element: Element | null): string {
  for (; element; element = element.parentElement) {
    const color = getComputedStyle(element).backgroundColor;
    if (color && color !== "transparent" && !/[,/] ?0\)$/.test(color)) return color;
  }
  return "#ffffff";
}

/** 让出主线程；后台标签页的定时器会被大幅延后，因此使用消息通道。 */
function yieldToPage() {
  return new Promise<void>(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
}

/** 截图库用于取默认样式的 iframe 载入途中没有 body，此时继续克隆会报错；载入完成后不会再变化。 */
async function waitForStyleFrame(signal: AbortSignal) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[id^="__SANDBOX__"]');
  const startedAt = performance.now();
  while (frame && !(frame.contentDocument?.URL === "about:srcdoc" && frame.contentDocument.body) && performance.now() - startedAt < 2000) {
    await yieldToPage();
    signal.throwIfAborted();
  }
}

/** 把画布指定区域画成图片，不移动用户的视图，也不改变选择。未能画出的内容列入 incomplete。 */
export async function captureCanvas(root: HTMLElement | null, plan: ReturnType<typeof planScreenshot>, { unsettledIds, pending }: LoadState, signal: AbortSignal) {
  const { area, scale, width, height, readable, nodeIds, visible, takeInstead, takeInsteadCount } = plan;
  const pane = root?.querySelector<HTMLElement>(".vue-flow__transformationpane");
  if (!root || !pane || !root.getClientRects().length || getComputedStyle(pane).visibility === "hidden") {
    throw new Error("画布当前没有显示，无法截图；请在 Toonflow 中打开这张画布后重试");
  }
  const problems: Problem[] = pending
    .filter(({ position: { x, y } }) => x < area.x + area.width && x >= area.x && y < area.y + area.height && y >= area.y)
    .map(({ id, label }) => ({ nodeId: id, label, reason: "节点组件尚未加载" }));
  const pictures = new Map<string, { width: number; url: string }>();
  const videos: { parent: Element; url: string; style: string }[] = [];
  const elements = getNodeElements(pane);
  const isShown = (element: HTMLElement) => element.offsetWidth > 0 && element.offsetHeight > 0 && element.checkVisibility() && !element.closest(".floatingSlot");
  const getSize = (element: HTMLElement) => ({ width: element.offsetWidth * scale, height: element.offsetHeight * scale });

  for (const { id, label } of visible) {
    const element = elements.get(id);
    const report = (reason: string) => {
      if (!problems.some(item => item.nodeId === id && item.reason === reason)) problems.push({ nodeId: id, label, reason });
    };
    if (!element) { report("节点组件尚未加载"); continue; }
    if (element.querySelector(".nodeDocumentPlaceholder")) report("节点已在文档中打开，画布上只留占位");
    if (unsettledIds.has(id)) report("图片或视频仍在加载");
    for (const image of element.querySelectorAll("img")) {
      const src = image.currentSrc || image.src;
      if (!src || !isShown(image)) continue;
      if (!image.naturalWidth) { pictures.set(src, { width: 0, url: placeholder }); report("图片未能加载"); continue; }
      try {
        const picture = drawPicture(image, image.naturalWidth, image.naturalHeight, getSize(image));
        if (picture.width >= (pictures.get(src)?.width ?? 0)) pictures.set(src, picture);
      } catch {
        pictures.set(src, { width: 0, url: placeholder });
        report("图片来自其他网站，浏览器不允许读取");
      }
    }
    for (const video of element.querySelectorAll("video")) {
      if (!isShown(video)) continue;
      try {
        let picture: { url: string } | undefined;
        if (video.readyState >= 2 && video.videoWidth) picture = drawPicture(video, video.videoWidth, video.videoHeight, getSize(video));
        else if (video.poster) {
          const poster = await loadImage(video.poster, AbortSignal.any([signal, AbortSignal.timeout(3000)]));
          picture = drawPicture(poster, poster.naturalWidth, poster.naturalHeight, getSize(video));
        }
        if (!picture) { report("视频画面未加载"); continue; }
        const style = getComputedStyle(video);
        videos.push({ parent: video.parentElement!, url: picture.url, style: videoStyles.map(name => `${name}:${style.getPropertyValue(name)}`).join(";") });
      } catch {
        signal.throwIfAborted();
        report("视频画面无法读取");
      }
    }
    for (const canvas of element.querySelectorAll("canvas")) {
      if (!isShown(canvas) || !canvas.width || !canvas.height) continue;
      try { if (isEmpty(canvas)) report("三维或绘图画面可能未画出"); } catch { report("绘图画面无法读取"); }
    }
    if ([...element.querySelectorAll("iframe")].some(isShown)) report("内嵌页面无法画出");
    await yieldToPage();
    signal.throwIfAborted();
  }

  const nodeIdSet = new Set(nodeIds);
  const isEdgeShown = (edge: Element) => {
    const path = edge.querySelector<SVGPathElement>(".vue-flow__edge-path");
    return !!path && overlaps(path.getBBox() as Rect, area, 8, 8);
  };
  const { domToForeignObjectSvg } = await import("modern-screenshot");
  let yieldedAt = 0;
  let svg: SVGElement;
  try {
    const marks = new Map(videos.map(({ parent }, index) => [parent, `${index}`]));
    marks.forEach((mark, parent) => parent.setAttribute(videoMark, mark));
    svg = await domToForeignObjectSvg(pane, {
      width, height, font: false, timeout: 2000,
      style: { transform: `translate(${-area.x * scale}px, ${-area.y * scale}px) scale(${scale})`, transformOrigin: "0 0", willChange: "auto" },
      filter(node) {
        if (!(node instanceof Element)) return true;
        if (node.matches(excluded)) return false;
        if (node.matches(".vue-flow__node")) return nodeIdSet.has((node as HTMLElement).dataset.id!);
        if (node.matches(".vue-flow__edge")) return isEdgeShown(node);
        return !(node instanceof HTMLElement) || node.checkVisibility();
      },
      fetchFn: async url => pictures.get(url)?.url ?? false,
      async onCloneEachNode() {
        signal.throwIfAborted();
        if (yieldedAt && performance.now() - yieldedAt < 50) return;
        if (yieldedAt) await yieldToPage();
        else await waitForStyleFrame(signal);
        yieldedAt = performance.now();
      },
      onCloneNode(cloned) {
        for (const [parent, mark] of marks) {
          const target = (cloned as Element).querySelector(`[${videoMark}="${mark}"]`);
          target?.prepend(...videos.filter(video => video.parent === parent).map(({ url, style }) => {
            const image = document.createElement("img");
            image.src = url;
            image.style.cssText = style;
            return image;
          }));
        }
      },
    });
  } finally {
    videos.forEach(({ parent }) => parent.removeAttribute(videoMark));
  }
  signal.throwIfAborted();
  // 控制字符和不成对的代理字符会使 SVG 无法解析。
  const markup = new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\v\f\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "");
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`, signal);
  const { canvas, context } = createSurface(width, height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (isEmpty(canvas)) throw new Error("截图结果为空白，未返回图片；请在 Toonflow 中打开这张画布后重试，或改用 layout 数据检查");
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = getBackground(root);
  context.fillRect(0, 0, canvas.width, canvas.height);
  const [, data] = canvas.toDataURL("image/jpeg", 0.88).split(",");
  if (!data) throw new Error("浏览器无法导出截图");
  return {
    data, mimeType: "image/jpeg", area, scale: Math.round(scale * 100) / 100, width: canvas.width, height: canvas.height, nodeCount: visible.length,
    ...(readable ? {} : { readable: false, takeInstead, ...(takeInsteadCount ? { takeInsteadCount } : {}) }),
    ...(problems.length ? { incomplete: problems.slice(0, problemLimit) } : {}),
    ...(problems.length > problemLimit ? { incompleteCount: problems.length } : {}),
  };
}

function getNodeLabel(node: NodeMediaSource) {
  const label = typeof node.data?.label === "string" ? node.data.label : typeof node.label === "string" ? node.label : node.id;
  return label.slice(0, 200);
}

/** 读取指定节点的原始图片或视频首帧并在浏览器内存中缩放编码，不写入任何文件。 */
export async function captureNodeImages(
  nodes: NodeMediaSource[],
  request: NodeImageRequest,
  readFile: (path: string, signal: AbortSignal) => Promise<ArrayBuffer>,
  signal: AbortSignal,
) {
  const targets = nodes.map(node => ({ node, media: resolveNodeMedia(node) }));
  const quality = request.size === "large" ? 0.9 : 0.85;
  const results: {
    nodeId: string;
    label: string;
    type: string;
    kind: "image" | "video";
    path: string;
    width: number;
    height: number;
    originalWidth: number;
    originalHeight: number;
    data: string;
    mimeType: "image/jpeg";
  }[] = [];

  for (const { node, media } of targets) {
    signal.throwIfAborted();
    let content: ArrayBuffer;
    try {
      content = await readFile(media.path, signal);
    } catch (error) {
      signal.throwIfAborted();
      const detail = error instanceof Error && error.message ? `（${error.message}）` : "";
      throw new Error(`节点 ${node.id} 的媒体文件不存在或无法读取：${media.path}${detail}`);
    }
    signal.throwIfAborted();
    if (!content.byteLength) throw new Error(`节点 ${node.id} 的媒体文件为空：${media.path}`);

    const blob = new Blob([content], media.mimeType ? { type: media.mimeType } : undefined);
    const url = URL.createObjectURL(blob);
    let video: HTMLVideoElement | undefined;
    try {
      let source: CanvasImageSource;
      let originalWidth: number;
      let originalHeight: number;
      if (media.kind === "image") {
        const image = await loadImage(url, signal, `节点 ${node.id} 的图片无法解码或已损坏：${media.path}`);
        originalWidth = image.naturalWidth;
        originalHeight = image.naturalHeight;
        source = image;
      } else {
        video = await loadVideoFrame(url, signal, `节点 ${node.id} 的视频无法提取预览帧：${media.path}`);
        originalWidth = video.videoWidth;
        originalHeight = video.videoHeight;
        source = video;
      }
      const { width, height } = planNodeImageSize(originalWidth, originalHeight, request.size);
      const { canvas, context } = createSurface(width, height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      if (isEmpty(canvas)) throw new Error(`节点 ${node.id} 的图片为空白，未返回图片：${media.path}`);
      if (media.kind === "image") {
        context.globalCompositeOperation = "destination-over";
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      const [, data] = canvas.toDataURL("image/jpeg", quality).split(",");
      if (!data) throw new Error(`节点 ${node.id} 的图片编码失败：${media.path}`);
      results.push({
        nodeId: node.id,
        label: getNodeLabel(node),
        type: node.type ?? "",
        kind: media.kind,
        path: media.path,
        width: canvas.width,
        height: canvas.height,
        originalWidth,
        originalHeight,
        data,
        mimeType: "image/jpeg",
      });
    } finally {
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      URL.revokeObjectURL(url);
    }
    if (targets.length > 1) await yieldToPage();
  }
  return results;
}

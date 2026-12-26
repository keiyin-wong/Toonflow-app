import { nextTick } from "vue";
import type { GraphNode } from "@vue-flow/core";
import { revealNodePreviews } from "@toonflow/nodes-scaffold/useNodePreviewReady";
import { nodeMediaPaths } from "./nodeMedia";

const timeout = 6000;
/** 等待过仍未载入的节点（如文件已丢失）保持当前尺寸，后续不再重复等待。 */
const abandoned = new WeakSet<Element>();

export function getNodeElements(root: ParentNode) {
  return new Map([...root.querySelectorAll<HTMLElement>(".vue-flow__node")].map(element => [element.dataset.id!, element]));
}

function isSettled(element: Element, node: GraphNode) {
  if (element.querySelector(".nodeDocumentPlaceholder")) return true;
  const images = [...element.querySelectorAll("img")];
  const videos = [...element.querySelectorAll("video")];
  images.forEach(image => { if (image.loading === "lazy") image.loading = "eager"; });
  if (images.some(image => !image.complete)) return false;
  if (videos.some(video => video.currentSrc && !video.error && video.readyState < (video.preload === "metadata" ? 1 : 2))) return false;
  // 预览组件先读取文件再插入媒体元素，此时节点尺寸还会变化。
  return !!(images.length || videos.length || element.querySelector("canvas") || !nodeMediaPaths(node.data.outputs).size);
}

/** 载入节点预览并等待图片和视频就绪；返回超时仍未就绪的节点 ID。 */
export async function settleNodePreviews(root: HTMLElement | null, nodes: GraphNode[], signal: AbortSignal) {
  if (!root || !nodes.length) return new Set<string>();
  const elements = getNodeElements(root);
  const pending = new Map(nodes.flatMap(node => {
    const element = elements.get(node.id);
    return element && !abandoned.has(element) ? [[node, element] as const] : [];
  }));
  revealNodePreviews(pending.values());
  await nextTick();
  await new Promise<void>(resolve => {
    const update = () => {
      for (const [node, element] of pending) if (isSettled(element, node)) pending.delete(node);
      if (!pending.size || signal.aborted) finish();
    };
    // ACT: 后台标签页会把连续定时器降到每分钟一次，因此监听变化，只用一个定时器兜底。
    const observer = new MutationObserver(update);
    const events = ["load", "error", "loadeddata", "loadedmetadata"];
    const timer = setTimeout(finish, timeout);
    function finish() {
      clearTimeout(timer);
      observer.disconnect();
      events.forEach(name => root!.removeEventListener(name, update, true));
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish);
    events.forEach(name => root.addEventListener(name, update, true));
    pending.forEach(element => observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] }));
    update();
  });
  signal.throwIfAborted();
  pending.forEach(element => abandoned.add(element));
  // 节点在媒体载入事件中更新尺寸，等待其渲染完成。
  await nextTick();
  await nextTick();
  return new Set([...pending.keys()].map(node => node.id));
}

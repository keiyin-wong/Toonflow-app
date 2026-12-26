import { groupColors } from "@toonflow/tool-canvas/runtime";
import type { GraphNode, XYPosition } from "@vue-flow/core";
import { getAncestors } from "./selectionNodes";

export type Rect = XYPosition & { width: number; height: number };
type LayoutOptions = {
  /** 节点组件仍在加载，当前尺寸只是占位。 */
  isLoading?(node: GraphNode): boolean;
  /** 移动节点时使用的网格吸附。 */
  snap?(position: XYPosition): XYPosition;
};

const tolerance = 1;
const gap = { x: 40, y: 64 };
const clearance = { x: 24, y: 40 };
const warningLimit = 10;

export function overlaps(a: Rect, b: Rect, x = -tolerance, y = -tolerance) {
  return a.x < b.x + b.width + x && b.x < a.x + a.width + x && a.y < b.y + b.height + y && b.y < a.y + a.height + y;
}

function contains(outer: Rect, inner: Rect, padding = -tolerance) {
  return inner.x >= outer.x + padding && inner.y >= outer.y + padding
    && inner.x + inner.width <= outer.x + outer.width - padding && inner.y + inner.height <= outer.y + outer.height - padding;
}

export function merge(a: Rect, b: Rect) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export function getLabel(node: GraphNode) {
  const label = node.data?.label ?? node.label;
  return (typeof label === "string" && label ? label : node.id).slice(0, 60);
}

function getGroupColor(node: GraphNode) {
  const style = typeof node.style === "function" ? node.style(node) : node.style;
  const value = style?.["--groupColor" as keyof typeof style];
  return value === undefined ? undefined : Object.entries(groupColors).find(([, color]) => color === value)?.[0] ?? String(value);
}

/** 按调用时的节点位置和尺寸生成布局快照；全部使用画布坐标比较，返回的 position 与 moveNodes 一致。 */
export function createLayout(nodes: GraphNode[], { isLoading, snap = position => position }: LayoutOptions = {}) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const ancestors = new Map(nodes.map(node => [node.id, getAncestors(node, byId)]));
  const parentIds = new Map([...ancestors].map(([id, items]) => [id, new Set(items.map(item => item.id))]));
  const boxes = new Map<string, Rect>();
  for (const node of nodes) {
    const { width, height } = node.dimensions;
    if (!(width > 0) || !(height > 0) || isLoading?.(node)) continue;
    boxes.set(node.id, { ...getCanvasPosition(node), width, height });
  }

  function getCanvasPosition(node: GraphNode) {
    return ancestors.get(node.id)!.reduce((point, parent) => ({ x: point.x + parent.position.x, y: point.y + parent.position.y }), { ...node.position });
  }

  function isRelated(a: string, b: string) {
    return a === b || parentIds.get(a)!.has(b) || parentIds.get(b)!.has(a);
  }

  function describe(id: string) {
    const node = byId.get(id)!;
    const box = boxes.get(id);
    const round = ({ x, y }: XYPosition) => ({ x: Math.round(x), y: Math.round(y) });
    const color = node.type === "canvasGroup" ? getGroupColor(node) : undefined;
    return {
      position: round(node.position),
      ...(node.parentNode ? { canvasPosition: round(getCanvasPosition(node)) } : {}),
      size: box ? { width: Math.round(box.width), height: Math.round(box.height) } : null,
      ...(color ? { color } : {}),
    };
  }

  /** 检查指定节点；没有问题时返回空对象。尺寸未就绪的节点不参与判断，只列入 layoutPending。 */
  function check(ids: Iterable<string>) {
    const targets = [...new Set(ids)].flatMap(id => byId.get(id) ?? []).filter(node => !node.hidden)
      .sort((a, b) => ancestors.get(a.id)!.length - ancestors.get(b.id)!.length);
    const pending = targets.filter(node => !boxes.has(node.id)).map(node => node.id);
    const checked = targets.filter(node => boxes.has(node.id));
    const order = new Map(checked.map((node, index) => [node.id, index]));
    const visible = nodes.filter(node => !node.hidden && boxes.has(node.id));
    const hits = (a: string, b: string) => !isRelated(a, b) && overlaps(boxes.get(a)!, boxes.get(b)!);
    // 重叠只报告最外层：压在分组上时不再逐个列出组内节点。
    const hasOuterHit = (node: GraphNode, other: string, checkedOnly: boolean) => ancestors.get(node.id)!
      .some(parent => !parent.hidden && boxes.has(parent.id) && (!checkedOnly || order.has(parent.id)) && hits(parent.id, other));
    const problems = checked.flatMap(node => {
      const box = boxes.get(node.id)!;
      const parent = byId.get(node.parentNode ?? "");
      const parentBox = parent?.type === "canvasGroup" && !parent.hidden ? boxes.get(parent.id) : undefined;
      const others = visible.filter(other => {
        if (!hits(node.id, other.id) || hasOuterHit(other, node.id, false) || hasOuterHit(node, other.id, !order.has(other.id))) return false;
        if (!order.has(other.id)) return true;
        // 两者都在检查范围时只报告一次，优先移动普通节点，其次移动后面的节点。
        const isGroup = node.type === "canvasGroup";
        return isGroup === (other.type === "canvasGroup") ? order.get(node.id)! > order.get(other.id)! : !isGroup;
      });
      const outside = !!parentBox && !contains(parentBox, box);
      return others.length || outside ? [{ node, others, outside, parentBox }] : [];
    });

    // 依次给出建议位置，后面的建议避开前面已建议的位置。
    const shifts = new Map<string, XYPosition>();
    const getRect = (node: GraphNode) => [node, ...ancestors.get(node.id)!].reduce((rect, item) => {
      const shift = shifts.get(item.id);
      return shift ? { ...rect, x: rect.x + shift.x, y: rect.y + shift.y } : rect;
    }, boxes.get(node.id)!);
    const warnings = problems.slice(0, warningLimit).map(({ node, others, outside, parentBox }) => {
      const suggestion = node.draggable === false ? undefined : suggest(node, parentBox && byId.get(node.parentNode!), visible, getRect);
      const moved = suggestion && (Math.abs(suggestion.position.x - node.position.x) > tolerance || Math.abs(suggestion.position.y - node.position.y) > tolerance);
      if (moved) shifts.set(node.id, { x: suggestion.position.x - node.position.x, y: suggestion.position.y - node.position.y });
      return {
        nodeId: node.id,
        label: getLabel(node),
        ...(others.length ? { overlaps: others.slice(0, 3).map(other => ({ nodeId: other.id, label: getLabel(other) })) } : {}),
        ...(others.length > 3 ? { overlapCount: others.length } : {}),
        ...(outside ? { outsideGroup: { nodeId: node.parentNode, label: getLabel(byId.get(node.parentNode!)!) } } : {}),
        ...(moved ? { suggestedPosition: suggestion.position } : {}),
        // 组内没有空位时，移动后重新加入同一分组，分组会贴合内容并扩大。
        ...(suggestion?.extendsGroup ? { thenGroupNodes: { action: "group", groupId: node.parentNode, nodeIds: [node.id] } } : {}),
      };
    });
    return {
      ...(warnings.length ? { layoutWarnings: warnings } : {}),
      ...(problems.length > warnings.length ? { layoutWarningCount: problems.length } : {}),
      ...(pending.length ? { layoutPending: pending.slice(0, 20) } : {}),
    };
  }

  function suggest(node: GraphNode, group: GraphNode | undefined, visible: GraphNode[], getRect: (node: GraphNode) => Rect) {
    const rect = getRect(node);
    const origin = { x: rect.x - node.position.x, y: rect.y - node.position.y };
    const obstacles = visible.filter(other => !isRelated(node.id, other.id)).map(other => ({ id: other.id, rect: getRect(other) }));
    const bounds = group && getRect(group);
    // 扩大分组时只避开分组以外、原本没有重叠的节点。
    const outsiders = group && bounds ? obstacles.filter(item => !isRelated(group.id, item.id) && !overlaps(item.rect, bounds)) : [];
    const distance = (point: XYPosition) => Math.hypot(point.x - rect.x, point.y - rect.y);
    const place = (point: XYPosition) => {
      const position = snap({ x: Math.round(point.x - origin.x), y: Math.round(point.y - origin.y) });
      return { position, rect: { ...rect, x: position.x + origin.x, y: position.y + origin.y } };
    };
    const isFree = (target: Rect) => !obstacles.some(item => overlaps(target, item.rect, clearance.x, clearance.y));
    // ACT: 只用最近的 40 个障碍生成对齐位置，都放不下时退到全部内容右侧。
    const nearby = obstacles.map(item => item.rect).sort((a, b) => getDistance(a, rect) - getDistance(b, rect)).slice(0, 40);
    const xs = new Set([rect.x, ...nearby.flatMap(item => [item.x, item.x - rect.width - gap.x, item.x + item.width + gap.x])]);
    const ys = new Set([rect.y, ...nearby.flatMap(item => [item.y, item.y - rect.height - gap.y, item.y + item.height + gap.y])]);
    if (bounds) {
      xs.add(bounds.x + 24).add(bounds.x + bounds.width - rect.width - 24);
      ys.add(bounds.y + 40).add(bounds.y + bounds.height - rect.height - 24);
    }
    // 距离相差不大时，优先与附近节点同列、同行。
    const columns = new Set(nearby.map(item => item.x));
    const rows = new Set(nearby.map(item => item.y));
    const score = (point: XYPosition) => distance(point) + (columns.has(point.x) ? 0 : 40) + (rows.has(point.y) ? 0 : 40);
    const candidates = [...xs].flatMap(x => [...ys].map(y => ({ x, y, score: score({ x, y }) }))).sort((a, b) => a.score - b.score);
    const find = (accept: (target: Rect) => boolean) => {
      for (const candidate of candidates) {
        const result = place(candidate);
        if (accept(result.rect) && isFree(result.rect)) return result;
      }
    };
    const inside = bounds && find(target => contains(bounds, target, 8));
    if (inside) return { position: inside.position };
    const extended = (target: Rect) => bounds ? merge(bounds, { x: target.x - 24, y: target.y - 40, width: target.width + 48, height: target.height + 64 }) : target;
    const result = find(target => !outsiders.some(item => overlaps(extended(target), item.rect)))
      ?? place({ x: Math.max(...[rect, ...obstacles.map(item => item.rect)].map(item => item.x + item.width)) + gap.x, y: rect.y });
    return { position: result.position, extendsGroup: !!bounds };
  }

  function getDistance(a: Rect, b: Rect) {
    return Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2);
  }

  /** 可见且尺寸已知的节点，按画布坐标给出范围。 */
  function getItems() {
    return nodes.filter(node => !node.hidden && boxes.has(node.id)).map(node => ({
      id: node.id, label: getLabel(node), parentId: node.parentNode, isGroup: node.type === "canvasGroup", rect: boxes.get(node.id)!,
    }));
  }

  /** 可见但尺寸未知的节点，仅有画布坐标位置。 */
  function getPending() {
    return nodes.filter(node => !node.hidden && !boxes.has(node.id)).map(node => ({ id: node.id, label: getLabel(node), position: getCanvasPosition(node) }));
  }

  return { describe, check, getItems, getPending };
}

import { groupColors, type GroupColor } from "@toonflow/tool-canvas/runtime";
import { getRectOfNodes, type GraphNode, type Node, type useVueFlow } from "@vue-flow/core";
import { fitGroupBounds, getAncestors, getParentFields, getSelectionRoots, getSelectionTree } from "./selectionNodes";

type Flow = ReturnType<typeof useVueFlow>;

/** 分组背景颜色保存在节点样式中，工具栏与画布工具写入相同的值。 */
export function getGroupColorStyle(color: string, opacity = 25) {
  return { "--groupColor": color, "--groupOpacity": `${opacity}%` };
}

export function setGroupColor(flow: Flow, group: GraphNode, color: string, opacity?: number) {
  const style = typeof group.style === "function" ? group.style(group) : group.style;
  flow.updateNode(group.id, { style: { ...style, ...getGroupColorStyle(color, opacity) } });
}

function getParentGroups(node: GraphNode, nodes: GraphNode[]) {
  return new Set(getAncestors(node, new Map(nodes.map(item => [item.id, item]))).filter(item => item.type === "canvasGroup"));
}

export function groupSelection(flow: Flow, selection: GraphNode[], label = "分组", color?: GroupColor) {
  const roots = getSelectionRoots(selection, flow.getNodes.value);
  if (!roots.length) return [];
  const rootIds = new Set(roots.map(node => node.id));
  const bounds = getRectOfNodes(roots);
  const parentNode = roots.every(node => node.parentNode === roots[0]!.parentNode) ? roots[0]!.parentNode : undefined;
  const position = { x: bounds.x - 24, y: bounds.y - 40 };
  const dimensions = { width: Math.round(bounds.width + 48), height: Math.round(bounds.height + 64) };
  const id = crypto.randomUUID();
  const group: Node = {
    id,
    type: "canvasGroup",
    ...getParentFields(position, parentNode, flow.findNode(parentNode)?.computedPosition),
    style: { width: `${dimensions.width}px`, height: `${dimensions.height}px`, ...(color ? getGroupColorStyle(groupColors[color]) : {}) },
    connectable: false,
    data: { label },
  };
  const nodes: Node[] = flow.getNodes.value.map(node => rootIds.has(node.id)
    ? { ...node, ...getParentFields(node.computedPosition, id, position) } : node);
  nodes.splice(nodes.findIndex(node => rootIds.has(node.id)), 0, group);
  flow.setNodes(nodes);
  // 立即贴合外层分组，避免新分组测量后再调整，使一次打组产生两步撤销。
  const created = flow.findNode(id)!;
  created.dimensions = dimensions;
  fitGroupBounds(flow.getNodes.value, getParentGroups(created, flow.getNodes.value));
  return [id];
}

export function ungroupSelection(flow: Flow, selection: GraphNode[]) {
  const groups = new Map(selection.filter(node => node.type === "canvasGroup").map(node => [node.id, node]));
  const promoted: string[] = [];
  for (const node of flow.getNodes.value) {
    if (!node.parentNode || !groups.has(node.parentNode) || groups.has(node.id)) continue;
    const visited = new Set<string>();
    let parentNode: string | undefined = node.parentNode;
    while (parentNode && groups.has(parentNode) && !visited.has(parentNode)) {
      visited.add(parentNode);
      parentNode = groups.get(parentNode)!.parentNode;
    }
    if (parentNode && visited.has(parentNode)) parentNode = undefined;
    flow.updateNode(node.id, getParentFields(node.computedPosition, parentNode, flow.findNode(parentNode)?.computedPosition));
    promoted.push(node.id);
  }
  flow.removeNodes([...groups.keys()], true, false);
  return [...selection.filter(node => !groups.has(node.id)).map(node => node.id), ...promoted];
}

/** 将节点移入 target，省略则移到画布顶层；节点位置不变，相关分组重新贴合内容，与拖入、拖出分组一致。 */
function moveSelection(flow: Flow, roots: GraphNode[], target?: GraphNode) {
  const nodes = flow.getNodes.value;
  const affected = new Set<GraphNode>();
  const collect = (node: GraphNode) => getParentGroups(node, nodes).forEach(item => affected.add(item));
  for (const node of roots) {
    collect(node);
    Object.assign(node, getParentFields(node.computedPosition, target?.id, target?.computedPosition));
    collect(node);
  }
  fitGroupBounds(nodes, affected);
  nodes.splice(0, nodes.length, ...getSelectionTree(nodes, nodes));
}

/** 供画布工具按 ID 打组、解组；全部校验通过后才修改画布。 */
export function changeGroup(flow: Flow, action: "group" | "ungroup", selection: GraphNode[], group?: GraphNode, label?: string, color?: GroupColor) {
  if (group && group.type !== "canvasGroup") throw new Error(`节点不是分组：${group.id}`);
  if (action === "ungroup" && group && !selection.length) return { groupId: group.id, nodeCount: ungroupSelection(flow, [group]).length };
  const byId = new Map(flow.getNodes.value.map(node => [node.id, node]));
  const groupIds = new Set(group && [group, ...getAncestors(group, byId)].map(node => node.id));
  for (const node of selection) {
    if (action === "ungroup") {
      if (node.parentNode !== group?.id) throw new Error(`节点不在分组 ${group?.id} 中：${node.id}`);
      continue;
    }
    if (node.hidden || node.selectable === false) throw new Error(`节点不允许分组：${node.id}`);
    if (groupIds.has(node.id)) throw new Error(`不能将分组放入自身或其子分组：${node.id}`);
    if (!node.dimensions.width || !node.dimensions.height) throw new Error(`节点 ${node.id} 尚未完成尺寸测量，请等待节点显示后重试`);
  }
  const roots = getSelectionRoots(selection, flow.getNodes.value);
  if (!group) return { groupId: groupSelection(flow, roots, label, color)[0], nodeCount: roots.length };
  if (color) setGroupColor(flow, group, groupColors[color]);
  if (roots.length) moveSelection(flow, roots, action === "group" ? group : byId.get(group.parentNode ?? ""));
  return { groupId: group.id, nodeCount: roots.length };
}

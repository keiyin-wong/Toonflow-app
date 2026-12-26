import { inject, nextTick, watch, type Ref } from "vue";
import { useVueFlow, type XYPosition } from "@vue-flow/core";
import { useNodeEvent, useNodeToolsContext, validateConnection } from "@toonflow/nodes-scaffold/runtime";
import { canvasSchemas, isNodeToolAllowed, type CanvasContext, type CanvasToolCall } from "@toonflow/tool-canvas/runtime";
import { asrRequestSchema } from "@toonflow/tools-scaffold/runtime";
import { getNodeCallTimeout, getNodeWait } from "@toonflow/tools-scaffold/nodeWait";
import { pluginDevelopmentSchema, type PluginInstallPreview, type PluginUploadDraft } from "@toonflow/server/pluginDevelopment";
import { isBrowserAudioAsrSupported, transcribeBrowserAudio } from "@toonflow/asr";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import http from "@/lib/http";
import { confirmPluginInstall } from "@/lib/pluginInstallConfirmation";
import { openPluginUploadKey } from "@/components/settings/panels/pluginMarket/marketUpload";
import { useWorkspaceStore } from "@/stores/workspace";
import { agentNodeToolPermissions } from "@/stores/settings";
import { claimAction, claimNode, nodeEditor } from "@/lib/share/session";
import { arrangeCanvas } from "./arrangeCanvas";
import { changeGroup } from "./groupSelection";
import { canvasEdgeSummary, canvasNodeSummary, createCanvasQueries, isCanvasRead, readsLayout } from "./canvasQueries";
import { captureCanvas, captureNodeImages } from "./canvasCapture";
import { createLayout, overlaps, type Rect } from "./layoutCheck";
import { settleNodePreviews } from "./previewSettle";
import { planScreenshot, type NodeImageRequest, type ScreenshotRequest } from "./screenshotPlan";
import { getAncestors } from "./selectionNodes";

export function useCanvasTools(options: {
  availableNodes: Ref<{ type: string; label: string }[]>;
  isNodeLoading(type: string): boolean;
  flushSave(): Promise<void>;
  batchHistory(action: () => Promise<void>): Promise<void>;
  reloadPlugin(type: "node" | "tool", name: string): Promise<void>;
  menu(): {
    getCanvases(signal?: AbortSignal): Promise<{ id: string; name: string }[]>;
    peekCanvases(): { id: string; name: string }[];
    addCanvas(name?: string, signal?: AbortSignal): Promise<string>;
    switchCanvas(canvasId: string, signal?: AbortSignal): Promise<void>;
    renameCanvas(canvasId: string, name: string, signal?: AbortSignal): Promise<void>;
  };
  getCanvasBinding(): { id: string; signal: AbortSignal };
  resolveCanvasContext?(id: string): CanvasContext | undefined;
}) {
  const flow = useVueFlow();
  const workspaceStore = useWorkspaceStore();
  const openPluginUpload = inject(openPluginUploadKey)!;
  const getNodeTools = useNodeToolsContext();
  let nodeRevision = 0;
  let edgeRevision = 0;
  let pendingLayoutIds = new Set<string>();
  // 只跟踪列表结构，不深读节点 data；批量更新合并到同一 tick。
  watch(flow.nodes, () => nodeRevision++, { deep: 1 });
  watch(flow.edges, () => edgeRevision++, { deep: 1 });
  const readCanvas = createCanvasQueries({
    nodes: () => flow.nodes.value,
    edges: () => flow.edges.value,
    findNode: flow.findNode,
    viewport: () => flow.viewport.value,
    selectedCount: () => flow.getSelectedNodes.value.length,
    nodeRevision: () => nodeRevision,
    edgeRevision: () => edgeRevision,
    canvases: signal => options.menu().getCanvases(signal),
    nodeTypes: () => options.availableNodes.value,
    nodeTools: getNodeTools,
    nodeToolPermissions: () => agentNodeToolPermissions.value,
    layout: () => readLayout(pendingLayoutIds),
  });

  function findNode(nodeId: string) {
    const node = flow.findNode(nodeId);
    if (!node) throw new Error(`节点不存在：${nodeId}`);
    return node;
  }

  /** 共享项目里别人正在编辑、生成这个节点时 Agent 不改，直接告诉它原因。 */
  function assertNodeFree(nodeId: string) {
    const editor = nodeEditor(nodeId);
    if (editor) throw new Error(`${editor.name} ${claimAction(editor)}节点 ${nodeId}，等对方完成后再修改；可以先改别的节点`);
  }

  function nodeInfo(nodeId: string) {
    const node = findNode(nodeId);
    return { node: { ...canvasNodeSummary(node), position: { x: node.position.x, y: node.position.y } } };
  }

  function nodePosition(position: XYPosition) {
    if (!flow.snapToGrid.value) return position;
    const [x, y] = flow.snapGrid.value;
    return { x: Math.round(position.x / x) * x, y: Math.round(position.y / y) * y };
  }

  /** pendingIds 为预览尚未载入、当前尺寸只是占位的节点。 */
  function readLayout(pendingIds?: Set<string>) {
    return createLayout(flow.getNodes.value, { isLoading: node => options.isNodeLoading(node.type) || !!pendingIds?.has(node.id), snap: nodePosition });
  }

  /** 按浏览器中的实际大小刷新尺寸；远离视口的节点先载入预览，后台标签页的自动测量也可能延后。 */
  async function measureNodes(nodeIds: string[], signal: AbortSignal) {
    await nextTick();
    const pendingIds = await settleNodePreviews(flow.vueFlowRef.value, nodeIds.flatMap(id => flow.findNode(id) ?? []), signal);
    flow.updateNodeInternals(nodeIds);
    await nextTick();
    signal.throwIfAborted();
    return pendingIds;
  }

  /** 只载入指定范围及附近的节点，避免每次移动都载入整张画布的预览。 */
  async function measureNear(isTarget: (id: string) => boolean, signal: AbortSignal, area?: Rect) {
    // 先测量目标自身，再按实际大小查找附近节点；整体平移的分组连同组内节点一起处理。
    const targets = flow.getNodes.value.filter(node => isTarget(node.id)).map(node => node.id);
    const pendingIds = await measureNodes(targets, signal);
    const items = readLayout().getItems();
    const rects = area ? [area] : items.filter(item => isTarget(item.id)).map(item => item.rect);
    const nearby = items.filter(item => !isTarget(item.id) && rects.some(rect => overlaps(item.rect, rect, 1000, 1000))).map(item => item.id);
    for (const id of await measureNodes(nearby, signal)) pendingIds.add(id);
    return pendingIds;
  }

  async function takeScreenshot(request: ScreenshotRequest, signal: AbortSignal) {
    const { groupId, nodeIds, area } = request;
    if (groupId !== undefined && findNode(groupId).type !== "canvasGroup") throw new Error(`节点不是分组：${groupId}`);
    nodeIds?.forEach(findNode);
    const nodes = new Map(flow.getNodes.value.map(node => [node.id, node]));
    const targets = new Set(groupId === undefined ? nodeIds : [groupId]);
    const isTarget = (id: string) => targets.has(id) || getAncestors(nodes.get(id)!, nodes).some(node => targets.has(node.id));
    const unsettledIds = area || targets.size
      ? await measureNear(isTarget, signal, area)
      : await measureNodes([...nodes.keys()], signal);
    const layout = readLayout();
    return captureCanvas(flow.vueFlowRef.value, planScreenshot(layout.getItems(), request), { unsettledIds, pending: layout.getPending() }, signal);
  }

  async function readNodeImages(nodeIds: string[], request: NodeImageRequest, signal: AbortSignal) {
    const directory = workspaceStore.project?.directory;
    if (!directory) throw new Error("请先选择工作目录");
    const files = useWorkspaceFiles(directory);
    return captureNodeImages(nodeIds.map(findNode), request, (path, callSignal) => files.read(path, callSignal), signal);
  }

  return { createCanvasContext, getNodeRevision: () => nodeRevision };

  function createCanvasContext(id: string, canvasSignal: AbortSignal, workspaceSignal: AbortSignal): CanvasContext {
    let redirected: CanvasContext | undefined;
    return {
      get id() { return redirected?.id ?? options.getCanvasBinding().id; },
      // 函数定义通过 getNodeTools 按需发现，初始化消息不携带节点清单。
      tools: [],
      getNodeLabel(nodeId) {
        if (redirected) return redirected.getNodeLabel?.(nodeId);
        const node = flow.findNode(nodeId);
        const label = node?.data.label ?? node?.label;
        return typeof label === "string" && label.trim() ? label : undefined;
      },
      async call(request, signal) {
        if (redirected) return redirected.call(request, signal);
        const changesCanvas = request.name === "addCanvas" || request.name === "switchCanvas" || request.name === "renameCanvas";
        // ACT: 转写按音频时长运行，复用 ASR 的停滞与收尾超时，不套用画布操作的总时限。
        const callSignal = AbortSignal.any([workspaceSignal, ...(changesCanvas ? [] : [canvasSignal]), ...(request.name === "transcribeAudio" ? [] : [AbortSignal.timeout(request.name === "developPlugin" ? 360000 : getNodeCallTimeout(request.name, request.args))]), ...(signal ? [signal] : [])]);
        let cancel = () => {};
        try {
          canvasSignal.throwIfAborted();
          id = options.getCanvasBinding().id;
          callSignal.throwIfAborted();
          return await Promise.race([
            Promise.resolve().then(async () => {
              canvasSignal.throwIfAborted();
              let result = await execute(request, callSignal, id);
              callSignal.throwIfAborted();
              if (changesCanvas) {
                const nextContext = options.resolveCanvasContext?.(String(result));
                if (nextContext) {
                  redirected = nextContext;
                  return nextContext.call({ name: "getCanvas", args: {} }, callSignal);
                }
                const binding = options.getCanvasBinding();
                if (binding.id !== result) throw Object.assign(new Error("画布已再次切换，请重新发送消息"), { code: "CANVAS_UNAVAILABLE" });
                id = binding.id;
                canvasSignal = binding.signal;
                canvasSignal.throwIfAborted();
                result = await execute({ name: "getCanvas", args: {} }, callSignal, id);
              }
              if (!isCanvasRead(request.name) && !["selectNodes", "transcribeAudio", "developPlugin"].includes(request.name)) await options.flushSave();
              callSignal.throwIfAborted();
              canvasSignal.throwIfAborted();
              return result;
            }),
            new Promise<never>((_resolve, reject) => {
              cancel = () => reject(callSignal.reason);
              callSignal.addEventListener("abort", cancel, { once: true });
            }),
          ]);
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          if (canvasSignal.aborted || workspaceSignal.aborted || callSignal.aborted) {
            throw Object.assign(new Error(error instanceof Error ? error.message : "画布已不可用，请重新发送消息"), { code: "CANVAS_UNAVAILABLE" });
          }
          throw error;
        } finally {
          callSignal.removeEventListener("abort", cancel);
        }
      },
      };
  }

  async function execute(request: CanvasToolCall, signal: AbortSignal, canvasId: string): Promise<unknown> {
    signal.throwIfAborted();
    if (!canvasId && !["getCanvas", "addCanvas", "switchCanvas", "developPlugin"].includes(request.name)) throw new Error("请先选择画布");
    if (isCanvasRead(request.name)) {
      await nextTick();
      signal.throwIfAborted();
      if (request.name === "getCanvas") {
        const { canvasId: targetId, screenshot } = canvasSchemas.getCanvas.parse(request.args);
        if (screenshot) {
          if (targetId !== undefined && targetId !== canvasId) throw new Error("目标画布已切换，请重新查询画布");
          return { canvasId, screenshot: await takeScreenshot(screenshot, signal) };
        }
      }
      if (request.name === "getCanvasNodes") {
        const { canvasId: targetId, nodeIds, image } = canvasSchemas.getCanvasNodes.parse(request.args);
        if (image) {
          if (targetId !== undefined && targetId !== canvasId) throw new Error("目标画布已切换，请重新查询画布");
          return { canvasId, images: await readNodeImages(nodeIds, image, signal) };
        }
      }
      if (readsLayout(request)) pendingLayoutIds = await measureNodes(flow.getNodes.value.map(node => node.id), signal);
      return readCanvas(request, canvasId, signal);
    }
    switch (request.name) {
      case "developPlugin": {
        const args = pluginDevelopmentSchema.parse(request.args);
        const directory = workspaceStore.project?.directory;
        if (!directory) throw new Error("请先选择工作目录");
        const develop = <T>(action: typeof args.action | "previewInstall" = args.action, installDigest?: string) =>
          http<T>({ method: "POST", url: "/api/plugins/develop", data: { directory, ...args, action, installDigest }, signal, timeout: 360000 });
        if (args.action === "upload") return openPluginUpload(() => develop<PluginUploadDraft>(), signal);
        if (args.action !== "install") return develop();
        const preview = await develop<PluginInstallPreview>("previewInstall");
        if (!preview || (preview.type !== "node" && preview.type !== "tool") || !preview.fileName || !/^[a-f0-9]{64}$/.test(preview.digest)) throw new Error("安装接口未返回有效的插件名称");
        const allowed = await confirmPluginInstall({ type: preview.type, name: preview.fileName, source: `${directory}/${args.path}` }, signal);
        signal.throwIfAborted();
        if (!allowed) return { installed: false, status: "declined" };
        const result = await develop<Record<string, unknown>>("install", preview.digest);
        try {
          signal.throwIfAborted();
          const { type, name } = result;
          if ((type !== "node" && type !== "tool") || typeof name !== "string" || !/^[a-z][a-zA-Z0-9]*$/.test(name)) {
            throw new Error("安装接口未返回有效的插件名称");
          }
          await options.reloadPlugin(type, name);
          return { ...result, installed: true, refreshed: true, ...(type === "tool" ? { nextTurn: true } : {}) };
        } catch (error) {
          return { ...result, installed: true, refreshed: false, refreshError: error instanceof Error ? error.message : String(error) };
        }
      }
      case "transcribeAudio": {
        const { path, lang } = asrRequestSchema.parse(request.args);
        if (!isBrowserAudioAsrSupported()) throw new Error("当前浏览器或 WebView 不支持音频文件语音识别");
        const directory = workspaceStore.project?.directory;
        if (!directory) throw new Error("请先选择工作目录");
        const content = await useWorkspaceFiles(directory).read(path);
        signal.throwIfAborted();
        if (!content.byteLength || content.byteLength > 100 * 1024 * 1024) throw new Error("音频不能为空且不能超过 100 MB");
        const url = URL.createObjectURL(new Blob([content]));
        try {
          return await transcribeBrowserAudio(url, { lang, signal });
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      case "addCanvas": {
        const { name } = canvasSchemas.addCanvas.parse(request.args);
        return options.menu().addCanvas(name, signal);
      }
      case "switchCanvas": {
        const { canvasId: targetId } = canvasSchemas.switchCanvas.parse(request.args);
        await options.menu().switchCanvas(targetId, signal);
        return targetId;
      }
      case "renameCanvas": {
        const { canvasId: targetId = canvasId, name } = canvasSchemas.renameCanvas.parse(request.args);
        const nextName = name.trim();
        const renamedId = options.menu().peekCanvases().find(canvas => canvas.id === targetId)?.name === nextName
          ? targetId : `${targetId.slice(0, targetId.lastIndexOf("/") + 1)}${nextName}.json`;
        await options.menu().renameCanvas(targetId, nextName, signal);
        return targetId === canvasId ? renamedId : canvasId;
      }
      case "addNode": {
        const args = canvasSchemas.addNode.parse(request.args);
        const type = options.availableNodes.value.find(node => node.type === args.type);
        if (!type) throw new Error("节点类型未启用或尚未加载，请先查询 getCanvas");
        const id = crypto.randomUUID();
        flow.addNodes({ id, type: type.type, position: nodePosition(args.position), data: { label: args.label ?? type.label } });
        const pendingIds = await measureNear(nodeId => nodeId === id, signal);
        return { ...nodeInfo(id), ...readLayout(pendingIds).check([id]) };
      }
      case "deleteNodes": {
        const { nodeIds } = canvasSchemas.deleteNodes.parse(request.args);
        const idSet = new Set(nodeIds);
        const nodes = nodeIds.map(findNode);
        nodeIds.forEach(assertNodeFree);
        nodes.forEach(node => {
          if (node.deletable === false) throw new Error(`节点不允许删除：${node.id}`);
          if (flow.getNodes.value.some(item => item.parentNode === node.id && !idSet.has(item.id))) {
            throw new Error(`请先删除此节点的子节点：${node.id}`);
          }
          if (flow.getConnectedEdges(node.id).some(edge => edge.deletable === false)) throw new Error(`节点存在不可删除的连接：${node.id}`);
        });
        for (const node of nodes) {
          await useNodeEvent(node.id, flow).emit("delete");
          signal.throwIfAborted();
          if (flow.findNode(node.id) !== node) throw new Error("节点已被替换，请重新查询画布");
        }
        const edgeIds = flow.getEdges.value.filter(edge => idSet.has(edge.source) || idSet.has(edge.target)).map(edge => edge.id);
        flow.removeNodes(nodeIds, true);
        await nextTick();
        return { nodeIds, removedEdgeIds: edgeIds.slice(0, 100), removedEdgeCount: edgeIds.length, truncated: edgeIds.length > 100 };
      }
      case "moveNodes": {
        const { moves } = canvasSchemas.moveNodes.parse(request.args);
        moves.forEach(move => { if (findNode(move.nodeId).draggable === false) throw new Error(`节点不允许移动：${move.nodeId}`); });
        moves.forEach(move => flow.updateNode(move.nodeId, { position: nodePosition(move.position) }));
        const movedIds = moves.map(move => move.nodeId);
        const pendingIds = await measureNear(id => movedIds.includes(id), signal);
        return { nodes: movedIds.map(nodeInfo), ...readLayout(pendingIds).check(movedIds) };
      }
      case "renameNodes": {
        const { renames } = canvasSchemas.renameNodes.parse(request.args);
        renames.forEach(rename => { findNode(rename.nodeId); assertNodeFree(rename.nodeId); });
        renames.forEach(rename => flow.updateNodeData(rename.nodeId, { label: rename.label }));
        await nextTick();
        return { nodes: renames.map(rename => nodeInfo(rename.nodeId)) };
      }
      case "connectNodes": {
        const { connections } = canvasSchemas.connectNodes.parse(request.args);
        const edges = [...flow.getEdges.value];
        const entries = connections.map(connection => {
          const sourceNode = findNode(connection.source);
          const targetNode = findNode(connection.target);
          if (!flow.nodesConnectable.value || sourceNode.connectable === false || targetNode.connectable === false) {
            throw new Error(`节点不允许连接：${connection.source} -> ${connection.target}`);
          }
          const existing = edges.find(edge => edge.source === connection.source && edge.target === connection.target
            && edge.sourceHandle === connection.sourceHandle && edge.targetHandle === connection.targetHandle);
          if (existing) return { id: existing.id, connection, isNew: false };
          if (!validateConnection(connection, { sourceNode, targetNode, nodes: flow.getNodes.value, edges })) {
            throw new Error(`连接无效：${connection.source} -> ${connection.target}，请检查端口方向、数据类型以及目标节点的连接规则`);
          }
          const id = crypto.randomUUID();
          // ACT: 候选边只参与本批校验，全部通过后再一次提交画布。
          edges.push({
            ...connection, id, type: "default", selected: false, data: {}, events: {}, sourceNode, targetNode,
            sourceX: sourceNode.computedPosition.x, sourceY: sourceNode.computedPosition.y,
            targetX: targetNode.computedPosition.x, targetY: targetNode.computedPosition.y,
          });
          return { id, connection, isNew: true };
        });
        flow.addEdges(entries.filter(entry => entry.isNew).map(entry => ({ id: entry.id, ...entry.connection })));
        await nextTick();
        return { edges: entries.map(entry => canvasEdgeSummary(flow.findEdge(entry.id)!)) };
      }
      case "deleteEdges": {
        const { edgeIds } = canvasSchemas.deleteEdges.parse(request.args);
        edgeIds.forEach(edgeId => {
          const edge = flow.findEdge(edgeId);
          if (!edge) throw new Error(`连线不存在：${edgeId}`);
          if (edge.deletable === false) throw new Error(`连线不允许删除：${edgeId}`);
        });
        const nodeIds = [...new Set(edgeIds.flatMap(id => {
          const edge = flow.findEdge(id)!;
          return [edge.source, edge.target];
        }))];
        flow.removeEdges(edgeIds);
        await nextTick();
        return { edgeIds, nodes: nodeIds.map(id => nodeInfo(id)) };
      }
      case "selectNodes": {
        const { nodeIds } = canvasSchemas.selectNodes.parse(request.args);
        const nodes = nodeIds.map(findNode);
        if (nodes.some(node => node.selectable === false)) throw new Error("节点不允许选择");
        flow.removeSelectedElements();
        flow.addSelectedNodes(nodes);
        await nextTick();
        const selected = flow.getSelectedNodes.value;
        return { selectedNodeIds: selected.slice(0, 100).map(node => node.id), selectedCount: selected.length, truncated: selected.length > 100 };
      }
      case "groupNodes": {
        const { action, groupId, nodeIds = [], label, color } = canvasSchemas.groupNodes.parse(request.args);
        nodeIds.forEach(findNode);
        await measureNodes(nodeIds, signal);
        let result: ReturnType<typeof changeGroup> | undefined;
        await options.batchHistory(async () => {
          result = changeGroup(flow, action, nodeIds.map(findNode), groupId === undefined ? undefined : findNode(groupId), label, color);
        });
        // 只改颜色或解散分组不改变位置；其余情况连同尺寸随之变化的外层分组一起检查。
        const group = nodeIds.length ? flow.findNode(result?.groupId) : undefined;
        if (!group) return result;
        const parents = getAncestors(group, new Map(flow.getNodes.value.map(node => [node.id, node])));
        const changedIds = [...nodeIds, group.id, ...parents.map(node => node.id)];
        const pendingIds = await measureNear(id => changedIds.includes(id), signal);
        return { ...result, ...readLayout(pendingIds).check(changedIds) };
      }
      case "arrangeCanvas": {
        canvasSchemas.arrangeCanvas.parse(request.args);
        const { arrangedNodeIds, viewport } = await arrangeCanvas(flow, signal);
        return { arrangedNodeIds: arrangedNodeIds.slice(0, 100), arrangedCount: arrangedNodeIds.length, truncated: arrangedNodeIds.length > 100, viewport };
      }
      case "fitCanvas": {
        const { nodeIds } = canvasSchemas.fitCanvas.parse(request.args);
        nodeIds?.forEach(findNode);
        await nextTick();
        signal.throwIfAborted();
        flow.updateNodeInternals(nodeIds ?? flow.getNodes.value.map(node => node.id));
        const fitted = await flow.fitView({ nodes: nodeIds, padding: 0.2, duration: 0 });
        signal.throwIfAborted();
        return { fitted, nodeIds: nodeIds?.slice(0, 100), nodeCount: nodeIds?.length ?? flow.nodes.value.length, truncated: (nodeIds?.length ?? 0) > 100, viewport: { ...flow.viewport.value } };
      }
      case "nodeTools": {
        const args = canvasSchemas.nodeTools.parse(request.args);
        if (!isNodeToolAllowed(args.name, agentNodeToolPermissions.value)) throw new Error(`Agent 已禁止调用节点函数 ${args.name}，请在顶部节点工具控制中调整权限`);
        assertNodeFree(args.nodeId);
        // 等待生成只读取状态，不显示正在修改，也不阻止别人操作。
        if (getNodeWait(args.name, args.args) !== undefined) return getNodeTools().call(args, signal);
        // 调用期间别人那边显示「X 的 Agent 正在修改」，不能同时改这个节点。
        const release = claimNode(args.nodeId, { label: "Agent", kind: "agent", idle: false });
        try { return await getNodeTools().call(args, signal); } finally { release(); }
      }
      default: throw new Error(`未知画布操作：${request.name}`);
    }
  }
}

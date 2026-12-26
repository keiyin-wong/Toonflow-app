import { afterEach, describe, expect, test } from "bun:test";
import { effectScope, nextTick, type EffectScope } from "vue";
import { useVueFlow, type GraphNode, type Node } from "@vue-flow/core";
import { canvasSchemas, groupColors } from "@toonflow/tool-canvas/runtime";
import { createCanvasQueries } from "../src/pages/workspace/panels/canvas/canvasQueries";
import { changeGroup } from "../src/pages/workspace/panels/canvas/groupSelection";
import { createLayout } from "../src/pages/workspace/panels/canvas/layoutCheck";
import { useCanvasHistory } from "../src/pages/workspace/panels/canvas/useCanvasHistory";

const scopes: EffectScope[] = [];
afterEach(() => scopes.splice(0).forEach(scope => scope.stop()));

type Item = [id: string, x: number, y: number, width?: number, height?: number, parentNode?: string];

function createCanvas(items: Item[]) {
  const scope = effectScope();
  scopes.push(scope);
  return scope.run(() => {
    const flow = useVueFlow(crypto.randomUUID());
    flow.setNodes(items.map(([id, x, y, , , parentNode]): Node => ({
      id, type: id.startsWith("group") ? "canvasGroup" : "text", position: { x, y }, parentNode, data: { label: `名称 ${id}` },
    })));
    for (const [id, , , width = 200, height = 100] of items) flow.findNode(id)!.dimensions = { width, height };
    const history = useCanvasHistory(flow, () => "canvas.json");
    // 页面渲染节点时才会更新 computedPosition，测试中按父子关系补上。
    const syncPositions = () => flow.getNodes.value.forEach(node => {
      const { position, canvasPosition } = createLayout(flow.getNodes.value).describe(node.id);
      node.computedPosition = { ...node.computedPosition, ...(canvasPosition ?? position) };
    });
    const group = (...args: Parameters<typeof changeGroup> extends [unknown, ...infer Rest] ? Rest : never) => {
      let result: ReturnType<typeof changeGroup> | undefined;
      return history.batch(async () => { syncPositions(); result = changeGroup(flow, ...args); }).then(() => result!);
    };
    const layout = (options?: Parameters<typeof createLayout>[1]) => createLayout(flow.getNodes.value, options);
    const pick = (...ids: string[]) => ids.map(id => flow.findNode(id)!) as GraphNode[];
    return { flow, history, group, layout, pick };
  })!;
}

const getStyle = (node?: GraphNode) => node?.style as Record<string, string> | undefined;
const row: Item[] = [["a", 0, 0], ["b", 300, 0], ["c", 600, 0]];

describe("分组颜色", () => {
  test("新建时设置，写入与工具栏相同的值，撤销为一步", async () => {
    const { flow, history, group, layout, pick } = createCanvas(row);
    const { groupId } = await group("group", pick("a", "b"), undefined, "场景一", "green");
    expect(getStyle(flow.findNode(groupId))).toMatchObject({ "--groupColor": "#2acb70", "--groupOpacity": "25%", width: "548px", height: "164px" });
    expect(layout().describe(groupId!).color).toBe("green");
    await history.undo();
    expect(flow.findNode(groupId)).toBeUndefined();
    expect(flow.findNode("a")).toMatchObject({ position: { x: 0, y: 0 } });
    expect(history.canUndo.value).toBe(false);
  });

  test("修改已有分组的颜色，撤销恢复原色", async () => {
    const { flow, history, group, pick } = createCanvas(row);
    const { groupId } = await group("group", pick("a", "b"), undefined, undefined, "green");
    const before = { ...getStyle(flow.findNode(groupId)) };
    await group("group", [], flow.findNode(groupId), undefined, "blue");
    expect(getStyle(flow.findNode(groupId))).toEqual({ ...before, "--groupColor": groupColors.blue });
    expect(pick("a", "b").every(node => node.parentNode === groupId)).toBe(true);
    await history.undo();
    expect(getStyle(flow.findNode(groupId))).toEqual(before);
    await history.undo();
    expect(flow.findNode(groupId)).toBeUndefined();
  });

  test("拒绝未知颜色并列出可用颜色", () => {
    const result = canvasSchemas.groupNodes.safeParse({ action: "group", nodeIds: ["a"], color: "teal" });
    expect(result.success).toBe(false);
    for (const name of Object.keys(groupColors)) expect(result.error!.issues[0]!.message).toContain(name);
    expect(canvasSchemas.groupNodes.safeParse({ action: "group", groupId: "g", color: "red" }).success).toBe(true);
    expect(canvasSchemas.groupNodes.safeParse({ action: "group", groupId: "g" }).success).toBe(false);
    expect(canvasSchemas.groupNodes.safeParse({ action: "ungroup", groupId: "g", color: "red" }).success).toBe(false);
  });
});

describe("读取布局", () => {
  const items: Item[] = [["group1", 1000, 500, 600, 300], ["a", 24, 40, 200, 100, "group1"], ["group2", 300, 40, 260, 200, "group1"], ["b", 20, 30, 100, 80, "group2"], ["c", 0, 0]];
  function createReader(canvas: ReturnType<typeof createCanvas>, options?: Parameters<typeof createLayout>[1]) {
    const { flow } = canvas;
    const read = createCanvasQueries({
      nodes: () => flow.nodes.value, edges: () => [], findNode: flow.findNode, viewport: () => ({ x: 0, y: 0, zoom: 1 }),
      selectedCount: () => 0, nodeRevision: () => 0, edgeRevision: () => 0, canvases: async () => [], nodeTypes: () => [],
      nodeTools: () => { throw new Error("不应读取节点函数"); }, nodeToolPermissions: () => { throw new Error("不应读取权限"); },
      layout: () => canvas.layout(options),
    });
    return (name: "findCanvasNodes" | "getCanvasNodes", args: Record<string, unknown>) =>
      read({ name, args }, "canvas.json", new AbortController().signal) as Promise<Record<string, any>>;
  }

  test("分组内外的位置、画布坐标和尺寸", async () => {
    const read = createReader(createCanvas(items));
    const result = await read("findCanvasNodes", { layout: true });
    const byId = Object.fromEntries(result.nodes.map((node: { id: string }) => [node.id, node]));
    expect(byId.c).toEqual({ id: "c", type: "text", label: "名称 c", position: { x: 0, y: 0 }, size: { width: 200, height: 100 } });
    expect(byId.a).toMatchObject({ groupId: "group1", position: { x: 24, y: 40 }, canvasPosition: { x: 1024, y: 540 } });
    expect(byId.b).toMatchObject({ groupId: "group2", position: { x: 20, y: 30 }, canvasPosition: { x: 1320, y: 570 }, size: { width: 100, height: 80 } });
    expect(result).not.toHaveProperty("layoutWarnings");
    expect(result).not.toHaveProperty("layoutPending");
  });

  test("按分组读取包含嵌套节点，按 ID 读取使用 layout 字段，默认读取不带布局", async () => {
    const canvas = createCanvas(items);
    const read = createReader(canvas);
    const ids = async (groupId: string) => (await read("findCanvasNodes", { groupId, layout: true })).nodes.map((node: { id: string }) => node.id).sort();
    expect(await ids("group1")).toEqual(["a", "b", "group1", "group2"]);
    expect(await ids("group2")).toEqual(["b", "group2"]);
    expect(read("findCanvasNodes", { groupId: "a" })).rejects.toThrow("节点不是分组");
    expect((await read("getCanvasNodes", { nodeIds: ["a"], fields: ["layout"] })).nodes[0].layout).toEqual({
      position: { x: 24, y: 40 }, canvasPosition: { x: 1024, y: 540 }, size: { width: 200, height: 100 },
    });
    expect((await read("findCanvasNodes", {})).nodes[0]).not.toHaveProperty("size");
  });

  test("读取时报告重叠", async () => {
    const read = createReader(createCanvas([["a", 0, 0], ["b", 100, 50]]));
    const { layoutWarnings } = await read("findCanvasNodes", { layout: true });
    expect(layoutWarnings).toHaveLength(1);
    expect(layoutWarnings[0]).toMatchObject({ nodeId: "b", overlaps: [{ nodeId: "a", label: "名称 a" }] });
  });
});

describe("位置检查", () => {
  /** 按建议移动后不应再有任何问题。 */
  function applySuggestions(canvas: ReturnType<typeof createCanvas>, warnings: { nodeId: string; suggestedPosition?: { x: number; y: number } }[] = []) {
    for (const { nodeId, suggestedPosition } of warnings) if (suggestedPosition) canvas.flow.updateNode(nodeId, { position: suggestedPosition });
  }

  test("组内节点、相邻节点和边缘相接都不算重叠", () => {
    const { layout } = createCanvas([["group1", 0, 0, 500, 200], ["a", 24, 40, 200, 100, "group1"], ["b", 264, 40, 200, 100, "group1"], ["c", 500, 0], ["d", 900, 0]]);
    expect(layout().check(["group1", "a", "b", "c", "d"])).toEqual({});
  });

  test("重叠时点名对方并给出可用的空位", () => {
    const canvas = createCanvas([...row, ["d", 310, 20]]);
    const { layoutWarnings } = canvas.layout().check(["d"]);
    expect(layoutWarnings).toHaveLength(1);
    expect(layoutWarnings![0]).toMatchObject({ nodeId: "d", overlaps: [{ nodeId: "b", label: "名称 b" }] });
    applySuggestions(canvas, layoutWarnings);
    expect(canvas.layout().check(["a", "b", "c", "d"])).toEqual({});
  });

  test("距离相差不大时，建议位置与附近节点对齐", () => {
    const { layout } = createCanvas([["a", 0, 0], ["b", 255, 200], ["d", 10, 10]]);
    expect(layout().check(["d"]).layoutWarnings![0]).toMatchObject({ suggestedPosition: { x: 0, y: 200 } });
  });

  test("一次放错多个节点时，建议位置互不冲突", () => {
    const canvas = createCanvas([["a", 0, 0], ["b", 10, 10], ["c", 20, 20], ["d", 30, 30]]);
    applySuggestions(canvas, canvas.layout().check(["b", "c", "d"]).layoutWarnings);
    expect(canvas.layout().check(["a", "b", "c", "d"])).toEqual({});
  });

  test("压在其他分组上只报告分组，不逐个列出组内节点", () => {
    const { layout } = createCanvas([["group1", 0, 0, 500, 200], ["a", 24, 40, 200, 100, "group1"], ["d", 30, 50]]);
    for (const ids of [["d"], ["group1", "a", "d"]]) {
      const { layoutWarnings } = layout().check(ids);
      expect(layoutWarnings).toHaveLength(1);
      expect(layoutWarnings![0]).toMatchObject({ nodeId: "d", overlaps: [{ nodeId: "group1" }] });
      expect(layoutWarnings![0]!.overlaps).toHaveLength(1);
    }
  });

  test("超出分组时给出组内空位，坐标相对分组", () => {
    const canvas = createCanvas([["group1", 1000, 1000, 800, 200], ["a", 24, 40, 200, 100, "group1"], ["b", 700, 150, 200, 100, "group1"]]);
    const { layoutWarnings } = canvas.layout().check(["b"]);
    expect(layoutWarnings).toHaveLength(1);
    expect(layoutWarnings![0]).toMatchObject({ nodeId: "b", outsideGroup: { nodeId: "group1", label: "名称 group1" } });
    expect(layoutWarnings![0]).not.toHaveProperty("overlaps");
    expect(layoutWarnings![0]).not.toHaveProperty("thenGroupNodes");
    applySuggestions(canvas, layoutWarnings);
    expect(canvas.layout().check(["group1", "a", "b"])).toEqual({});
  });

  test("组内没有空位时，按提示移动并重新加入分组后分组扩大", async () => {
    const canvas = createCanvas([["group1", 0, 0, 248, 164], ["a", 24, 40, 200, 100, "group1"], ["b", 40, 60, 200, 100, "group1"], ["c", 290, 0]]);
    const [warning] = canvas.layout().check(["b"]).layoutWarnings!;
    expect(warning).toMatchObject({ overlaps: [{ nodeId: "a" }], thenGroupNodes: { action: "group", groupId: "group1", nodeIds: ["b"] } });
    applySuggestions(canvas, [warning!]);
    expect(canvas.layout().check(["b"]).layoutWarnings![0]).not.toHaveProperty("suggestedPosition");
    expect(canvasSchemas.groupNodes.safeParse(warning!.thenGroupNodes).success).toBe(true);
    await canvas.group("group", canvas.pick("b"), canvas.flow.findNode("group1"));
    expect(canvas.layout().check(["group1", "a", "b", "c"])).toEqual({});
    const { width, height } = canvas.flow.findNode("group1")!.dimensions;
    expect([width, height].every(Number.isInteger)).toBe(true);
  });

  test("分组扩大后压到旁边的节点会报告", async () => {
    const canvas = createCanvas([["group1", 0, 0, 248, 164], ["a", 24, 40, 200, 100, "group1"], ["b", 700, 40], ["c", 400, 40]]);
    await canvas.group("group", canvas.pick("b"), canvas.flow.findNode("group1"));
    expect(canvas.layout().check(["b", "group1"]).layoutWarnings![0]).toMatchObject({ nodeId: "group1", overlaps: [{ nodeId: "c" }] });
  });

  test("尺寸未就绪的节点只列为待检查，不报告结果", () => {
    const { layout } = createCanvas([["a", 0, 0], ["b", 0, 0, 0, 0], ["c", 10, 10]]);
    expect(layout().check(["b"])).toEqual({ layoutPending: ["b"] });
    expect(layout().describe("b").size).toBeNull();
    // 节点组件加载期间的占位尺寸同样不可用。
    expect(layout({ isLoading: node => node.id === "c" }).check(["a", "c"])).toEqual({ layoutPending: ["c"] });
  });

  test("开启网格吸附时，建议位置落在网格上且仍然可用", () => {
    const canvas = createCanvas([["a", 3, 5, 211, 97], ["b", 50, 50, 187, 103]]);
    const snap = ({ x, y }: { x: number; y: number }) => ({ x: Math.round(x / 16) * 16, y: Math.round(y / 16) * 16 });
    const { layoutWarnings } = canvas.layout({ snap }).check(["b"]);
    const { x, y } = layoutWarnings![0]!.suggestedPosition!;
    expect([x % 16, y % 16].map(Math.abs)).toEqual([0, 0]);
    applySuggestions(canvas, layoutWarnings);
    expect(canvas.layout().check(["a", "b"])).toEqual({});
  });

  test("移动可以撤销", async () => {
    const { flow, history, layout } = createCanvas([...row, ["d", 310, 20]]);
    flow.updateNode("d", { position: layout().check(["d"]).layoutWarnings![0]!.suggestedPosition! });
    await nextTick();
    history.commit();
    await history.undo();
    expect(flow.findNode("d")!.position).toEqual({ x: 310, y: 20 });
  });
});

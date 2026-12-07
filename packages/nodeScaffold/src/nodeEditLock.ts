import { computed, inject } from "vue";
import { useNodeId } from "@vue-flow/core";

/** 共享项目里谁正在用这个节点：edit 编辑、generate 生成、agent 某人的 Agent 在改。 */
export type NodeEditKind = "edit" | "generate" | "agent";
export type NodeEditHolder = { name: string; color: string; kind: NodeEditKind };
export type NodeEditClaimOptions = {
  /** 在线状态里显示的位置，例如「白模场景」。 */
  label?: string;
  kind?: NodeEditKind;
  /** 5 分钟没有改动自动放开并调用 onExpire；生成、Agent 传 false。 */
  idle?: boolean;
  /** 接手别人的编辑，对方随之变为只读。 */
  takeover?: boolean;
  onExpire?: () => void;
};
/**
 * 宿主（画布）提供的节点编辑锁。同一节点同一时间只让一个人编辑，别人只读并实时看到改动。
 * 不是共享项目、旧宿主或单独打开节点时没有这项能力，节点照常编辑。
 */
export type NodeEditLock = {
  holder(nodeId: string): NodeEditHolder | null;
  claim(nodeId: string, options?: NodeEditClaimOptions): () => void;
  /** 立即下载这些文件的服务器版本。 */
  sync(paths: string[]): Promise<void>;
  /** 别人改过的这个文件下载到本机后回调；盯着的文件到达时宿主不再重挂节点。 */
  watchFile(path: string, listener: () => void): () => void;
};

/** 别人在用这个节点时的提示，例如「小美 正在编辑这个节点」。 */
export function nodeEditMessage(holder: NodeEditHolder, suffix = "，完成后再修改") {
  const action = holder.kind === "generate" ? "正在生成" : holder.kind === "agent" ? "的 Agent 正在修改" : "正在编辑";
  return `${holder.name} ${action}这个节点${suffix}`;
}

export function useNodeEditLock(nodeId = useNodeId()) {
  const lock = inject<NodeEditLock | undefined>("nodeEditLock", undefined);
  const holder = computed(() => lock && nodeId ? lock.holder(nodeId) : null);
  return {
    lock: nodeId ? lock : undefined,
    /** 别人正在用这个节点（优先于自己）；没有时为 null。 */
    holder,
    claim: (options?: NodeEditClaimOptions) => lock && nodeId ? lock.claim(nodeId, options) : () => {},
  };
}

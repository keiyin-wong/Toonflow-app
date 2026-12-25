import { computed, inject, onScopeDispose } from "vue";
import { useNodeId } from "@vue-flow/core";

/** preview 打开或关闭节点的全屏预览；editPrompt 打开大提示词编辑器。 */
export type NodeShortcutAction = "preview" | "editPrompt";
export type NodeShortcutTarget = {
  /** 当前能否执行，例如没有图片时返回 false。 */
  available(): boolean;
  /** 界面已打开时返回 true，再按一次用于关闭；不支持按键关闭时省略。 */
  opened?(): boolean;
  toggle(): void;
};
/** 宿主（画布）统一监听按键，只对唯一选中的节点调用。旧宿主没有这项能力时按钮照常使用。 */
export type NodeShortcutContext = {
  /** 当前按键的显示名称，未绑定时为空。 */
  label(action: NodeShortcutAction): string;
  register(nodeId: string, action: NodeShortcutAction, target: NodeShortcutTarget): () => void;
  /** 没有可执行的目标时返回 false。 */
  run(nodeId: string, action: NodeShortcutAction): boolean;
};

export function useNodeShortcut(action: NodeShortcutAction, target: NodeShortcutTarget) {
  const context = inject<NodeShortcutContext | undefined>("nodeShortcuts", undefined);
  const nodeId = useNodeId();
  if (context && nodeId) onScopeDispose(context.register(nodeId, action, target));
  return {
    /** 接在按钮提示后面，例如「（F）」。 */
    hint: computed(() => {
      const label = context?.label(action);
      return label ? `（${label}）` : "";
    }),
    run: () => !!context && !!nodeId && context.run(nodeId, action),
  };
}

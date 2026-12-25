import type { NodeShortcutAction, NodeShortcutContext, NodeShortcutTarget } from "@toonflow/nodes-scaffold/nodeShortcuts";

const textSelector = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='searchbox'], [role='combobox'], [role='slider'], [role='spinbutton']";
const viewerSelector = ".el-image-viewer__wrapper";

export function createNodeShortcuts(label: NodeShortcutContext["label"]) {
  const targets = new Map<string, Set<NodeShortcutTarget>>();
  const getKey = (nodeId: string, action: NodeShortcutAction) => JSON.stringify([nodeId, action]);
  const find = (nodeId: string, action: NodeShortcutAction) => {
    const items = [...targets.get(getKey(nodeId, action)) ?? []];
    return items.find(target => target.opened?.()) ?? items.find(target => target.available());
  };
  const context: NodeShortcutContext = {
    label,
    register(nodeId, action, target) {
      const key = getKey(nodeId, action);
      const items = targets.get(key) ?? new Set();
      targets.set(key, items.add(target));
      return () => {
        items.delete(target);
        if (!items.size && targets.get(key) === items) targets.delete(key);
      };
    },
    run(nodeId, action) {
      const target = find(nodeId, action);
      target?.toggle();
      return !!target;
    },
  };
  return { context, isOpened: (nodeId: string, action: NodeShortcutAction) => !!find(nodeId, action)?.opened?.() };
}

/** 正在输入文字或输入法组字时，单键快捷键一律让给输入。 */
export function isTyping(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229 || !(event.target instanceof Element) || !!event.target.closest(textSelector);
}

/** 是否有弹窗、抽屉、图片预览或全屏画面盖在画布上；allowViewer 忽略节点自己打开的预览。 */
export function hasOpenOverlay(allowViewer = false) {
  if (!allowViewer && document.fullscreenElement) return true;
  const selector = allowViewer ? ".el-overlay" : `.el-overlay, ${viewerSelector}, [aria-modal='true'], dialog[open]`;
  return [...document.querySelectorAll(selector)].some(element => element.getClientRects().length > 0);
}

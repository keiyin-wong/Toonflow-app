<template>
  <nodeSkeleton v-bind="nodeProps" :style="{ width: '440px' }">
    <comparePanel v-bind="panelProps" :shortcutHint="hint" v-on="panelEvents" @fullscreen="openFullscreen" />
  </nodeSkeleton>
  <teleport to="body">
    <section v-if="fullscreen" ref="overlay" class="compareOverlay" role="dialog" aria-modal="true" aria-label="图片对比" tabindex="-1" @keydown.stop="handleKey" @focusout="keepFocus" @wheel.stop.prevent @contextmenu.stop>
      <comparePanel v-bind="panelProps" fullscreen :title="nodeProps.label" v-on="panelEvents" @fullscreen="fullscreen = false" />
    </section>
  </teleport>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, ref, shallowRef, watch } from "vue";
import { useVueFlow } from "@vue-flow/core";
import { ElMessage } from "element-plus";
import { IconSquareHalf } from "@tabler/icons-vue";
import { nodeEditMessage, type NodeEditLock } from "@toonflow/nodes-scaffold/nodeEditLock";
import type { NodeMediaValue } from "@toonflow/nodes-scaffold/values";
import { nodeSkeleton, useNode, useNodeShortcut, type NodeHandle, type NodeInputValue } from "@toonflow/nodes-scaffold/runtime";
import comparePanel, { type CompareMode } from "./components/comparePanel.vue";
import { getCompareItems, getCompareShown, keepShown, pickSide, resolvePair, type CompareChoice, type ComparePair, type CompareSide, type CompareVersions } from "./comparePair";
import { normalizeUrl, useImageVersions } from "./imageVersions";

defineOptions({
  inheritAttrs: false,
  icon: IconSquareHalf,
  handles: [
    { id: "in", type: "target", dataType: "IMAGE", label: "对比图片" },
  ] satisfies NodeHandle[],
});

const { node, nodeProps, nodeEvent } = useNode({ label: "图片对比" });
const { findNode } = useVueFlow();
const nodeData = node.data as typeof node.data & { compareMode?: CompareMode; compareLinked?: boolean; referenceOrder?: Record<string, string[]>; compareVersions?: CompareVersions };
const values = shallowRef<NodeInputValue[]>([]);
const pair = shallowRef<ComparePair>({});
const fullscreen = ref(false);
const overlay = ref<HTMLElement>();
// 记住每一侧原来的图片：断开 A 后 B 不换边，撤销或重新连上时回到原来的一侧。
let remembered: (string | undefined)[] = [];

// ACT: 只有图片生成节点保存历史版本；其他节点的文件夹里是截图、模型等素材，不能当作版本。
const isVersioned = (id: string) => findNode(id)?.type === "remote-imageGenerationNode";
const versions = useImageVersions(() => [...new Map(values.value.filter(item => isVersioned(item.source))
  .map(item => [item.source, { id: item.source, current: (item.value as NodeMediaValue | undefined)?.url }])).values()]);
const items = computed(() => getCompareItems(values.value, id => findNode(id), (id, key) => {
  if (!isVersioned(id)) return { versioned: false, versions: [] };
  // 已选的版本可能在别的目录（节点副本）或已被删除，也要列出来。
  const saved = nodeData.compareVersions;
  const pinned = [saved?.a, saved?.b].filter((url, index): url is string => !!url && nodeData.referenceOrder?.in?.[index] === key);
  return { versioned: true, versions: versions.getVersions(id, pinned), versionStatus: versions.getError(id) || (versions.isLoaded(id) ? undefined : "正在读取历史版本…") };
}));
const panelProps = computed(() => ({ items: items.value, pair: pair.value, mode: nodeData.compareMode === "side" ? "side" as const : "slider" as const, linked: nodeData.compareLinked === true }));
const panelEvents = {
  mode(mode: CompareMode) { nodeData.compareMode = mode; },
  linked(linked: boolean) { nodeData.compareLinked = linked; },
  pick(side: CompareSide, choice: CompareChoice) { savePair(pickSide(pair.value, side, choice)); },
  step: setVersion,
  use: useVersion,
  refresh: versions.refresh,
  swap() { savePair({ a: pair.value.b, b: pair.value.a }); },
};

watch(() => nodeData.referenceOrder?.in, saved => { if (saved) remembered = [...saved]; }, { immediate: true });
watch([items, () => nodeData.referenceOrder?.in, () => nodeData.compareVersions], () => {
  pair.value = resolvePair(items.value, remembered, nodeData.compareVersions ?? {});
  // 自动补上的旧版本不算选择，之后连上第二张图片时让出位置。
  remembered = (["a", "b"] as const).map((side, index) => remembered[index] ?? (pair.value[side]?.version ? undefined : pair.value[side]?.key));
}, { immediate: true });
nodeEvent.on("input:in", inputs => { values.value = inputs; });

function savePair({ a, b }: ComparePair) {
  if (!a || !b) return;
  nodeData.referenceOrder = { ...nodeData.referenceOrder, in: [a.key, b.key] };
  // 版本与 referenceOrder 的两侧对应，复制节点后仍然有效；省略表示跟随当前。
  nodeData.compareVersions = { ...a.version && { a: a.version }, ...b.version && { b: b.version } };
}

/** 只换 B 的版本，A 不动，因此与 A 相同时也不对调。 */
function setVersion(version: string) {
  if (pair.value.b) savePair({ ...pair.value, b: { key: pair.value.b.key, version } });
}
function stepVersion(offset: number) {
  const shown = getCompareShown(items.value, pair.value.b);
  if (!shown?.file) return;
  const url = normalizeUrl(shown.file.url);
  const next = shown.item.versions[shown.item.versions.findIndex(version => version.url === url) + offset];
  if (next) setVersion(next.url);
}

const editLock = inject<NodeEditLock | undefined>("nodeEditLock", undefined);
/** 与来源节点“历史记录”中的“设为当前结果”相同：替换它的输出，不改动文件。 */
function useVersion(side: CompareSide) {
  const shown = getCompareShown(items.value, pair.value[side]);
  const source = shown && findNode(shown.item.source);
  if (!shown?.file || !source?.data.outputs) return;
  const holder = editLock?.holder(source.id);
  if (holder) return void ElMessage.warning(nodeEditMessage(holder));
  if (["submitting", "running"].includes(source.data.mediaTask?.state)) return void ElMessage.warning("来源节点正在生成，完成后再切换版本");
  const { key, sourceHandle, file: former } = shown.item;
  source.data.outputs[sourceHandle] = { dataType: "IMAGE", value: { ...shown.file } };
  savePair(keepShown(pair.value, key, former?.url, normalizeUrl(shown.file.url)));
  ElMessage.success(`已设为“${shown.item.label}”的当前图片`);
}

async function openFullscreen() {
  fullscreen.value = true;
  versions.refresh();
  await nextTick();
  overlay.value?.focus();
}
const { hint } = useNodeShortcut("preview", {
  available: () => items.value.length > 0,
  opened: () => fullscreen.value,
  toggle: () => { if (fullscreen.value) fullscreen.value = false; else void openFullscreen(); },
});

/** 分界线自己处理方向键，不会传到这里。 */
function handleKey(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    fullscreen.value = false;
    return;
  }
  const offset = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!offset || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if ((event.target as Element).closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
  event.preventDefault();
  stepVersion(offset);
}

/** 焦点离开全屏层会让画布快捷键作用到下面的节点，除下拉菜单外都收回来。 */
function keepFocus() {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (!overlay.value?.contains(active) && !active?.closest(".el-popper")) overlay.value?.focus();
  });
}
</script>

<style scoped>
.compareOverlay {
  position: fixed;
  inset: 0;
  z-index: 1900;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  outline: none;
}
</style>

<template>
  <div class="comparePanel" :class="{ fullscreen }">
    <compareStrip v-if="fullscreen && sides.some(({ shown }) => shown && shown.item.versions.length > 1)" :a="sides[0]!.shown" :b="sides[1]!.shown" @pick="emit('step', $event)" />
    <div
      ref="stage"
      class="compareStage nodrag nopan nowheel"
      :class="[layout, { zoomed: layout === 'slider' && view.scale > 1, dragging: !!drag }]"
      @pointerdown.stop="startDrag"
      @pointermove="moveDrag"
      @pointerup="finishDrag"
      @pointercancel="finishDrag"
      @lostpointercapture="finishDrag"
      @mousedown.stop
      @dblclick.stop="resetAt"
      @wheel.stop.prevent="zoomStage">
      <div v-for="{ side, slot, shown } in sides" :key="slot" class="comparePane" :class="`side-${side}`" :style="layout === 'slider' ? { clipPath: side === 'a' ? `inset(0 ${100 - split}% 0 0)` : `inset(0 0 0 ${split}%)` } : undefined">
        <compareLayer v-if="shown" :label="shown.item.label" :file="shown.file" :pinned="!!shown.version" :imageStyle="getImageStyle(layout === 'slider' ? view : sideViews[side])" @size="sizes[slot] = $event" @failed="failed[slot] = $event" />
        <div v-else class="emptyPane">
          <b>{{ side.toUpperCase() }}</b>
          <span>{{ getEmptyText(side) }}</span>
        </div>
      </div>
      <template v-for="{ side, slot, shown } in sides" :key="side">
        <div v-if="shown" class="paneLabel" :class="`side-${side}`">
          <compareSideLabel :side="side" :shown="shown" :items="items" :pair="pair" :size="sizes[slot]" @pick="emit('pick', side, $event)" @refresh="emit('refresh')" />
          <button v-if="canUse(shown)" type="button" class="useVersion" :disabled="failed[slot] || sizes[slot]?.url !== shown.file?.url" title="把这个版本设为来源节点的当前图片" @pointerdown.stop @mousedown.prevent @dblclick.stop @click="emit('use', side)">用这个版本</button>
        </div>
        <button
          v-if="shown && layout === 'side' && !linked"
          type="button"
          class="paneZoom"
          :class="`side-${side}`"
          :disabled="isFitView(sideViews[side])"
          :title="`${side.toUpperCase()} 恢复适应大小（双击图片也可以）`"
          :aria-label="`${side.toUpperCase()} 当前 ${getPercent(sideViews[side])}，恢复适应大小`"
          @pointerdown.stop
          @mousedown.prevent
          @dblclick.stop
          @click="resetSide(side)">
          {{ getPercent(sideViews[side]) }}<icon-zoom-reset v-if="!isFitView(sideViews[side])" :size="13" aria-hidden="true" />
        </button>
      </template>
      <div
        v-if="layout === 'slider'"
        class="compareDivider"
        :style="{ left: `${split}%` }"
        role="slider"
        tabindex="0"
        aria-label="对比分界线"
        aria-orientation="horizontal"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="Math.round(split)"
        @mousedown.prevent
        @keydown="moveDivider">
        <span class="dividerHandle"><icon-arrows-horizontal :size="16" aria-hidden="true" /></span>
      </div>
    </div>
    <div class="compareBar nodrag nopan" @pointerdown.stop @mousedown.stop.prevent @dblclick.stop>
      <strong v-if="fullscreen" class="barTitle">{{ title }}</strong>
      <div class="modeSwitch" role="group" aria-label="对比方式">
        <button v-for="option in modes" :key="option.value" type="button" :class="{ active: mode === option.value }" :aria-pressed="mode === option.value" :title="option.title" @click="emit('mode', option.value)">
          <component :is="option.icon" :size="15" aria-hidden="true" />{{ option.label }}
        </button>
      </div>
      <span class="barSpace" />
      <button v-if="layout === 'side'" type="button" class="barButton linkButton" :class="{ active: linked }" :aria-pressed="linked" aria-label="同步缩放和移动" :title="linked ? '同步：两侧一起缩放和移动。点击改为独立' : '独立：每侧单独缩放和移动。点击改为同步，两侧现有的差距保持不变'" @click="emit('linked', !linked)">
        <component :is="linked ? IconLink : IconUnlink" :size="15" aria-hidden="true" />{{ linked ? "同步" : "独立" }}
      </button>
      <button type="button" class="barButton zoomButton" :disabled="fitted" :title="layout === 'side' ? '两侧都恢复适应大小' : '恢复适应大小（双击画面也可以）'" :aria-label="layout === 'side' ? '两侧都恢复适应大小' : '恢复适应大小'" @click="resetView">{{ zoomLabel }}</button>
      <button type="button" class="barButton" :disabled="!pair.a || !pair.b" title="交换 A 和 B" aria-label="交换 A 和 B" @click="emit('swap')"><icon-switch-horizontal :size="16" aria-hidden="true" /></button>
      <button type="button" class="barButton" :disabled="!fullscreen && !items.length" :title="fullscreen ? '关闭（Esc）' : `全屏对比${shortcutHint ?? ''}`" :aria-label="fullscreen ? '关闭全屏' : '全屏对比'" @click="emit('fullscreen')">
        <component :is="fullscreen ? IconX : IconMaximize" :size="16" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { IconArrowsHorizontal, IconColumns2, IconLink, IconMaximize, IconSwitchHorizontal, IconSquareHalf, IconUnlink, IconX, IconZoomReset } from "@tabler/icons-vue";
import { getCompareShown, isSameChoice, type CompareChoice, type CompareItem, type ComparePair, type CompareShown, type CompareSide } from "../comparePair";
import { fitView, getContentSize, getStageRatio, isFitView, limitView, panView, panViews, zoomView, zoomViews, type CompareSize, type CompareView } from "../compareView";
import { normalizeUrl } from "../imageVersions";
import compareLayer, { type LoadedSize } from "./compareLayer.vue";
import compareSideLabel from "./compareSideLabel.vue";
import compareStrip from "./compareStrip.vue";

export type CompareMode = "slider" | "side";

const props = defineProps<{ items: CompareItem[]; pair: ComparePair; mode: CompareMode; linked: boolean; title?: string; fullscreen?: boolean; shortcutHint?: string }>();
const emit = defineEmits<{ mode: [mode: CompareMode]; linked: [linked: boolean]; pick: [side: CompareSide, choice: CompareChoice]; step: [version: string]; use: [side: CompareSide]; refresh: []; swap: []; fullscreen: [] }>();
const modes = [
  { value: "slider" as const, label: "滑动", title: "两张图叠放，拖动分界线对比", icon: IconSquareHalf },
  { value: "side" as const, label: "并排", title: "左右并排，每侧单独或同步缩放和移动", icon: IconColumns2 },
];
const stage = ref<HTMLElement>();
const split = ref(50);
// 滑动时两张图共用 view；并排时每侧各有一份，同步时一起改动。
const view = ref<CompareView>({ ...fitView });
const sideViews = ref<Record<CompareSide, CompareView>>({ a: { ...fitView }, b: { ...fitView } });
// 每侧占一个画面，对调时画面跟着换边，切换版本时保留画面，两者都不重新读取图片。
const slots = ref<Record<CompareSide, number>>({ a: 0, b: 1 });
const sizes = reactive<(LoadedSize | undefined)[]>([]);
const failed = reactive<boolean[]>([]);
const drag = ref<{ kind: "split" | "pan"; side: CompareSide; pointerId: number; x: number; y: number }>();

const sides = computed(() => (["a", "b"] as const).map(side => ({ side, slot: slots.value[side], shown: getCompareShown(props.items, props.pair[side]) })));
// 缺图或读取失败时叠放没有意义，改为左右两格说明各自的状态。
const layout = computed<CompareMode>(() => props.mode === "slider" && sides.value.every(({ slot, shown }) => shown?.file && !failed[slot]) ? "slider" : "side");
const fitted = computed(() => layout.value === "slider" ? isFitView(view.value) : isFitView(sideViews.value.a) && isFitView(sideViews.value.b));
const zoomLabel = computed(() => {
  if (layout.value === "side" && !props.linked) return "全部适应";
  if (fitted.value) return "适应";
  if (layout.value === "slider") return getPercent(view.value);
  const [a, b] = [getPercent(sideViews.value.a), getPercent(sideViews.value.b)];
  return a === b ? a : `A ${a} · B ${b}`;
});
const stageRatio = computed(() => getStageRatio(sides.value.flatMap(({ slot, shown }) => shown && sizes[slot] || [])));

// 图片换到另一侧时带走自己的缩放和位置；换成别的图片或版本时沿用这一侧的画面。
watch(() => props.pair, (next, previous) => {
  if (isSameChoice(next.a, previous.a) || !isSameChoice(next.a, previous.b) || !isSameChoice(next.b, previous.a)) return;
  sideViews.value = { a: sideViews.value.b, b: sideViews.value.a };
  slots.value = { a: slots.value.b, b: slots.value.a };
});
// 两侧画面相同时，切换对比方式后仍看同一位置；已分别调整过的两侧各自保留。
watch(layout, value => {
  const { a, b } = sideViews.value;
  if (a.scale !== b.scale || a.x !== b.x || a.y !== b.y) return;
  if (value === "slider") view.value = limitView(a);
  else sideViews.value = { a: view.value, b: view.value };
});

function getPercent({ scale }: CompareView) { return `${Math.round(scale * 100)}%`; }
function getImageStyle({ scale, x, y }: CompareView) { return { transform: `translate(${x * 100}%, ${y * 100}%) scale(${scale})` }; }
function canUse({ item, file }: CompareShown) { return item.versioned && !!file && !!item.file && normalizeUrl(file.url) !== normalizeUrl(item.file.url); }
function getEmptyText(side: CompareSide) {
  const [item] = props.items;
  if (!item) return side === "a" ? "连接第一张图片" : "连接第二张图片";
  if (!item.versioned || !item.file) return "再连接一张图片";
  return item.versionStatus || "这张图片只有一个版本，重新生成后可以在这里对比新旧版本；也可以再连接一张图片";
}
function resetView() {
  if (layout.value === "slider") view.value = { ...fitView };
  else sideViews.value = { a: { ...fitView }, b: { ...fitView } };
}
function resetSide(side: CompareSide) { sideViews.value = { ...sideViews.value, [side]: { ...fitView } }; }
function resetAt(event: MouseEvent) {
  if (layout.value === "side" && !props.linked) resetSide(getSide(event.clientX));
  else resetView();
}

function getSide(clientX: number): CompareSide {
  const rect = stage.value!.getBoundingClientRect();
  return clientX < rect.left + rect.width / 2 ? "a" : "b";
}

/** 只改指针所在的一侧，同步时两侧一起改。 */
function changeSides(side: CompareSide, pane: CompareSize, change: (views: CompareView[], contents: CompareSize[]) => CompareView[]) {
  const moved = props.linked ? ["a", "b"] as const : [side];
  const contents = moved.map(name => getContentSize(pane, sizes[slots.value[name]]));
  const next = change(moved.map(name => sideViews.value[name]), contents);
  sideViews.value = { ...sideViews.value, ...Object.fromEntries(moved.map((name, index) => [name, next[index]!])) };
}

/** 指针所在格子的位置和大小。取屏幕尺寸，画布缩放后仍准确。 */
function getPane(clientX: number) {
  const rect = stage.value!.getBoundingClientRect();
  if (layout.value === "slider") return rect;
  const width = rect.width / 2;
  return new DOMRect(clientX < rect.left + width ? rect.left : rect.left + width, rect.top, width, rect.height);
}

function zoomStage(event: WheelEvent) {
  if (!props.items.length || drag.value) return;
  const pane = getPane(event.clientX);
  if (!pane.width || !pane.height) return;
  const pixels = event.deltaY * (event.deltaMode === 1 ? 25 : event.deltaMode ? 500 : 1) * (event.ctrlKey ? 5 : 1);
  const factor = 2 ** (-Math.max(-300, Math.min(300, pixels)) / 300);
  const x = (event.clientX - pane.left) / pane.width - 0.5, y = (event.clientY - pane.top) / pane.height - 0.5;
  if (layout.value === "slider") view.value = zoomView(view.value, factor, x, y);
  else changeSides(getSide(event.clientX), pane, (views, contents) => zoomViews(views, contents, factor, x, y));
}

function setSplit(clientX: number) {
  const rect = stage.value!.getBoundingClientRect();
  if (rect.width) split.value = Math.min(100, Math.max(0, (clientX - rect.left) / rect.width * 100));
}

function startDrag(event: PointerEvent) {
  if (event.button !== 0 || drag.value) return;
  const onDivider = (event.target as Element).closest(".compareDivider");
  const side = getSide(event.clientX);
  if (layout.value === "side" && !props.pair[side]) return;
  // 滑动：放大后拖动画面用于移动，分界线始终可拖；未放大时拖动画面任意位置都移动分界线。并排：始终移动图片。
  const kind = onDivider || layout.value === "slider" && view.value.scale <= 1 ? "split" : "pan";
  drag.value = { kind, side, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  stage.value!.setPointerCapture(event.pointerId);
  if (kind === "split") setSplit(event.clientX);
}

function moveDrag(event: PointerEvent) {
  const state = drag.value;
  if (!state || state.pointerId !== event.pointerId) return;
  event.stopPropagation();
  if (state.kind === "split") return setSplit(event.clientX);
  const pane = getPane(event.clientX);
  const x = (event.clientX - state.x) / pane.width, y = (event.clientY - state.y) / pane.height;
  if (layout.value === "slider") view.value = panView(view.value, x, y);
  else changeSides(state.side, pane, (views, contents) => panViews(views, contents, x, y));
  drag.value = { ...state, x: event.clientX, y: event.clientY };
}

function finishDrag(event: PointerEvent) {
  if (drag.value?.pointerId === event.pointerId) drag.value = undefined;
}

function moveDivider(event: KeyboardEvent) {
  const step = event.shiftKey ? 10 : 2;
  const next = { ArrowLeft: split.value - step, ArrowRight: split.value + step, Home: 0, End: 100 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  split.value = Math.min(100, Math.max(0, next));
}
</script>

<style scoped lang="scss">
.comparePanel {
  display: flex;
  flex-direction: column;
  gap: 8px;

  .nodeSkeleton.resized & { height: 100%; }

  .compareStage {
    position: relative;
    aspect-ratio: v-bind(stageRatio);
    border-radius: 6px;
    background: var(--el-fill-color-light);
    overflow: hidden;
    touch-action: none;
    user-select: none;

    .nodeSkeleton.resized & { flex: 1; min-height: 0; aspect-ratio: auto; }

    &.slider { cursor: ew-resize; }
    &.zoomed, &.side .compareLayer { cursor: grab; }
    &.zoomed.dragging, &.side.dragging .compareLayer { cursor: grabbing; }

    .comparePane { position: absolute; inset: 0; }

    &.side .comparePane {
      overflow: hidden;

      &.side-a { right: 50%; border-right: 1px solid var(--el-border-color); }
      &.side-b { left: 50%; }
    }

    .emptyPane {
      position: absolute;
      inset: 8px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border: 1px dashed var(--el-border-color);
      border-radius: 6px;
      color: var(--el-text-color-secondary);
      font-size: 12px;
      text-align: center;

      b { color: var(--el-text-color-regular); font-size: 20px; line-height: 1; }
    }

    .paneLabel {
      position: absolute;
      top: 8px;
      z-index: 2;
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-width: calc(50% - 16px);

      &.side-a { left: 8px; align-items: flex-start; }
      &.side-b { right: 8px; align-items: flex-end; }
    }

    .useVersion {
      height: 24px;
      padding: 0 10px;
      border: 0;
      border-radius: 999px;
      background: var(--el-color-primary);
      color: #fff;
      font: inherit;
      font-size: 12px;
      cursor: pointer;

      &:hover:not(:disabled) { background: var(--el-color-primary-dark-2); }
      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 1px; }
      &:disabled { background: rgb(0 0 0 / 62%); color: rgb(255 255 255 / 70%); cursor: default; }
    }

    .paneZoom {
      position: absolute;
      bottom: 8px;
      z-index: 2;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 22px;
      padding: 0 8px;
      border: 0;
      border-radius: 999px;
      background: rgb(0 0 0 / 62%);
      color: #fff;
      font: inherit;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      cursor: pointer;

      &.side-a { left: 8px; }
      &.side-b { right: 8px; }
      &:hover:not(:disabled) { background: rgb(0 0 0 / 80%); }
      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 1px; }
      &:disabled { color: rgb(255 255 255 / 70%); cursor: default; }
    }

    .compareDivider {
      position: absolute;
      top: 0;
      bottom: 0;
      z-index: 1;
      width: 24px;
      margin-left: -12px;
      outline: none;
      cursor: ew-resize;
      touch-action: none;

      &::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 11px;
        width: 2px;
        background: #fff;
        box-shadow: 0 0 4px rgb(0 0 0 / 60%);
      }

      .dividerHandle {
        position: absolute;
        top: 50%;
        left: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        background: #fff;
        color: #111;
        box-shadow: 0 1px 6px rgb(0 0 0 / 50%);
        transform: translate(-50%, -50%);
      }

      &:focus-visible .dividerHandle { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
    }
  }

  .compareBar {
    display: flex;
    flex: none;
    align-items: center;
    gap: 4px;

    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      height: 26px;
      padding: 0 8px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--el-text-color-regular);
      font: inherit;
      font-size: 12px;
      cursor: pointer;

      &:hover:not(:disabled) { background: var(--el-fill-color); color: var(--el-text-color-primary); }
      &:focus-visible { outline: 2px solid var(--el-color-primary); }
      &:disabled { color: var(--el-text-color-disabled); cursor: default; }
    }

    .modeSwitch {
      display: flex;
      flex: none;
      padding: 2px;
      border-radius: 8px;
      background: var(--el-fill-color-light);

      button.active { background: var(--el-fill-color-darker); color: var(--el-text-color-primary); }
    }

    .barTitle { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .barSpace { flex: 1; }
    .linkButton.active { background: var(--el-fill-color-darker); color: var(--el-text-color-primary); }
    .zoomButton { min-width: 48px; font-variant-numeric: tabular-nums; }
  }

  &.fullscreen {
    flex-direction: column-reverse;
    gap: 0;
    height: 100%;

    .compareStage { flex: 1; min-height: 0; border-radius: 0; aspect-ratio: auto; }
    .compareBar { height: 48px; padding: 0 12px; }
    .compareBar button { height: 32px; }
  }
}
</style>

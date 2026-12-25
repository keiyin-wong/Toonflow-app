<template>
  <el-popover v-if="pickable" v-model:visible="opened" trigger="click" placement="bottom-start" :width="320" :persistent="false" :showArrow="false" @show="open" @hide="restoreFocus">
    <template #reference>
      <button ref="chip" type="button" class="sideChip" :title="title" :aria-label="`选择 ${name} 的图片和版本，现在是 ${shown.item.label}${versionName && ` · ${versionName}`}`" @pointerdown.stop @dblclick.stop @mousedown.prevent>
        <b>{{ name }}</b><span class="sideName">{{ shown.item.label }}</span><span v-if="versionName" class="sideVersion">{{ versionName }}</span><icon-chevron-down :size="13" aria-hidden="true" />
      </button>
    </template>
    <div class="comparePicker" @keydown.stop @mousedown.prevent @pointerdown.stop @wheel.stop>
      <div v-if="items.length > 1" class="pickImages" role="group" aria-label="图片">
        <button v-for="option in items" :key="option.key" type="button" class="pickImage" :class="{ active: option.key === browsed?.key }" :aria-pressed="option.key === browsed?.key" :title="option.label" @click="pickImage(option)">
          <compareThumbnail class="imageThumbnail" :label="option.label" :file="option.file" />
          <span class="pickName">{{ option.label }}</span>
          <span v-if="option.versions.length > 1" class="pickCount">{{ option.versions.length }} 个版本</span>
          <b v-if="getSides(option.key)" class="pickSide">{{ getSides(option.key) }}</b>
        </button>
      </div>
      <div v-if="browsed?.versioned" class="pickVersions" role="group" aria-label="版本">
        <p v-if="browsed.versionStatus" class="versionStatus" role="status">{{ browsed.versionStatus }}</p>
        <button type="button" class="pickCurrent" :class="{ active: isChosen() }" :aria-pressed="isChosen()" @click="pick()">
          <b>当前</b><span>跟随来源节点，重新生成后自动更新</span>
        </button>
        <button v-for="version in newestFirst" :key="version.url" type="button" class="pickVersion" :class="{ active: isChosen(version.url) }" :aria-pressed="isChosen(version.url)" :title="getVersionTitle(version)" @click="pick(version.url)">
          <compareThumbnail class="versionThumbnail" :label="getVersionTitle(version)" :file="getVersionFile(version.url)" />
          <span class="versionTime">{{ getVersionLabel(version) }}</span>
          <span v-if="version.url === currentUrl" class="versionCurrent">当前</span>
        </button>
      </div>
    </div>
  </el-popover>
  <span v-else class="sideChip" :title="title"><b>{{ name }}</b><span class="sideName">{{ shown.item.label }}</span></span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElPopover } from "element-plus";
import { IconChevronDown } from "@tabler/icons-vue";
import type { CompareChoice, CompareItem, ComparePair, CompareShown, CompareSide } from "../comparePair";
import { getImageVersion, getVersionFile, getVersionLabel, getVersionTitle, normalizeUrl } from "../imageVersions";
import compareThumbnail from "./compareThumbnail.vue";

const props = defineProps<{ side: CompareSide; shown: CompareShown; items: CompareItem[]; pair: ComparePair; size?: { width: number; height: number } }>();
const emit = defineEmits<{ pick: [choice: CompareChoice]; refresh: [] }>();
const opened = ref(false);
const chip = ref<HTMLElement>();
const browsedKey = ref("");

const name = computed(() => props.side.toUpperCase());
const pickable = computed(() => props.items.length > 2 || !!props.shown.version || props.items.some(item => item.versions.length > 1));
const versionName = computed(() => props.shown.version ? getVersionLabel(getImageVersion(props.shown.version)) : props.shown.item.versions.length > 1 ? "当前" : "");
const title = computed(() => [
  `${name.value} · ${props.shown.item.label}`,
  props.shown.version ? getVersionTitle(getImageVersion(props.shown.version)) : versionName.value,
  props.size && `${props.size.width} × ${props.size.height}`,
].filter(Boolean).join("\n"));
const browsed = computed(() => props.items.find(item => item.key === browsedKey.value) ?? props.shown.item);
const newestFirst = computed(() => browsed.value.versions.toReversed());
const currentUrl = computed(() => browsed.value.file && normalizeUrl(browsed.value.file.url));

function open() {
  browsedKey.value = props.shown.item.key;
  emit("refresh");
}
function getSides(key: string) { return (["a", "b"] as const).filter(side => props.pair[side]?.key === key).map(side => side.toUpperCase()).join(" "); }
function isChosen(version?: string) { return browsed.value.key === props.shown.item.key && props.shown.version === version; }
/** 有多个版本的图片先列出版本再选，其他图片直接选中。 */
function pickImage(item: CompareItem) {
  browsedKey.value = item.key;
  if (item.versions.length < 2) pick();
}
function pick(version?: string) {
  if (!isChosen(version)) emit("pick", { key: browsed.value.key, version });
  opened.value = false;
}
/** 用键盘在菜单中选完后焦点会丢失，全屏时交还给全屏层，方向键才能继续使用。 */
function restoreFocus() {
  if (!document.activeElement || document.activeElement === document.body) chip.value?.closest<HTMLElement>("[role='dialog']")?.focus();
}
// 菜单打开时 Esc 只关闭菜单，不关闭全屏层；焦点可能不在菜单内，因此监听整个页面。
watch(opened, (value, _previous, onCleanup) => {
  if (!value) return;
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    opened.value = false;
  };
  document.addEventListener("keydown", closeOnEscape, true);
  onCleanup(() => document.removeEventListener("keydown", closeOnEscape, true));
});
</script>

<style scoped lang="scss">
.sideChip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  height: 24px;
  padding: 0 8px 0 4px;
  border: 0;
  border-radius: 999px;
  background: rgb(0 0 0 / 62%);
  color: #fff;
  font: inherit;
  font-size: 12px;

  b {
    flex: none;
    width: 18px;
    border-radius: 999px;
    background: #fff;
    color: #111;
    font-size: 11px;
    line-height: 18px;
    text-align: center;
  }

  .sideName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sideVersion { flex: none; color: rgb(255 255 255 / 78%); font-variant-numeric: tabular-nums; }
  svg { flex: none; }
}

button.sideChip {
  cursor: pointer;

  &:hover { background: rgb(0 0 0 / 80%); }
  &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 1px; }
}

.comparePicker {
  max-height: min(440px, 60vh);
  overflow: auto;

  button {
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--el-text-color-primary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;

    &:hover { background: var(--el-fill-color); }
    &.active { border-color: var(--el-color-primary); }
    &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
  }

  .pickImages {
    margin-bottom: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--el-border-color-lighter);

    &:last-child { margin: 0; padding: 0; border: 0; }

    .pickImage {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 4px 8px 4px 4px;
      text-align: left;
    }

    .imageThumbnail { flex: none; width: 48px; height: 36px; }
    .pickName { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pickCount { flex: none; color: var(--el-text-color-secondary); }
    .pickSide { flex: none; color: var(--el-color-primary); }
  }

  .pickVersions {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;

    .versionStatus { grid-column: 1 / -1; margin: 0; color: var(--el-text-color-secondary); font-size: 12px; }

    .pickCurrent {
      display: flex;
      grid-column: 1 / -1;
      align-items: baseline;
      gap: 8px;
      padding: 8px;
      text-align: left;

      span { color: var(--el-text-color-secondary); }
    }

    .pickVersion { position: relative; min-width: 0; padding: 4px; }
    .versionThumbnail { height: 72px; }
    .versionTime { display: block; margin-top: 4px; overflow: hidden; font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
    .versionCurrent { position: absolute; top: 8px; left: 8px; padding: 0 6px; border-radius: 999px; background: rgb(0 0 0 / 62%); color: #fff; font-size: 11px; }
  }
}
</style>

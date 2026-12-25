<template>
  <div class="compareStrip" @wheel.stop="scrollStrip" @mousedown.prevent>
    <p v-if="versions.length < 2" class="stripHint">B 的图片没有其他版本。点交换按钮把 A 的图片换到 B，就能用 ← → 切换版本</p>
    <template v-else>
      <span class="stripHint">B 的版本<br>← → 切换</span>
      <div ref="list" class="stripList" role="group" aria-label="B 的版本">
        <button v-for="version in versions" :key="version.url" type="button" class="stripVersion" :class="{ active: version.url === urls.b }" :aria-pressed="version.url === urls.b" :title="getVersionTitle(version)" @click="emit('pick', version.url)">
          <compareThumbnail class="stripThumbnail" :label="getVersionTitle(version)" :file="getVersionFile(version.url)" />
          <span class="stripTime">{{ getVersionLabel(version) }}<template v-if="version.url === currentUrl"> · 当前</template></span>
          <b v-if="version.url === urls.a" class="stripSide side-a">A</b>
          <b v-if="version.url === urls.b" class="stripSide side-b">B</b>
        </button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { CompareShown } from "../comparePair";
import { getVersionFile, getVersionLabel, getVersionTitle, normalizeUrl } from "../imageVersions";
import compareThumbnail from "./compareThumbnail.vue";

const props = defineProps<{ a?: CompareShown; b?: CompareShown }>();
const emit = defineEmits<{ pick: [version: string] }>();
const list = ref<HTMLElement>();
const versions = computed(() => props.b?.item.versions ?? []);
const currentUrl = computed(() => props.b?.item.file && normalizeUrl(props.b.item.file.url));
const urls = computed(() => ({ a: props.a?.file && normalizeUrl(props.a.file.url), b: props.b?.file && normalizeUrl(props.b.file.url) }));

function showActive() { list.value?.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "center" }); }
watch(() => [urls.value.b, versions.value.length], showActive, { flush: "post" });
onMounted(showActive);
function scrollStrip(event: WheelEvent) {
  event.preventDefault();
  if (list.value) list.value.scrollLeft += event.deltaY || event.deltaX;
}
</script>

<style scoped lang="scss">
.compareStrip {
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
  height: 104px;
  padding: 0 12px;
  border-top: 1px solid var(--el-border-color-lighter);

  .stripHint { flex: none; margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }

  .stripList {
    display: flex;
    flex: 1;
    gap: 4px;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: thin;
  }

  .stripVersion {
    position: relative;
    flex: none;
    width: 112px;
    padding: 3px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--el-text-color-regular);
    font: inherit;
    font-size: 11px;
    cursor: pointer;

    &:hover { background: var(--el-fill-color); }
    &.active { border-color: var(--el-color-primary); color: var(--el-text-color-primary); }
    &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
  }

  .stripThumbnail { height: 60px; }
  .stripTime { display: block; margin-top: 2px; line-height: 16px; overflow: hidden; font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }

  .stripSide {
    position: absolute;
    top: 6px;
    width: 18px;
    border-radius: 999px;
    background: #fff;
    color: #111;
    font-size: 11px;
    line-height: 18px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 50%);

    &.side-a { left: 6px; }
    &.side-b { right: 6px; }
  }
}
</style>

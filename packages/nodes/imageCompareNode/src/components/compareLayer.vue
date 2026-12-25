<template>
  <div class="compareLayer" :aria-busy="preparing">
    <img v-if="shownSrc && !message" :src="shownSrc" :alt="label" :style="imageStyle" draggable="false" @load="imageLoaded" @error="handleError" />
    <div v-if="!src || preparing || message" class="layerStatus" :class="{ held: shownSrc && !message }" role="status">
      <icon-photo :size="24" stroke="1.25" aria-hidden="true" />
      <span v-if="!thumbnail">{{ message || (file ? "正在读取图片…" : "来源节点还没有图片") }}</span>
      <span v-else-if="message">已失效</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, type StyleValue } from "vue";
import { IconPhoto } from "@tabler/icons-vue";
import type { NodeMediaValue } from "@toonflow/nodes-scaffold/values";
import { useNodeFiles } from "@toonflow/nodes-scaffold/workspaceFiles";
import { useMediaPreview } from "@toonflow/node-shared/mediaPreview";

export type LoadedSize = { width: number; height: number; url: string };

/** pinned 表示显示的是固定的版本，文件不在时提示换一个版本。 */
const props = defineProps<{ label: string; file?: NodeMediaValue; pinned?: boolean; imageStyle?: StyleValue; thumbnail?: boolean }>();
const emit = defineEmits<{ size: [size: LoadedSize | undefined]; failed: [failed: boolean] }>();
const readError = ref("");
const fileUrl = useNodeFiles().useFileUrl(() => props.file, error => {
  const response = (error as { response?: { status?: number; data?: { message?: string } } })?.response;
  readError.value = props.pinned && response?.status === 404 ? "这个版本的文件已被移动或删除，请换一个版本"
    : response?.data?.message || (error instanceof Error && error.message) || "图片读取失败";
});
const { src, preparing, error: previewError, handleError, handleLoaded } = useMediaPreview(fileUrl, "image");
const message = computed(() => readError.value || previewError.value);
// 切换版本时保留旧画面到新图片读完，避免闪烁，便于看出差别。
const shownSrc = ref("");

watch(() => [props.file?.url, props.file?.mimeType], () => { readError.value = ""; }, { flush: "sync" });
watch([src, () => !!props.file], ([value, hasFile]) => { if (value || !hasFile) shownSrc.value = value; }, { immediate: true });
watch(() => !props.file || !!message.value, empty => { if (empty) emit("size", undefined); });
watch(message, value => emit("failed", !!value), { immediate: true });

function imageLoaded(event: Event) {
  if (!handleLoaded(event) || !props.file) return;
  const image = event.target as HTMLImageElement;
  emit("size", { width: image.naturalWidth, height: image.naturalHeight, url: props.file.url });
}
</script>

<style scoped lang="scss">
.compareLayer {
  position: absolute;
  inset: 0;
  overflow: hidden;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
    user-select: none;
  }

  .layerStatus {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 12px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    text-align: center;
    overflow-wrap: anywhere;

    &.held { animation: showStatus 0s 400ms both; }
  }
}

@keyframes showStatus {
  from { visibility: hidden; }
  to { visibility: visible; }
}
</style>

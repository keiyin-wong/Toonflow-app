<template>
  <span ref="element" class="compareThumbnail"><compareLayer v-if="visible" :label="label" :file="file" thumbnail /></span>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { NodeMediaValue } from "@toonflow/nodes-scaffold/values";
import compareLayer from "./compareLayer.vue";

defineProps<{ label: string; file?: NodeMediaValue }>();
const element = ref<HTMLElement>();
const visible = ref(false);
// ACT: 没有缩略图接口，小图读取原文件；只读取看得见的，滚出后释放。版本很多仍慢时再增加服务端缩略图。
const observer = new IntersectionObserver(entries => { visible.value = entries.at(-1)!.isIntersecting; }, { rootMargin: "80px" });
onMounted(() => observer.observe(element.value!));
onBeforeUnmount(() => observer.disconnect());
</script>

<style scoped>
.compareThumbnail {
  position: relative;
  display: block;
  border-radius: 4px;
  background: var(--el-fill-color);
  overflow: hidden;
}
</style>

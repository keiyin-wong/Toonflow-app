<template>
  <audio ref="audioElement" :src="src" preload="auto" />
</template>

<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import type { VideoClip } from "../types";
import { releaseElement, syncElement, type Media } from "../media";
import { gainAt, type Place } from "../videoModel";

// 音频轨片段（或隐藏视频轨的声音）：保持同步的 <audio>，音量取自 gainAt。
const props = defineProps<{ clip: VideoClip; place: Place; time: number; playing: boolean; rate: number; muted: boolean }>();
const media = inject<Media>("videoMedia")!;
// 登记到预览的元素表：画面主轨没有视频时，播放时钟跟随正在发声的音频（听到的就是时间线位置）。
const elements = inject<Map<string, HTMLMediaElement>>("previewElements", new Map());
const audioElement = ref<HTMLAudioElement>();
const src = ref("");

let held: ReturnType<Media["acquire"]> | undefined;
watch(() => media.real(props.clip.src), path => {
  src.value = "";
  held?.release();
  const current = held = media.acquire(path);
  void current.url.then(url => { if (held === current) src.value = url; }, () => {});
}, { immediate: true });
onMounted(() => { if (audioElement.value) elements.set(props.clip.id, audioElement.value); });
onBeforeUnmount(() => {
  if (elements.get(props.clip.id) === audioElement.value) elements.delete(props.clip.id);
  releaseElement(audioElement.value);
  held?.release();
  held = undefined;
});

watchEffect(() => {
  const { clip, place, time, playing, rate, muted } = props;
  if (audioElement.value) syncElement(audioElement.value, clip, place, time, playing, 30, gainAt(clip, place, time, muted), rate);
}, { flush: "post" });
</script>

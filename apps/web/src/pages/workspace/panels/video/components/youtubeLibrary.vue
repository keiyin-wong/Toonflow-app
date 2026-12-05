<template>
  <div class="youtubeLibrary">
    <div class="searchBox">
      <icon-search :size="14" class="searchIcon" />
      <input v-model="keyword" :placeholder="translate('搜索 YouTube 视频')" @keydown.enter="search()" @keydown.stop />
      <button v-if="keyword" class="clear" @click="keyword = ''"><icon-x :size="12" /></button>
    </div>

    <div class="results">
      <p v-if="error" class="hint error">{{ error }}</p>
      <template v-else-if="loading">
        <p class="hint">{{ translate("正在搜索…首次使用需要先下载 yt-dlp（约 24 MB），请稍等。") }}</p>
        <div v-for="n in 5" :key="n" class="videoRow skeleton"><span class="thumb" /><span class="lines"><i /><i /></span></div>
      </template>
      <p v-else-if="!videos.length" class="hint">{{ searched ? translate("没有找到视频，换个关键词试试。") : translate("搜索 YouTube，点封面试听；⇩ 下载 MP3 到素材，+ 下载后添加到播放头。请只下载你有权使用的音频。") }}</p>

      <div v-for="video in loading ? [] : videos" :key="video.id" class="videoRow" :class="{ playing: playingId === video.id }">
        <button class="thumb" :title="translate('试听')" @click="togglePlay(video)">
          <img :src="video.thumbnail" alt="" loading="lazy" draggable="false" />
          <span class="playIcon">
            <icon-loader-2 v-if="previewing === video.id" :size="16" class="spin" />
            <icon-player-pause-filled v-else-if="playingId === video.id" :size="16" />
            <icon-player-play-filled v-else :size="16" />
          </span>
          <span class="duration">{{ formatDuration(video.duration) }}</span>
        </button>
        <div class="meta">
          <div class="title" :title="video.title">{{ video.title }}</div>
          <div class="sub">{{ video.channel || translate("未知频道") }}<template v-if="video.views !== null"> · {{ formatViews(video.views) }}</template></div>
          <div v-if="playingId === video.id" class="progress" @click.stop="seek($event)"><span :style="{ width: `${progress * 100}%` }" /></div>
          <div v-if="jobs[video.id]" class="job">
            <div class="progress"><span :style="{ width: `${jobs[video.id]!.progress * 100}%` }" /></div>
            <span class="jobLabel">{{ jobs[video.id]!.label }}</span>
            <button class="jobCancel" :title="translate('取消下载')" @click="cancel(video.id)"><icon-x :size="11" /></button>
          </div>
        </div>
        <div v-if="!jobs[video.id]" class="actions">
          <button class="action" :title="translate('下载 MP3 到素材')" @click="download(video, false)"><icon-download :size="14" /></button>
          <button class="action primary" :title="translate('下载 MP3 并添加到播放头')" @click="download(video, true)"><icon-plus :size="14" /></button>
        </div>
      </div>
    </div>
    <audio ref="player" hidden @ended="playingId = ''" @timeupdate="onTime" @error="onPlayerError" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { IconDownload, IconLoader2, IconPlayerPauseFilled, IconPlayerPlayFilled, IconPlus, IconSearch, IconX } from "@tabler/icons-vue";
import { t, translate } from "@toonflow/i18n/vue";
import http from "@/lib/http";

type Video = { id: string; title: string; channel: string; duration: number; views: number | null; thumbnail: string };
type Job = { id: string; phase: "running" | "completed" | "error" | "cancelled"; label: string; progress: number; error?: string };

/** 剪辑面板的 YouTube 标签：经 server 的 yt-dlp 搜索、试听，把音频下载成 MP3 交给剪辑面板导入工作区。 */
const emit = defineEmits<{ add: [file: File, place: boolean] }>();

const keyword = ref("");
const videos = ref<Video[]>([]);
const loading = ref(false);
const searched = ref(false);
const error = ref("");
const playingId = ref("");
const previewing = ref("");
const progress = ref(0);
const player = ref<HTMLAudioElement>();
const jobs = reactive<Record<string, Job>>({});
const previewUrls = new Map<string, string>();
let token = 0;
let disposed = false;

async function search() {
  const kw = keyword.value.trim();
  if (!kw) return;
  const mine = ++token;
  loading.value = true;
  error.value = "";
  searched.value = true;
  try {
    const result = await http<Video[]>({ method: "POST", url: "/api/youtube/search", data: { keyword: kw }, timeout: 400000 });
    if (mine === token) videos.value = result;
  } catch (e) {
    if (mine !== token) return;
    videos.value = [];
    error.value = e instanceof Error ? e.message : translate("搜索失败");
  } finally {
    if (mine === token) loading.value = false;
  }
}

async function togglePlay(video: Video) {
  const el = player.value;
  if (!el || previewing.value) return;
  if (playingId.value === video.id) { el.pause(); playingId.value = ""; return; }
  el.pause();
  playingId.value = "";
  progress.value = 0;
  try {
    let url = previewUrls.get(video.id);
    if (!url) {
      previewing.value = video.id;
      url = (await http<{ url: string }>({ method: "POST", url: "/api/youtube/preview", data: { id: video.id }, timeout: 120000 })).url;
      previewUrls.set(video.id, url);
    }
    if (disposed) return;
    el.src = url;
    await el.play();
    playingId.value = video.id;
  } catch (e) {
    previewUrls.delete(video.id);
    ElMessage.warning(e instanceof Error && e.name !== "NotAllowedError" ? e.message : translate("试听失败"));
  } finally {
    previewing.value = "";
  }
}

function onPlayerError() {
  // ACT: 直链几个小时后会过期，失败就丢掉缓存，下次点击重新获取。
  if (playingId.value) previewUrls.delete(playingId.value);
  playingId.value = "";
}

function onTime() {
  const el = player.value;
  progress.value = el && el.duration ? el.currentTime / el.duration : 0;
}

function seek(event: MouseEvent) {
  const el = player.value;
  const bar = event.currentTarget as HTMLElement;
  if (!el || !el.duration) return;
  const rect = bar.getBoundingClientRect();
  el.currentTime = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * el.duration;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const fileName = (video: Video) => `${video.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 120) || video.id}.mp3`;

async function download(video: Video, place: boolean) {
  if (jobs[video.id]) return;
  try {
    jobs[video.id] = await http<Job>({ method: "POST", url: "/api/youtube/download", data: { id: video.id }, timeout: 30000 });
    let job = jobs[video.id]!;
    while (job.phase === "running" && !disposed) {
      await wait(800);
      job = await http<Job>({ method: "GET", url: "/api/youtube/job", params: { id: job.id } });
      if (jobs[video.id]) jobs[video.id] = job;
    }
    if (disposed || job.phase === "cancelled") return;
    if (job.phase === "error") throw new Error(job.error || translate("下载失败"));
    const response = await fetch(`/api/youtube/file?id=${encodeURIComponent(job.id)}`, { headers: { "x-toonflow-workspace": "1" } });
    if (!response.ok) throw new Error(translate("下载失败"));
    const blob = await response.blob();
    if (disposed) return;
    emit("add", new File([blob], fileName(video), { type: "audio/mpeg" }), place);
    if (!place) ElMessage.success(t`已下载到素材：${fileName(video)}`);
  } catch (e) {
    if (!disposed) ElMessage.error(e instanceof Error ? e.message : translate("下载失败"));
  } finally {
    delete jobs[video.id];
  }
}

async function cancel(videoId: string) {
  const job = jobs[videoId];
  if (!job?.id) return;
  await http({ method: "POST", url: "/api/youtube/cancel", data: { id: job.id } }).catch(() => undefined);
}

function formatDuration(sec: number) {
  if (!sec || sec < 0) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(Math.floor(sec % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const formatViews = (views: number) => t`${new Intl.NumberFormat(undefined, { notation: "compact" }).format(views)} 次观看`;

onBeforeUnmount(() => {
  disposed = true;
  player.value?.pause();
  for (const job of Object.values(jobs)) void http({ method: "POST", url: "/api/youtube/cancel", data: { id: job.id } }).catch(() => undefined);
});
</script>

<style lang="scss">
.youtubeLibrary {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;

  .searchBox {
    position: relative;
    display: flex;
    align-items: center;
    margin: 10px 12px 6px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: var(--el-fill-color);

    &:focus-within { border-color: var(--el-color-primary); }
    .searchIcon { margin-left: 9px; color: var(--el-text-color-placeholder); }
    input { flex: 1; min-width: 0; height: 30px; padding: 0 8px; border: none; outline: none; background: none; color: var(--el-text-color-primary); font-size: 12px; }
    .clear { display: flex; margin-right: 6px; padding: 2px; border: none; border-radius: 50%; background: var(--el-fill-color-darker); color: var(--el-text-color-secondary); cursor: pointer; }
  }

  .results { flex: 1; min-height: 0; padding: 0 6px 12px; overflow: auto; }
  .hint { margin: 12px; color: var(--el-text-color-secondary); font-size: 11px; line-height: 1.6; }
  .hint.error { color: var(--el-color-danger); word-break: break-word; }

  .videoRow {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px;
    border-radius: 8px;

    &:hover { background: var(--el-fill-color-light); }
    &.playing { background: var(--el-color-primary-light-9); }
    &.playing .title { color: var(--el-color-primary); }

    .thumb {
      position: relative;
      flex-shrink: 0;
      width: 80px;
      height: 45px;
      padding: 0;
      border: none;
      border-radius: 6px;
      background: linear-gradient(135deg, var(--el-fill-color-darker), var(--el-fill-color));
      overflow: hidden;
      cursor: pointer;

      img { width: 100%; height: 100%; object-fit: cover; }
      .playIcon { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #fff; background: rgba(0, 0, 0, 0.4); opacity: 0; transition: opacity 0.15s; }
      .duration { position: absolute; right: 3px; bottom: 3px; padding: 0 3px; border-radius: 3px; background: rgba(0, 0, 0, 0.7); color: #fff; font-size: 10px; line-height: 14px; font-variant-numeric: tabular-nums; }
    }
    &:hover .thumb .playIcon, &.playing .thumb .playIcon { opacity: 1; }
    .spin { animation: youtubeSpin 1s linear infinite; }

    .meta { flex: 1; min-width: 0; }
    .title { display: -webkit-box; overflow: hidden; font-size: 12px; font-weight: 500; line-height: 1.35; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .sub { margin-top: 2px; overflow: hidden; color: var(--el-text-color-secondary); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
    .progress { position: relative; flex: 1; height: 3px; margin-top: 5px; border-radius: 2px; background: var(--el-fill-color-darker); cursor: pointer;
      span { position: absolute; inset: 0 auto 0 0; border-radius: 2px; background: var(--el-color-primary); transition: width 0.3s; }
    }
    .job { display: flex; align-items: center; gap: 6px;
      .progress { cursor: default; }
      .jobLabel { flex-shrink: 0; margin-top: 4px; color: var(--el-text-color-secondary); font-size: 10px; }
      .jobCancel { display: flex; flex-shrink: 0; margin-top: 4px; padding: 2px; border: none; border-radius: 50%; background: var(--el-fill-color-darker); color: var(--el-text-color-secondary); cursor: pointer; }
    }

    .actions { display: flex; flex-shrink: 0; gap: 4px; opacity: 0; transition: opacity 0.15s; }
    &:hover .actions, .actions:focus-within { opacity: 1; }
    .action { display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; border: none; border-radius: 50%; background: var(--el-fill-color-darker); color: var(--el-text-color-primary); cursor: pointer; }
    .action.primary { background: var(--el-color-primary); color: #fff; }

    &.skeleton {
      .thumb { animation: youtubePulse 1.2s ease-in-out infinite; }
      .lines { display: flex; flex: 1; flex-direction: column; gap: 6px;
        i { display: block; height: 9px; border-radius: 4px; background: var(--el-fill-color); animation: youtubePulse 1.2s ease-in-out infinite; }
        i:last-child { width: 45%; }
      }
    }
  }
}
@keyframes youtubePulse { 50% { opacity: 0.45; } }
@keyframes youtubeSpin { to { transform: rotate(360deg); } }
</style>

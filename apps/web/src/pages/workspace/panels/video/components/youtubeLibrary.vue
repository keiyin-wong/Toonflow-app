<template>
  <div class="youtubeLibrary">
    <div class="viewTabs">
      <button :class="{ on: view === 'search' }" @click="view = 'search'">{{ translate("搜索") }}</button>
      <button :class="{ on: view === 'favorites' }" @click="view = 'favorites'">{{ translate("收藏") }}<span v-if="favorites.length" class="count">{{ favorites.length }}</span></button>
      <button :class="{ on: view === 'library' }" @click="view = 'library'">{{ translate("已下载") }}<span v-if="library.length" class="count">{{ library.length }}</span></button>
    </div>
    <div v-show="view === 'search'" class="searchBox">
      <icon-search :size="14" class="searchIcon" />
      <input v-model="keyword" :placeholder="translate('搜索 YouTube 视频')" @keydown.enter="search()" @keydown.stop />
      <button v-if="keyword" class="clear" @click="keyword = ''"><icon-x :size="12" /></button>
    </div>

    <div v-if="view === 'library'" class="results">
      <p class="hint">{{ translate("下载过的 MP3 存在本机的音频库里，所有项目共用，再用不用重新下载。放进项目时存到「素材 › imports › youtube」。") }}</p>
      <div v-for="video in libraryVideos" :key="video.id" class="videoRow" :class="{ playing: playingId === video.id }">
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
          <div class="sub">{{ video.channel || translate("未知频道") }} · {{ formatSize(libraryById[video.id]?.size ?? 0) }}</div>
          <div v-if="playingId === video.id" class="progress" @click.stop="seek($event)"><span :style="{ width: `${progress * 100}%` }" /></div>
        </div>
        <button class="fav" :class="{ on: favoriteById[video.id] }" :title="favoriteById[video.id] ? translate('取消收藏') : translate('收藏')" @click="toggleFavorite(video)"><component :is="favoriteById[video.id] ? IconStarFilled : IconStar" :size="14" /></button>
        <div v-if="!jobs[video.id]" class="actions">
          <button class="action" :title="translate('从音频库删除')" @click="removeFromLibrary(video)"><icon-trash :size="14" /></button>
          <button class="action" :title="translate('放进素材')" @click="download(video, false)"><icon-folder-down :size="14" /></button>
          <button class="action primary" :title="translate('添加到播放头')" @click="download(video, true)"><icon-plus :size="14" /></button>
        </div>
      </div>
    </div>

    <div v-else ref="results" class="results" @scroll.passive="onScroll">
      <p v-if="view === 'favorites'" class="hint">{{ favorites.length ? translate("收藏的歌所有项目共用，不用先下载；要用时点 ⇩ 或 +。") : translate("还没有收藏：在搜索结果里点 ☆ 收藏喜欢的歌。") }}</p>
      <p v-else-if="error" class="hint error">{{ error }}</p>
      <template v-else-if="loading">
        <p class="hint">{{ translate("正在搜索…首次使用需要先下载 yt-dlp（约 24 MB），请稍等。") }}</p>
        <div v-for="n in 5" :key="n" class="videoRow skeleton"><span class="thumb" /><span class="lines"><i /><i /></span></div>
      </template>
      <p v-else-if="!videos.length" class="hint">{{ searched ? translate("没有找到视频，换个关键词试试。") : translate("搜索 YouTube，点封面试听；⇩ 下载 MP3 到素材，+ 下载后添加到播放头。请只下载你有权使用的音频。") }}</p>

      <div v-for="video in shownVideos" :key="video.id" class="videoRow" :class="{ playing: playingId === video.id }">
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
          <div class="sub"><span v-if="libraryById[video.id]" class="badge"><icon-check :size="10" />{{ translate("已下载") }}</span>{{ video.channel || translate("未知频道") }}<template v-if="video.views !== null"> · {{ formatViews(video.views) }}</template></div>
          <div v-if="playingId === video.id" class="progress" @click.stop="seek($event)"><span :style="{ width: `${progress * 100}%` }" /></div>
          <div v-if="jobs[video.id]" class="job">
            <div class="progress"><span :style="{ width: `${jobs[video.id]!.progress * 100}%` }" /></div>
            <span class="jobLabel">{{ jobs[video.id]!.label }}</span>
            <button class="jobCancel" :title="translate('取消下载')" @click="cancel(video.id)"><icon-x :size="11" /></button>
          </div>
        </div>
        <button class="fav" :class="{ on: favoriteById[video.id] }" :title="favoriteById[video.id] ? translate('取消收藏') : translate('收藏')" @click="toggleFavorite(video)"><component :is="favoriteById[video.id] ? IconStarFilled : IconStar" :size="14" /></button>
        <div v-if="!jobs[video.id]" class="actions">
          <button v-if="libraryById[video.id]" class="action" :title="translate('已下载过，放进素材')" @click="download(video, false)"><icon-folder-down :size="14" /></button>
          <button v-else class="action" :title="translate('下载 MP3 到素材')" @click="download(video, false)"><icon-download :size="14" /></button>
          <button class="action primary" :title="libraryById[video.id] ? translate('添加到播放头') : translate('下载 MP3 并添加到播放头')" @click="download(video, true)"><icon-plus :size="14" /></button>
        </div>
      </div>
      <template v-if="view === 'search' && !loading && videos.length">
        <div v-if="loadingMore" class="more"><icon-loader-2 :size="14" class="spin" />{{ translate("正在加载更多…") }}</div>
        <button v-else-if="moreError" class="more retry" :title="moreError" @click="loadMore">{{ translate("加载失败，点击重试") }}</button>
        <button v-else-if="hasMore" class="more retry" @click="loadMore">{{ translate("加载更多") }}</button>
        <div v-else class="more">{{ translate("没有更多了") }}</div>
      </template>
    </div>
    <audio ref="player" hidden @ended="playingId = ''" @timeupdate="onTime" @error="onPlayerError" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconCheck, IconDownload, IconFolderDown, IconLoader2, IconPlayerPauseFilled, IconPlayerPlayFilled, IconPlus, IconSearch, IconStar, IconStarFilled, IconTrash, IconX } from "@tabler/icons-vue";
import { t, translate } from "@toonflow/i18n/vue";
import http from "@/lib/http";

type Video = { id: string; title: string; channel: string; duration: number; views: number | null; thumbnail: string };
type Job = { id: string; phase: "running" | "completed" | "error" | "cancelled"; label: string; progress: number; error?: string };
type LibraryItem = { id: string; title: string; channel: string; duration: number; thumbnail: string; size: number; downloadedAt: number };
type SearchPage = { videos: Video[]; hasMore: boolean };
type FavoriteItem = { id: string; title: string; channel: string; duration: number; thumbnail: string; favoredAt: number };

/**
 * 剪辑面板的 YouTube 标签：经 server 的 yt-dlp 搜索、试听，把音频下载成 MP3 存进本机音频库（各项目共用，下载过的不重复下载），
 * 再交给剪辑面板放进素材。「收藏」列出收藏的歌（只记信息，不用先下载），「已下载」列出音频库。
 */
const emit = defineEmits<{ add: [video: { id: string; title: string }, place: boolean] }>();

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
const view = ref<"search" | "favorites" | "library">("search");
const favorites = ref<FavoriteItem[]>([]);
const favoriteById = computed(() => Object.fromEntries(favorites.value.map(item => [item.id, item])) as Record<string, FavoriteItem | undefined>);
const shownVideos = computed<Video[]>(() => view.value === "favorites" ? favorites.value.map(item => ({ ...item, views: null })) : loading.value ? [] : videos.value);
const library = ref<LibraryItem[]>([]);
const libraryById = computed(() => Object.fromEntries(library.value.map(item => [item.id, item])) as Record<string, LibraryItem | undefined>);
const libraryVideos = computed<Video[]>(() => library.value.map(item => ({ ...item, views: null })));
const blobUrls: string[] = [];
const results = ref<HTMLElement>();
const hasMore = ref(false);
const loadingMore = ref(false);
const moreError = ref("");
let searchedKeyword = "";
let page = 1;
let token = 0;
let disposed = false;

async function loadLibrary() {
  try {
    library.value = await http<LibraryItem[]>({ method: "GET", url: "/api/youtube/library" });
  } catch {
    // 读不到音频库时只是没有「已下载」标记，不影响搜索。
  }
}
void loadLibrary();

async function loadFavorites() {
  try {
    favorites.value = await http<FavoriteItem[]>({ method: "GET", url: "/api/youtube/favorites" });
  } catch {
    // 读不到收藏时只是没有星标，不影响搜索。
  }
}
void loadFavorites();

/** 收藏 / 取消收藏：先改界面，失败再改回来。 */
async function toggleFavorite(video: Video) {
  const on = !favoriteById.value[video.id];
  const before = favorites.value;
  const { id, title, channel, duration, thumbnail } = video;
  favorites.value = on ? [{ id, title, channel, duration, thumbnail, favoredAt: Date.now() }, ...before] : before.filter(item => item.id !== id);
  try {
    await http({ method: "POST", url: "/api/youtube/favorite", data: { id, title, channel, duration, on } });
  } catch (e) {
    favorites.value = before;
    ElMessage.error(e instanceof Error ? e.message : translate("收藏失败"));
  }
}

/** 试听地址：音频库里有的直接播本机文件（接口要带请求头，先取成 Blob），否则向 server 要直链。 */
async function previewSource(video: Video) {
  if (libraryById.value[video.id]) {
    const response = await fetch(`/api/youtube/file?id=${encodeURIComponent(video.id)}`, { headers: { "x-toonflow-workspace": "1" } });
    if (!response.ok) throw new Error(translate("试听失败"));
    const url = URL.createObjectURL(await response.blob());
    blobUrls.push(url);
    return url;
  }
  return (await http<{ url: string }>({ method: "POST", url: "/api/youtube/preview", data: { id: video.id }, timeout: 120000 })).url;
}

async function search() {
  const kw = keyword.value.trim();
  if (!kw) return;
  const mine = ++token;
  loading.value = true;
  error.value = "";
  searched.value = true;
  searchedKeyword = kw;
  page = 1;
  hasMore.value = false;
  moreError.value = "";
  results.value?.scrollTo({ top: 0 });
  try {
    const result = await http<SearchPage>({ method: "POST", url: "/api/youtube/search", data: { keyword: kw, page: 1 }, timeout: 400000 });
    if (mine !== token) return;
    videos.value = result.videos;
    hasMore.value = result.hasMore;
  } catch (e) {
    if (mine !== token) return;
    videos.value = [];
    error.value = e instanceof Error ? e.message : translate("搜索失败");
  } finally {
    if (mine === token) loading.value = false;
  }
  void fillPanel();
}

/** 下一页结果接在后面，已有的视频不重复。 */
async function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value || !searchedKeyword) return;
  const mine = token;
  loadingMore.value = true;
  moreError.value = "";
  try {
    const result = await http<SearchPage>({ method: "POST", url: "/api/youtube/search", data: { keyword: searchedKeyword, page: page + 1 }, timeout: 400000 });
    if (mine !== token) return;
    page++;
    const seen = new Set(videos.value.map(video => video.id));
    videos.value = [...videos.value, ...result.videos.filter(video => !seen.has(video.id))];
    hasMore.value = result.hasMore;
  } catch (e) {
    if (mine === token) moreError.value = e instanceof Error ? e.message : translate("加载失败");
  } finally {
    if (mine === token) loadingMore.value = false;
  }
  void fillPanel();
}

const nearBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 160;

function onScroll() {
  if (view.value === "search" && results.value && nearBottom(results.value)) void loadMore();
}

// 面板很高、一页填不满时没有滚动条，直接接着加载。
async function fillPanel() {
  await nextTick();
  if (!moreError.value && results.value && view.value === "search" && nearBottom(results.value)) void loadMore();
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
      url = await previewSource(video);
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

async function download(video: Video, place: boolean) {
  if (jobs[video.id]) return;
  try {
    const { id, title, channel, duration } = video;
    jobs[video.id] = await http<Job>({ method: "POST", url: "/api/youtube/download", data: { id, title, channel, duration }, timeout: 30000 });
    let job = jobs[video.id]!;
    while (job.phase === "running" && !disposed) {
      await wait(800);
      job = await http<Job>({ method: "GET", url: "/api/youtube/job", params: { id: job.id } });
      if (jobs[video.id]) jobs[video.id] = job;
    }
    if (disposed || job.phase === "cancelled") return;
    if (job.phase === "error") throw new Error(job.error || translate("下载失败"));
    if (!libraryById.value[video.id]) void loadLibrary();
    emit("add", { id: video.id, title: video.title }, place);
  } catch (e) {
    if (!disposed) ElMessage.error(e instanceof Error ? e.message : translate("下载失败"));
  } finally {
    delete jobs[video.id];
  }
}

async function removeFromLibrary(video: Video) {
  try {
    await ElMessageBox.confirm(t`从音频库删除「${video.title}」？已放进项目素材的那份不受影响。`, translate("删除"), { type: "warning" });
  } catch {
    return;
  }
  try {
    if (playingId.value === video.id) { player.value?.pause(); playingId.value = ""; }
    previewUrls.delete(video.id);
    await http({ method: "POST", url: "/api/youtube/remove", data: { id: video.id } });
    library.value = library.value.filter(item => item.id !== video.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : translate("删除失败"));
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

const formatSize = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
const formatViews = (views: number) => t`${new Intl.NumberFormat(undefined, { notation: "compact" }).format(views)} 次观看`;

onBeforeUnmount(() => {
  disposed = true;
  player.value?.pause();
  blobUrls.forEach(url => URL.revokeObjectURL(url));
  for (const job of Object.values(jobs)) void http({ method: "POST", url: "/api/youtube/cancel", data: { id: job.id } }).catch(() => undefined);
});
</script>

<style lang="scss">
.youtubeLibrary {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;

  .viewTabs {
    display: flex;
    gap: 4px;
    margin: 8px 12px 0;

    button { display: inline-flex; align-items: center; gap: 4px; padding: 3px 10px; border: none; border-radius: 12px; background: none; color: var(--el-text-color-secondary); font-size: 12px; cursor: pointer; }
    button.on { background: var(--el-fill-color); color: var(--el-text-color-primary); font-weight: 500; }
    .count { padding: 0 5px; border-radius: 8px; background: var(--el-fill-color-darker); font-size: 10px; line-height: 15px; }
  }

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
  .more { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; padding: 10px 0 4px; border: none; background: none; color: var(--el-text-color-secondary); font-size: 11px;
    .spin { animation: youtubeSpin 1s linear infinite; }
  }
  .more.retry { color: var(--el-color-primary); cursor: pointer; }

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
    .badge { display: inline-flex; align-items: center; gap: 2px; margin-right: 5px; padding: 0 4px; border-radius: 3px; background: var(--el-color-success-light-9); color: var(--el-color-success); font-size: 10px; line-height: 15px; vertical-align: 1px; }
    .sub { margin-top: 2px; overflow: hidden; color: var(--el-text-color-secondary); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
    .progress { position: relative; flex: 1; height: 3px; margin-top: 5px; border-radius: 2px; background: var(--el-fill-color-darker); cursor: pointer;
      span { position: absolute; inset: 0 auto 0 0; border-radius: 2px; background: var(--el-color-primary); transition: width 0.3s; }
    }
    .job { display: flex; align-items: center; gap: 6px;
      .progress { cursor: default; }
      .jobLabel { flex-shrink: 0; margin-top: 4px; color: var(--el-text-color-secondary); font-size: 10px; }
      .jobCancel { display: flex; flex-shrink: 0; margin-top: 4px; padding: 2px; border: none; border-radius: 50%; background: var(--el-fill-color-darker); color: var(--el-text-color-secondary); cursor: pointer; }
    }

    .fav { display: flex; flex-shrink: 0; padding: 3px; border: none; background: none; color: var(--el-text-color-placeholder); cursor: pointer; opacity: 0; transition: opacity 0.15s; }
    .fav.on { color: var(--el-color-warning); opacity: 1; }
    &:hover .fav { opacity: 1; }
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

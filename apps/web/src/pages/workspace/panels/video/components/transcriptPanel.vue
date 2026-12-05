<template>
  <div class="transcriptPanel" tabindex="0" @keydown="onKey">
    <div class="transcriptHead">
      <b>文稿</b>
      <span v-if="target" class="transcriptClip" :title="target.src">{{ fileName(target.src) }}</span>
      <span class="spacer" />
      <el-select v-model="whisperLanguage" size="small" class="transcriptPick" title="口语语言">
        <el-option v-for="item in whisperLanguages" :key="item.value" :label="translate(item.label)" :value="item.value" />
      </el-select>
      <el-select v-if="readyModels.length > 1" v-model="whisperModel" size="small" class="transcriptPick" title="识别模型">
        <el-option :label="translate('自动')" value="" />
        <el-option v-for="item in readyModels" :key="item.id" :label="item.id" :value="item.id" />
      </el-select>
    </div>

    <div v-if="!status" class="transcriptEmpty">{{ statusError || translate("正在读取转写组件…") }}</div>
    <div v-else-if="!installed" class="transcriptSetup">
      <p>逐词转写在本机运行 whisper.cpp，不上传音频，不需要 API Key。首次使用请安装命令行与一个识别模型（装在 Toonflow 数据目录的 whisper 文件夹）。</p>
      <template v-if="status.installable || status.cli">
        <el-radio-group v-model="installModel" class="modelChoices" :disabled="installing">
          <el-radio v-for="item in status.models" :key="item.id" :value="item.id">
            <b>{{ item.id }}</b> · {{ item.size }} · {{ translate(item.note) }}<span v-if="item.ready"> ✓</span>
          </el-radio>
        </el-radio-group>
        <div v-if="installing" class="installProgress">
          <span>{{ translate(status.install.label) }}{{ status.install.total ? ` ${megabytes(status.install.received)} / ${megabytes(status.install.total)} MB` : status.install.received ? ` ${megabytes(status.install.received)} MB` : "" }}</span>
          <el-progress v-if="status.install.total" :percentage="Math.round(status.install.received / status.install.total * 100)" :strokeWidth="6" />
          <el-button size="small" @click="cancelInstall">取消</el-button>
        </div>
        <el-button v-else type="primary" size="small" @click="install">安装（{{ status.models.find(item => item.id === installModel)?.size }}）</el-button>
        <p v-if="status.install.phase === 'error'" class="transcriptError">{{ status.install.error }}</p>
      </template>
      <p v-else class="transcriptError">当前系统不支持一键安装：请把 whisper-cli 放进 PATH，并把 ggml 模型放到 {{ status.directory }}/models。</p>
    </div>
    <div v-else-if="!target" class="transcriptEmpty">在时间线上选中一个有对白的视频或音频片段。</div>
    <div v-else-if="!words" class="transcriptEmpty">
      <template v-if="job">
        <span>{{ translate(job.label) }} {{ job.progress }}%</span>
        <el-progress :percentage="job.progress" :strokeWidth="6" :showText="false" />
        <el-button size="small" @click="job.controller.abort()">取消</el-button>
      </template>
      <template v-else>
        <el-button type="primary" size="small" @click="transcribe(false)"><icon-file-text :size="14" />&nbsp;逐词转写</el-button>
        <span>转写后可以像改文档一样剪视频：选中文字按 Delete 删除对应的画面和声音。</span>
        <p v-if="error" class="transcriptError">{{ error }}</p>
      </template>
    </div>
    <template v-else>
      <div class="transcriptTools">
        <el-button size="small" type="danger" plain :disabled="!picked.size" title="删除选中文字对应的画面与声音（Delete）" @click="cutPicked">删除所选{{ picked.size ? ` ${picked.size}` : "" }}</el-button>
        <el-button size="small" title="删除嗯、呃、um 等口癖与紧接着重复的词组" @click="clean(true, true)">清理口癖与重复</el-button>
        <span class="spacer" />
        <button class="iconButton" title="重新转写（换语言或模型后）" @click="transcribe(true)"><icon-refresh :size="14" /></button>
        <button class="iconButton" title="复制保留的文稿" @click="copyText"><icon-copy :size="14" /></button>
      </div>
      <div class="transcriptTools">
        <el-select v-model="captionPreset" size="small" class="transcriptPick" title="字幕样式">
          <el-option v-for="(item, key) in captionPresets" :key="key" :label="translate(item.label)" :value="key" />
        </el-select>
        <el-checkbox :model-value="captionKaraoke === '1'" size="small" title="念到的字换颜色（卡拉 OK）" @change="value => captionKaraoke = value ? '1' : ''">逐词高亮</el-checkbox>
        <el-button size="small" type="primary" plain title="按保留的对白生成字幕，替换第一条文字轨的字幕" @click="captions">生成字幕</el-button>
      </div>
      <div class="transcriptWords" @pointerup="dragging = false" @pointerleave="dragging = false">
        <p v-for="(paragraph, row) in paragraphs" :key="row">
          <span v-for="index in paragraph" :key="index" class="word" :data-index="index"
            :class="{ removed: times[index] === null, picked: picked.has(index), current: index === current, latin: !cjk.test(words[index].text) }"
            :title="`${words[index].start.toFixed(2)}s`" @pointerdown="down(index, $event)" @pointerenter="enter(index)">{{ words[index].text }}</span>
        </p>
      </div>
      <div class="transcriptFoot">{{ keptCount }} / {{ words.length }} 个词保留 · 点击跳转，拖动或 Shift 点击选择，Delete 删除，Ctrl+Z 撤销</div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { ElMessage } from "element-plus";
import { t, translate } from "@toonflow/i18n/vue";
import type { VideoClip, VideoDoc } from "../types";
import type { History } from "../useHistory";
import type { Media } from "../media";
import { fileName } from "../timeline";
import { applyOps } from "../agentOps";
import { removeWords, sourceGroup, wordTimes, type Word } from "../transcript";
import { captionPresets } from "../presets";
import { cancelWhisperInstall, captionKaraoke, captionPreset, installWhisper, whisperLanguage, whisperLanguages, whisperModel, whisperStatus, type WhisperStatus } from "../whisper";

/** 逐词文稿：转写选中片段的素材，按词删减（删词即剪）、清理口癖、生成字幕。 */
const props = defineProps<{ history: History<VideoDoc>; selection: string[]; time: number; media: Media }>();
const emit = defineEmits<{ seek: [time: number] }>();

const cjk = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
const status = ref<WhisperStatus | null>(null);
const statusError = ref("");
const installModel = ref("small");
const transcripts = shallowRef(new Map<string, Word[]>());
const job = ref<{ label: string; progress: number; controller: AbortController } | null>(null);
const error = ref("");
const picked = ref(new Set<number>());
const dragging = ref(false);
let anchor: number | null = null;
let poll: ReturnType<typeof setTimeout> | undefined;

const doc = computed(() => props.history.content.value);
const readyModels = computed(() => status.value?.models.filter(item => item.ready) ?? []);
const installed = computed(() => !!status.value?.cli && readyModels.value.length > 0);
const installing = computed(() => status.value?.install.phase === "running");
const audible = (clip: VideoClip) => clip.kind === "video" || clip.kind === "audio";

// 记住素材与轨道：删词后片段会被切开、换 id，文稿仍然对着同一个素材。
const remembered = ref<{ src: string; track: string } | null>(null);
watch(() => props.selection, ids => {
  const clip = doc.value.clips.find(item => ids.includes(item.id) && audible(item));
  if (clip) remembered.value = { src: clip.src, track: clip.track };
}, { immediate: true });
const target = computed(() => {
  const value = remembered.value;
  return value ? doc.value.clips.find(item => item.src === value.src && item.track === value.track) ?? null : null;
});
const words = computed(() => target.value ? transcripts.value.get(target.value.src) ?? null : null);
const times = computed(() => target.value && words.value ? wordTimes(doc.value, target.value.id, words.value) : []);
const keptCount = computed(() => times.value.filter(time => time !== null).length);
watch(() => target.value?.src, () => { picked.value = new Set(); anchor = null; });

const paragraphs = computed(() => {
  const list = words.value ?? [];
  const rows: number[][] = [];
  let row: number[] = [];
  list.forEach((word, index) => {
    row.push(index);
    const next = list[index + 1];
    if (!next || /[。！？!?]$/u.test(word.text) || (/[.]$/.test(word.text) && row.length > 6) || next.start - word.end > 1.2) {
      rows.push(row);
      row = [];
    }
  });
  return rows;
});

const current = computed(() => {
  const list = words.value;
  if (!list) return -1;
  for (let index = list.length - 1; index >= 0; index--) {
    const at = times.value[index];
    if (at !== null && at !== undefined && at <= props.time + 1e-3) return props.time < at + (list[index].end - list[index].start) + 0.05 ? index : -1;
  }
  return -1;
});

const megabytes = (bytes: number) => (bytes / 1048576).toFixed(0);

async function refreshStatus() {
  clearTimeout(poll);
  try {
    status.value = await whisperStatus();
    statusError.value = "";
    if (status.value.install.phase === "running") poll = setTimeout(refreshStatus, 1000);
  } catch (reason) {
    statusError.value = reason instanceof Error ? reason.message : String(reason);
  }
}

async function install() {
  try {
    status.value = await installWhisper(installModel.value);
    poll = setTimeout(refreshStatus, 800);
  } catch (reason) {
    ElMessage.error(reason instanceof Error ? reason.message : String(reason));
  }
}

async function cancelInstall() {
  status.value = await cancelWhisperInstall().catch(() => status.value);
}

async function transcribe(fresh: boolean) {
  const clip = target.value;
  if (!clip || job.value) return;
  const controller = new AbortController();
  job.value = { label: "准备", progress: 0, controller };
  error.value = "";
  try {
    const result = await props.media.transcriptOf(clip.src, controller.signal, (progress, label) => {
      if (job.value) Object.assign(job.value, { progress, label });
    }, fresh);
    transcripts.value = new Map(transcripts.value).set(clip.src, result);
    picked.value = new Set();
    if (!result.length) ElMessage.warning(translate("没有识别到对白"));
  } catch (reason) {
    if (!controller.signal.aborted) error.value = reason instanceof Error ? reason.message : String(reason);
    if (/WHISPER_REQUIRED|安装/.test(error.value)) await refreshStatus();
  } finally {
    job.value = null;
  }
}

function down(index: number, event: PointerEvent) {
  if (event.button !== 0) return;
  if (event.shiftKey && anchor !== null) return select(anchor, index);
  if (event.ctrlKey || event.metaKey) {
    const next = new Set(picked.value);
    if (!next.delete(index)) next.add(index);
    picked.value = next;
    anchor = index;
    return;
  }
  anchor = index;
  dragging.value = true;
  picked.value = new Set([index]);
  const at = times.value[index];
  if (at !== null && at !== undefined) emit("seek", at);
}

function enter(index: number) {
  if (dragging.value && anchor !== null) select(anchor, index);
}

function select(from: number, to: number) {
  const [a, b] = from < to ? [from, to] : [to, from];
  picked.value = new Set(Array.from({ length: b - a + 1 }, (_, offset) => a + offset));
}

function cutPicked() {
  const clip = target.value;
  if (!clip || !words.value || !picked.value.size) return;
  const result = removeWords(props.history.content.value, clip.id, words.value, picked.value);
  if (!result.removed) return ElMessage.info(translate("所选文字已不在时间线上"));
  props.history.set(result.doc);
  picked.value = new Set();
  ElMessage.success(t`已删除 ${result.removed} 秒`);
}

function clean(fillers: boolean, repeats: boolean) {
  const clip = target.value;
  if (!clip || !words.value) return;
  const base = props.history.content.value;
  const result = applyOps(base, [{ op: "cleanSpeech", id: clip.id, fillers, repeats }], new Map(), new Map([[0, words.value]]));
  if (result.doc === base) return ElMessage.info(translate("没有找到口癖或重复"));
  props.history.set(result.doc);
  ElMessage.success(result.notes.join("；"));
}

function captions() {
  const clip = target.value;
  if (!clip || !words.value) return;
  const base = props.history.content.value;
  const ids = sourceGroup(base, clip.id).map(item => item.id);
  const result = applyOps(base, [{ op: "speechSubtitles", ids, preset: captionPreset.value in captionPresets ? captionPreset.value : undefined, karaoke: captionKaraoke.value === "1" }], new Map(), new Map([[0, new Map(ids.map(id => [id, words.value!]))]]));
  props.history.set(result.doc);
  ElMessage.success(result.notes.join("；"));
}

async function copyText() {
  const list = words.value ?? [];
  const text = paragraphs.value.map(row => row.filter(index => times.value[index] !== null)
    .reduce((line, index) => !line || cjk.test(list[index].text[0] ?? "") || cjk.test(line.at(-1) ?? "") ? line + list[index].text : `${line} ${list[index].text}`, ""))
    .filter(Boolean).join("\n");
  await navigator.clipboard.writeText(text);
  ElMessage.success(translate("已复制"));
}

function onKey(event: KeyboardEvent) {
  if (!words.value) return;
  if ((event.key === "Delete" || event.key === "Backspace") && picked.value.size) cutPicked();
  else if (event.key === "Escape" && picked.value.size) picked.value = new Set();
  else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") select(0, words.value.length - 1);
  else return;
  event.preventDefault();
  event.stopPropagation();
}

onMounted(refreshStatus);
onBeforeUnmount(() => {
  clearTimeout(poll);
  job.value?.controller.abort();
});
</script>

<style lang="scss">
.transcriptPanel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  outline: none;

  .transcriptHead, .transcriptTools { display: flex; align-items: center; gap: 6px; padding: 8px 10px; }
  .transcriptHead { border-bottom: 1px solid var(--el-border-color-lighter); }
  .transcriptTools { flex-wrap: wrap; padding-bottom: 4px; }
  .transcriptClip { overflow: hidden; color: var(--el-text-color-secondary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  .spacer { flex: 1; }
  .transcriptPick { width: 92px; }
  .transcriptEmpty, .transcriptSetup { display: flex; flex-direction: column; gap: 10px; padding: 14px 12px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
  .transcriptSetup p { margin: 0; }
  .modelChoices { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .installProgress { display: flex; flex-direction: column; gap: 6px; }
  .transcriptError { margin: 0; color: var(--el-color-danger); word-break: break-all; }
  .transcriptWords {
    flex: 1;
    min-height: 0;
    padding: 4px 12px 12px;
    overflow: auto;
    font-size: 14px;
    line-height: 1.9;
    user-select: none;

    p { margin: 0 0 8px; }
  }
  .word { padding: 1px 0; border-radius: 3px; cursor: pointer; }
  .word.latin { margin-right: 0.3em; }
  .word:hover { background: var(--el-fill-color); }
  .word.current { background: var(--el-color-primary-light-8); color: var(--el-color-primary); }
  .word.picked { background: var(--el-color-danger-light-8); }
  .word.removed { color: var(--el-text-color-disabled); text-decoration: line-through; }
  .transcriptFoot { padding: 6px 12px; border-top: 1px solid var(--el-border-color-lighter); color: var(--el-text-color-secondary); font-size: 11px; }
  .iconButton { display: inline-flex; padding: 4px; border: none; border-radius: 4px; background: none; color: var(--el-text-color-regular); cursor: pointer; }
  .iconButton:hover { background: var(--el-fill-color-light); }
}
</style>

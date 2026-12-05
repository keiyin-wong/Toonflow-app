<template>
  <div class="inspectorHead">{{ translate("手机界面") }} · {{ kindName }} · {{ track.name }}</div>
  <div class="inspectorScroll">
    <inspectorSection title="内容">
      <template v-if="template.kind === 'post'">
        <fieldRow label="平台" kind="pick" :value="template.platform" :options="[{ value: 'ig', label: 'Instagram' }, { value: 'xhs', label: translate('小红书') }]" @change="value => setTemplate({ platform: value as 'ig' | 'xhs' })" />
        <fieldRow label="动作" kind="pick" :value="template.motion" :options="motionOptions" @change="value => setTemplate({ motion: value as 'carousel' | 'swipe' | 'scroll' })" />
        <el-checkbox :modelValue="!!template.like" size="small" @change="value => setTemplate({ like: Boolean(value) || undefined })">双击点赞（每条帖子弹出爱心）</el-checkbox>
        <el-checkbox :modelValue="!!template.dark" size="small" @change="value => setTemplate({ dark: Boolean(value) || undefined })">深色模式</el-checkbox>
        <div v-for="(post, index) in template.posts" :key="index" class="templateItem">
          <div class="templateItemHead">
            <span>{{ template.motion === "carousel" ? t`第 ${index + 1} 张` : t`第 ${index + 1} 条` }}</span>
            <span class="spacer" />
            <el-button size="small" text :disabled="template.posts.length < 2" @click="setPosts(template.posts.filter((_, i) => i !== index))">删除</el-button>
          </div>
          <template v-if="template.motion !== 'carousel' || index === 0">
            <el-input :modelValue="post.user" size="small" :placeholder="translate('用户名')" @keydown.stop @change="value => setPost(index, { user: value })" />
            <el-input :modelValue="post.caption" size="small" type="textarea" :rows="2" :placeholder="translate('文案')" @keydown.stop @change="value => setPost(index, { caption: value })" />
            <el-input :modelValue="post.likes" size="small" :placeholder="translate('点赞数，如 2.3万')" @keydown.stop @change="value => setPost(index, { likes: value })" />
            <imagePick label="头像" :path="post.avatar" @pick="path => setPost(index, { avatar: path })" />
          </template>
          <imagePick label="图片" :path="post.image" @pick="path => setPost(index, { image: path })" />
        </div>
        <el-button size="small" @click="setPosts([...template.posts, { ...template.posts[template.posts.length - 1]!, image: undefined }])">＋ {{ template.motion === "carousel" ? translate("加一张图") : translate("加一条帖子") }}</el-button>
        <p class="fieldHint">每条帖子平均停留，时长越长滑得越慢。</p>
      </template>

      <template v-else-if="template.kind === 'chat'">
        <fieldRow label="样式" kind="pick" :value="template.app" :options="[{ value: 'wechat', label: translate('微信') }, { value: 'ig', label: translate('IG 私信') }]" @change="value => setTemplate({ app: value as 'wechat' | 'ig' })" />
        <el-input :modelValue="template.title" size="small" :placeholder="translate('对方名字')" @keydown.stop @change="value => setTemplate({ title: value })" />
        <el-input :modelValue="template.time ?? ''" size="small" :placeholder="translate('顶部时间（可选），如 晚上 11:42')" @keydown.stop @change="value => setTemplate({ time: value || undefined })" />
        <el-checkbox :modelValue="!!template.dark" size="small" @change="value => setTemplate({ dark: Boolean(value) || undefined })">深色模式</el-checkbox>
        <imagePick label="对方头像" :path="template.avatar" @pick="path => setTemplate({ avatar: path })" />
        <imagePick label="我的头像" :path="template.myAvatar" @pick="path => setTemplate({ myAvatar: path })" />
        <el-input :modelValue="chatText" type="textarea" :rows="8" @keydown.stop @change="value => setTemplate({ messages: parseChat(value) })" />
        <p class="fieldHint">每行一条，以“我：”或“对方：”开头；“[图片]路径”发图片；行尾“@3.5”指定第 3.5 秒出现，否则均匀分布。对方消息前一秒显示“正在输入”。</p>
      </template>

      <template v-else-if="template.kind === 'notify'">
        <el-input :modelValue="template.app" size="small" :placeholder="translate('应用名，如 微信、短信、抖音')" @keydown.stop @change="value => setTemplate({ app: value })" />
        <el-input :modelValue="template.title" size="small" :placeholder="translate('标题（发送人）')" @keydown.stop @change="value => setTemplate({ title: value })" />
        <el-input :modelValue="template.body" size="small" type="textarea" :rows="2" :placeholder="translate('内容')" @keydown.stop @change="value => setTemplate({ body: value })" />
        <imagePick label="图标" :path="template.icon" @pick="path => setTemplate({ icon: path })" />
        <p class="fieldHint">叠在画面上方：开头从顶部滑下，结尾收回。</p>
      </template>

      <template v-else-if="template.kind === 'trending'">
        <el-input :modelValue="template.title ?? ''" size="small" :placeholder="translate('标题，默认 微博热搜')" @keydown.stop @change="value => setTemplate({ title: value || undefined })" />
        <el-input :modelValue="trendText" type="textarea" :rows="8" @keydown.stop @change="value => setTemplate({ items: parseTrends(value) })" />
        <p class="fieldHint">每行一条：内容 | 标签（爆、沸、热、新，可空）| 热度（可空）。</p>
        <fieldRow label="高亮第几条" kind="number" :step="1" :min="0" :max="template.items.length" :value="template.highlight === undefined ? 0 : template.highlight + 1" @change="value => setTemplate({ highlight: value >= 1 ? Math.round(value) - 1 : undefined })" />
        <el-checkbox :modelValue="!!template.dark" size="small" @change="value => setTemplate({ dark: Boolean(value) || undefined })">深色模式</el-checkbox>
      </template>

      <template v-else-if="template.kind === 'call'">
        <el-input :modelValue="template.name" size="small" :placeholder="translate('来电人')" @keydown.stop @change="value => setTemplate({ name: value })" />
        <el-input :modelValue="template.subtitle" size="small" :placeholder="translate('副标题，如 邀请你语音通话…')" @keydown.stop @change="value => setTemplate({ subtitle: value })" />
        <imagePick label="头像" :path="template.avatar" @pick="path => setTemplate({ avatar: path })" />
      </template>

      <template v-else>
        <fieldRow label="机身颜色" kind="color" :value="template.color" :history="history" @live="value => liveTemplate({ color: value })" />
        <el-checkbox :modelValue="template.background === 'transparent'" size="small" @change="value => setTemplate({ background: value ? 'transparent' : '#000000' })">外框四周透明（露出下层画面）</el-checkbox>
        <fieldRow v-if="template.background !== 'transparent'" label="四周颜色" kind="color" :value="template.background" :history="history" @live="value => liveTemplate({ background: value })" />
        <p class="fieldHint">右键画面片段选“放进手机外框”，画面会缩进屏幕。</p>
      </template>
    </inspectorSection>

    <inspectorSection title="时间">
      <el-checkbox :modelValue="!!text.hidden" size="small" @change="value => set({ hidden: Boolean(value) || undefined })">隐藏</el-checkbox>
      <fieldRow label="开始于" kind="number" suffix="s" :value="text.start" :min="0" @change="value => set({ start: value })" />
      <fieldRow label="时长" kind="number" suffix="s" :value="text.duration" :min="minSeconds" @change="value => set({ duration: value })" />
      <fieldRow label="淡入" kind="number" suffix="s" :value="text.fadeIn ?? 0" :min="0" @change="value => set({ fadeIn: value || undefined })" />
      <fieldRow label="淡出" kind="number" suffix="s" :value="text.fadeOut ?? 0" :min="0" @change="value => set({ fadeOut: value || undefined })" />
      <fieldRow label="滑入" kind="pick" :value="text.motionIn ?? 'none'" :options="slideOptions" @change="value => set({ motionIn: value === 'none' ? undefined : value as VideoTextMotion })" />
      <fieldRow label="滑出" kind="pick" :value="text.motionOut ?? 'none'" :options="slideOptions" @change="value => set({ motionOut: value === 'none' ? undefined : value as VideoTextMotion })" />
    </inspectorSection>
  </div>
</template>

<script setup lang="ts">
import { computed, defineComponent, h, inject, ref } from "vue";
import { ElButton, ElMessage } from "element-plus";
import { t, translate } from "@toonflow/i18n/vue";
import type { TemplateMessage, TemplatePost, TemplateTrend, VideoDoc, VideoTemplate, VideoText, VideoTextMotion } from "../types";
import type { History } from "../useHistory";
import type { Media } from "../media";
import { motionLabels } from "../labels";
import { templateNames } from "../phoneUi";
import { fileName, minSeconds, patchTexts } from "../timeline";
import fieldRow from "./fieldRow.vue";
import inspectorSection from "./inspectorSection.vue";

// 手机界面模板的内容编辑：帖子、聊天、通知、热搜、来电与手机外框。
const props = defineProps<{ text: VideoText & { template: VideoTemplate }; history: History<VideoDoc> }>();
const media = inject<Media>("videoMedia")!;
const template = computed(() => props.text.template);
const track = computed(() => props.history.content.value.tracks.find(item => item.id === props.text.track) ?? { name: "" });
const kindName = computed(() => {
  const value = template.value;
  const name = value.kind === "post" ? (value.platform === "xhs" ? "xhs" : value.motion === "carousel" ? "igCarousel" : value.motion === "swipe" ? "igSwipe" : "igFeed")
    : value.kind === "chat" ? (value.app === "wechat" ? "wechat" : "igChat") : value.kind;
  return translate(templateNames[name] ?? name);
});
const motionOptions = [
  { value: "carousel", label: translate("帖内多图左右滑") }, { value: "swipe", label: translate("整条帖子左右滑") }, { value: "scroll", label: translate("信息流上下刷") },
];
const slideOptions = computed(() => Object.entries(motionLabels).map(([value, label]) => ({ value, label: translate(label) })));

const set = (patch: Partial<VideoText>) => props.history.set(patchTexts(props.history.content.value, [props.text.id], () => patch));
const setTemplate = (patch: Record<string, unknown>) => set({ template: { ...template.value, ...patch } as VideoTemplate });
const liveTemplate = (patch: Record<string, unknown>) => props.history.live(patchTexts(props.history.content.value, [props.text.id], item => ({ template: { ...item.template!, ...patch } as VideoTemplate })));
const setPosts = (posts: TemplatePost[]) => setTemplate({ posts });
function setPost(index: number, patch: Partial<TemplatePost>) {
  if (template.value.kind !== "post") return;
  setPosts(template.value.posts.map((post, i) => (i === index ? { ...post, ...patch } : post)));
}

// 聊天：每行“我：…”或“对方：…”，“[图片]路径”为图片，行尾“@秒”指定出现时间。
const chatText = computed(() => template.value.kind !== "chat" ? "" : template.value.messages
  .map(message => `${message.from === "me" ? "我" : "对方"}：${message.image ? `[图片]${message.image}` : message.text}${message.at !== undefined ? ` @${message.at}` : ""}`).join("\n"));
function parseChat(value: string): TemplateMessage[] {
  return value.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const match = /^(我|me|对方|them|ta|他|她)\s*[：:]\s*(.*)$/i.exec(line);
    const from: TemplateMessage["from"] = match && /^(我|me)$/i.test(match[1]!) ? "me" : "them";
    let body = match ? match[2]! : line;
    let at: number | undefined;
    const timed = /\s@(\d+(?:\.\d+)?)$/.exec(body);
    if (timed) {
      at = Number(timed[1]);
      body = body.slice(0, timed.index).trim();
    }
    const image = /^\[图片\]\s*(.+)$/.exec(body)?.[1];
    return { from, text: image ? "" : body, ...(image && { image }), ...(at !== undefined && { at }) };
  });
}

const trendText = computed(() => template.value.kind !== "trending" ? "" : template.value.items.map(item => [item.text, item.tag ?? "", item.heat ?? ""].join(" | ").replace(/( \| )+$/, "")).join("\n"));
function parseTrends(value: string): TemplateTrend[] {
  return value.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const [text = "", tag = "", heat = ""] = line.split("|").map(part => part.trim());
    return { text, tag: (["爆", "沸", "热", "新"].includes(tag) ? tag : "") as TemplateTrend["tag"], ...(heat && { heat }) };
  });
}

/** 图片字段：显示文件名，从本机选择（导入工作区）或清除。 */
const imagePick = defineComponent({
  props: { label: { type: String, required: true }, path: { type: String, default: undefined } },
  emits: { pick: (_path: string | undefined) => true },
  setup(itemProps, { emit }) {
    const input = ref<HTMLInputElement>();
    async function choose(event: Event) {
      const element = event.target as HTMLInputElement;
      const file = element.files?.[0];
      element.value = "";
      if (!file) return;
      try {
        emit("pick", await media.importFile(file));
      } catch (error) {
        ElMessage.error(error instanceof Error ? error.message : String(error));
      }
    }
    return () => h("div", { class: "imagePick" }, [
      h("span", { class: "imagePickLabel" }, translate(itemProps.label)),
      h("span", { class: "imagePickName", title: itemProps.path ?? "" }, itemProps.path ? fileName(itemProps.path) : translate("未设置")),
      h(ElButton, { size: "small", text: true, onClick: () => input.value?.click() }, () => translate("选择…")),
      itemProps.path ? h(ElButton, { size: "small", text: true, onClick: () => emit("pick", undefined) }, () => translate("清除")) : null,
      h("input", { ref: input, type: "file", accept: "image/*", hidden: true, onChange: choose }),
    ]);
  },
});
</script>

<style scoped>
.templateItem { display: flex; flex-direction: column; gap: 4px; padding: 6px; margin: 4px 0; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.templateItemHead { display: flex; align-items: center; font-size: 12px; color: var(--el-text-color-secondary); }
.spacer { flex: 1; }
:deep(.imagePick) { display: flex; align-items: center; gap: 6px; font-size: 12px; min-height: 24px; }
:deep(.imagePickLabel) { color: var(--el-text-color-secondary); flex: 0 0 auto; }
:deep(.imagePickName) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, writeFile } from "@toonflow/file";
import { z } from "zod";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { CanvasContext } from "@toonflow/tools-scaffold/runtime";
import { importMedia, listExports, listMedia } from "./videoMedia";

// 剪辑面板（工作区「剪辑」）给 Agent 的操作：经画布通道发到页面，由剪辑面板执行，改动进入撤销记录。
const seconds = z.number().finite().min(0).max(86400);
const itemId = z.string().min(1).max(64);
const itemIds = z.array(itemId).min(1).max(200);
const path = z.string().trim().min(1).max(4096);
const transitionKinds = [
  "dissolve", "dipBlack", "dipWhite", "dipColor", "flash", "leak", "whip", "blink", "wipe", "softWipe", "lineWipe", "pageCurl", "push", "slide", "zoom", "circle", "glitch", "spin",
  "lumaBlend", "rackFocus", "burn", "impact", "windup", "radialBlur",
] as const;
const templates = ["igCarousel", "igSwipe", "igFeed", "xhs", "wechat", "igChat", "notify", "trending", "call", "frame"] as const;
const imagePath = path.describe("工作区图片路径");
const post = z.strictObject({ user: z.string().max(60), avatar: imagePath.optional(), image: imagePath.optional(), caption: z.string().max(500), likes: z.string().max(20) });
const templateFields = z.strictObject({
  posts: z.array(post).min(1).max(12).optional().describe("帖子（igCarousel/igSwipe/igFeed/xhs）：用户名、头像、配图、文案、点赞数"),
  like: z.boolean().optional().describe("帖子出现时双击点赞"), dark: z.boolean().optional().describe("深色界面"),
  title: z.string().max(80).optional().describe("聊天对象名 / 通知标题 / 热搜标题"),
  avatar: imagePath.optional().describe("聊天对象或来电人头像"), myAvatar: imagePath.optional(), time: z.string().max(20).optional().describe("状态栏时间，如 21:08"),
  messages: z.array(z.strictObject({ from: z.enum(["me", "them"]), text: z.string().max(500), image: imagePath.optional(), at: z.number().min(0).max(600).optional().describe("出现时间（相对开头秒），省略均匀分布") })).max(60).optional()
    .describe("聊天消息（wechat/igChat）"),
  app: z.string().max(30).optional().describe("通知来源 App 名"), body: z.string().max(300).optional().describe("通知正文"), icon: imagePath.optional(),
  items: z.array(z.strictObject({ text: z.string().max(60), tag: z.enum(["爆", "沸", "热", "新", ""]).optional(), heat: z.string().max(20).optional() })).max(20).optional().describe("热搜条目"),
  highlight: z.number().int().min(0).max(19).optional().describe("高亮第几条热搜（0 起）"),
  name: z.string().max(40).optional().describe("来电人"), subtitle: z.string().max(60).optional().describe("来电副标题，如“手机”“视频通话”"), video: z.boolean().optional().describe("视频来电"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("手机外框颜色"), background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("外框外的背景色"),
});
const direction = z.enum(["left", "right", "up", "down"]);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const effectKinds = ["adjust", "shake", "flash", "vignette", "grain", "oldFilm", "glitch", "lightLeak", "dirBlur", "edgeBlur"] as const;
const blends = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "plus-lighter"] as const;
const textMotion = z.enum(["up", "down", "left", "right"]);
const sceneOptions = {
  threshold: z.number().min(0.05).max(0.95).optional().describe("镜头切换的 scene 分数阈值（默认 0.3；0.15 左右可检出叠化等渐变）"),
  minScene: z.number().min(0.1).max(60).optional().describe("每个镜头的最短秒数，更近的切换只保留最明显的（默认 0.75）"),
};
const silenceOptions = {
  thresholdDb: z.number().min(-60).max(-6).optional().describe("相对录音高位电平的静音阈值（dB，默认 -26；越小越保守）"),
  minSilence: z.number().min(0.1).max(10).optional().describe("至少持续多少秒才算停顿（默认 0.6）"),
  pad: z.number().min(0).max(1).optional().describe("每段停顿两端保留的气口秒数（默认 0.15）"),
};

const safePlatform = z.enum(["tiktok", "reels", "shorts", "all", "generic"])
  .describe("tiktok 抖音/TikTok、reels Instagram Reels、shorts YouTube Shorts、all 三个都避开（默认）、generic 四边 5%；横屏工程一律按 generic");
const highlightOptions = {
  count: z.number().int().min(1).max(20).default(3).describe("要几段"),
  length: z.number().min(1).max(120).default(5).describe("每段约几秒"),
  query: z.string().min(1).max(100).optional().describe("关键词：念到它的位置额外加分（需要本地 whisper 转写）"),
};

const videoOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("addMedia"), paths: z.array(path).min(1).max(50).describe("工作区相对路径的视频、图片或音频，按顺序放入；也可以是另一个剪辑工程 .json，作为嵌套片段（时长等于该工程总长，不能循环嵌套）"),
    track: itemId.optional().describe("目标轨道 ID，省略时视频/图片放 V1（磁性主轨），声音放第一条音频轨"),
    at: seconds.optional().describe("时间线秒数。V1 插入到离它最近的片段边界；其他轨从这里依次排开。V1 省略时追加到末尾"),
  }),
  z.strictObject({ op: z.literal("remove"), ids: itemIds, ripple: z.boolean().default(true).describe("删除后后面的内容前移补位") }),
  z.strictObject({ op: z.literal("split"), at: seconds, ids: itemIds.optional().describe("省略时切开所有未锁定轨道上经过 at 的片段和文字") }),
  z.strictObject({
    op: z.literal("trim"), id: itemId,
    in: seconds.optional().describe("片段新的源文件入点（秒）"), out: seconds.optional().describe("片段新的源文件出点（秒）；图片为显示时长"),
  }),
  z.strictObject({
    op: z.literal("move"), id: itemId, at: seconds.describe("新的时间线位置（秒）；V1 上按位置换顺序"),
    track: itemId.optional().describe("移到另一条同类轨道"),
  }),
  z.strictObject({
    op: z.literal("setClip"), ids: itemIds,
    speed: z.number().min(0.1).max(16).optional(), volume: z.number().min(0).max(4).optional(), muted: z.boolean().optional(), hidden: z.boolean().optional(),
    fit: z.enum(["fit", "fill", "blur"]).optional().describe("比例不同的画面：留黑边/裁切铺满/模糊背景"),
    opacity: z.number().min(0).max(1).optional(), scale: z.number().min(0.05).max(10).optional(),
    x: z.number().min(-1).max(2).optional(), y: z.number().min(-1).max(2).optional(),
    fadeIn: z.number().min(0).max(30).optional(), fadeOut: z.number().min(0).max(30).optional(),
    audioFadeIn: z.number().min(0).max(30).optional(), audioFadeOut: z.number().min(0).max(30).optional(),
    kenBurns: z.boolean().optional().describe("图片缓慢推近（true）或取消（false）"),
    rotation: z.number().min(-3600).max(3600).optional().describe("顺时针旋转角度"),
    brightness: z.number().min(0).max(2).optional().describe("亮度，1 为原样"), contrast: z.number().min(0).max(2).optional().describe("对比度，1 为原样"),
    saturation: z.number().min(0).max(3).optional().describe("饱和度，1 为原样，0 为黑白"), hue: z.number().min(-180).max(180).optional().describe("色相旋转角度"),
    sepia: z.number().min(0).max(1).optional(), grayscale: z.number().min(0).max(1).optional(), blur: z.number().min(0).max(40).optional().describe("模糊像素"),
    blend: z.enum(blends).optional().describe("与下层画面的混合模式"),
    crop: z.strictObject({ left: z.number().min(0).max(0.95), top: z.number().min(0).max(0.95), right: z.number().min(0).max(0.95), bottom: z.number().min(0).max(0.95) }).optional().describe("各边裁掉的比例"),
    border: z.strictObject({ width: z.number().min(0).max(0.15), color }).optional().describe("描边：宽度为画面比例"),
    lut: z.string().optional().describe("3D LUT 调色，先于其他调色：内置短剧风格 tealOrange 青橙电影、suspense 冷峻悬疑、sweet 暖阳甜宠、film 复古胶片、neon 赛博霓虹、palace 古装暖金、night 夜景蓝调、bleach 冷硬褪色、mono 高反差黑白、fresh 清新日系；或工作区 .cube 文件路径；空字符串去掉"),
    lutAmount: z.number().min(0).max(1).optional().describe("LUT 强度，默认 1"),
  }),
  z.strictObject({
    op: z.literal("transition"), ids: itemIds.describe("V1 上的片段：转场加在它和前一个片段之间"),
    kind: z.enum([...transitionKinds, "cut"]).describe("cut 表示去掉转场"), duration: z.number().min(0.1).max(5).optional(),
    direction: direction.optional().describe("wipe/softWipe/lineWipe/push/slide/whip 的方向"), color: color.optional().describe("dipColor 的颜色"),
  }),
  z.strictObject({
    op: z.literal("addText"), text: z.string().min(1).max(2000), start: seconds, duration: z.number().min(0.1).max(3600).optional(),
    track: itemId.optional().describe("文字轨 ID，省略时用第一条文字轨"), style: z.enum(["subtitle", "title"]).default("subtitle"),
  }),
  z.strictObject({ op: z.literal("setText"), id: itemId, text: z.string().max(2000).optional(), start: seconds.optional(), duration: z.number().min(0.1).max(3600).optional() }),
  z.strictObject({
    op: z.literal("subtitles"), lines: z.array(z.strictObject({ start: seconds, end: seconds, text: z.string().min(1).max(2000) })).min(1).max(2000),
    track: itemId.optional(), replace: z.boolean().default(true).describe("先清空该文字轨原有字幕"),
  }),
  z.strictObject({
    op: z.literal("format"), width: z.number().int().min(16).max(7680).optional(), height: z.number().int().min(16).max(7680).optional(),
    fps: z.number().int().min(1).max(120).optional(), background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  }),
  z.strictObject({ op: z.literal("marker"), time: seconds, label: z.string().max(200).default("") }),
  z.strictObject({ op: z.literal("closeGaps"), track: itemId.optional().describe("省略时为 V1") }),
  z.strictObject({ op: z.literal("addTrack"), kind: z.enum(["video", "audio", "text"]) }),
  z.strictObject({
    op: z.literal("setTextStyle"), ids: itemIds.describe("文字 ID"),
    font: z.string().min(1).max(100).optional(), size: z.number().min(0.5).max(40).optional().describe("字号，画面高度的百分比"),
    bold: z.boolean().optional(), italic: z.boolean().optional(), color: color.optional(), stroke: color.optional(), strokeWidth: z.number().min(0).max(40).optional().describe("描边宽度，字号的百分比"),
    background: color.optional(), backgroundOpacity: z.number().min(0).max(1).optional(), shadow: z.boolean().optional(),
    align: z.enum(["left", "center", "right"]).optional(), x: z.number().min(0).max(1).optional().describe("中心横向位置（画面比例）"),
    y: z.number().min(0).max(1).optional().describe("中心纵向位置（画面比例）"), maxWidth: z.number().min(0.05).max(1).optional(),
    letterSpacing: z.number().min(-0.5).max(2).optional(), lineHeight: z.number().min(0.5).max(4).optional(),
    fadeIn: z.number().min(0).max(10).optional(), fadeOut: z.number().min(0).max(10).optional(),
    motionIn: textMotion.optional().describe("入场滑入方向"), motionOut: textMotion.optional().describe("出场滑出方向"),
    wipeIn: z.number().min(0).max(10).optional().describe("逐字擦入秒数"), wipeOut: z.number().min(0).max(10).optional(),
  }),
  z.strictObject({
    op: z.literal("addEffect"), kind: z.enum(effectKinds).describe("调整图层特效：shake 抖动、flash 闪光、vignette 暗角、grain 颗粒、oldFilm 老电影、glitch 故障、lightLeak 漏光、dirBlur 方向模糊、edgeBlur 边缘模糊（四周变虚、中心清晰，回忆/梦境柔焦）、adjust 调整"),
    start: seconds, duration: z.number().min(0.1).max(3600).optional(), amount: z.number().min(0).max(1).optional().describe("强度"),
    color: color.optional().describe("闪光、漏光颜色"), track: itemId.optional().describe("省略时自动选空闲的上层视频轨，没有则新建 FX 轨"),
  }),
  z.strictObject({
    op: z.literal("keyframes"), id: itemId, prop: z.enum(["x", "y", "scale", "rotation", "opacity", "volume"]),
    keys: z.array(z.strictObject({ t: z.number().min(0).max(86400).describe("相对片段起点的秒数"), v: z.number().min(-3600).max(3600), ease: z.enum(["linear", "hold", "in", "out", "inOut"]).optional() })).max(500)
      .describe("替换该属性的全部关键帧；空数组表示取消动画"),
  }),
  z.strictObject({ op: z.literal("removeSilence"), id: itemId.describe("有声音的视频或音频片段（本批之前已有）"), ...silenceOptions }),
  z.strictObject({ op: z.literal("beatMarkers"), id: itemId.describe("配乐片段（本批之前已有）"), downbeats: z.boolean().default(false).describe("只标每小节第一拍") }),
  z.strictObject({
    op: z.literal("cutToBeats"), id: itemId.describe("配乐片段（本批之前已有）"), downbeats: z.boolean().default(false).describe("只卡每小节第一拍"),
    minLength: z.number().min(0.1).max(30).default(0.5).describe("每个 V1 镜头的最短秒数"),
  }),
  z.strictObject({ op: z.literal("splitScenes"), id: itemId.describe("视频片段（本批之前已有）"), ...sceneOptions }),
  z.strictObject({ op: z.literal("sceneMarkers"), id: itemId.describe("视频片段（本批之前已有）"), ...sceneOptions }),
  z.strictObject({
    op: z.literal("cutWords"), id: itemId.describe("有对白的视频或音频片段（本批之前已有）；同轨同素材的其他片段一并切"),
    ranges: z.array(z.strictObject({ from: z.number().int().min(0), to: z.number().int().min(0) })).min(1).max(500)
      .describe("要删掉的词序号区间（含两端），序号来自 transcribeVideo"),
  }),
  z.strictObject({
    op: z.literal("cleanSpeech"), id: itemId.describe("有对白的视频或音频片段（本批之前已有）"),
    fillers: z.boolean().default(true).describe("删嗯、呃、um、uh 等口癖（汉语语气词只在独立出现时删）"),
    repeats: z.boolean().default(true).describe("删紧接着重复的词组（口误重说），保留后一次"),
    phrases: z.boolean().default(false).describe("也删独立出现的「那个」「就是说」「you know」等口头禅"),
  }),
  z.strictObject({
    op: z.literal("separateVoice"), id: itemId.describe("有声音的视频或音频片段（本批之前已有）"),
    keep: z.enum(["voice", "music", "both"]).default("both").describe("voice 只放人声（去背景音乐）、music 只放伴奏（去人声）、both 两条都放；放在空闲音频轨，原片段静音"),
  }),
  z.strictObject({
    op: z.literal("speechSubtitles"), ids: itemIds.max(50).describe("按这些片段的对白生成字幕（本批之前已有）"),
    track: itemId.optional().describe("文字轨 id 或名称，省略为第一条文字轨"), replace: z.boolean().default(true).describe("替换该轨已有字幕"),
    maxChars: z.number().int().min(4).max(80).optional().describe("每行最多字符数（默认中文 16、英文 42）"),
    preset: z.enum(["classic", "yellow", "drama", "variety", "film", "box", "pink", "horror"]).optional()
      .describe("字幕样式：classic 白字黑边、yellow 黄字黑边、drama 短剧大字、variety 综艺描边、film 电影细字、box 黑底白字、pink 粉色甜宠、horror 悬疑红字；省略沿用该轨字幕样式"),
    karaoke: z.union([z.boolean(), color]).optional().describe("逐词高亮（卡拉 OK）：true 用样式默认高亮色，或给 #rrggbb"),
  }),
  z.strictObject({
    op: z.literal("reframe"), ids: itemIds.max(20).describe("视频片段（本批之前已有）"),
    deadZone: z.number().min(0).max(0.5).optional().describe("主体偏离取景超过取景宽度的这个比例才移动（默认 0.12，越小跟得越紧）"),
  }),
  z.strictObject({ op: z.literal("autoColor"), ids: itemIds.max(50).describe("视频或图片片段（本批之前已有）：按画面统计自动设亮度/对比度/饱和度") }),
  z.strictObject({
    op: z.literal("multicamSync"), reference: itemId.describe("参考片段（主机位，留在原位）"),
    ids: itemIds.max(8).describe("其他机位或外接录音片段（本批之前已有）：按声音对齐后各放到上方新轨道，视频静音并隐藏，外接录音保持有声并静音参考片段"),
  }),
  z.strictObject({
    op: z.literal("showAngle"), id: itemId.describe("multicamSync 放好的机位片段"), start: seconds, end: seconds,
    exclusive: z.boolean().default(true).describe("同时隐藏其他机位在这段时间的画面"),
  }),
  z.strictObject({
    op: z.literal("phoneScreen"), template: z.enum(templates).describe("igCarousel IG 多图滑动、igSwipe IG 帖子左右滑、igFeed IG 信息流上下刷、xhs 小红书笔记、wechat 微信聊天、igChat IG 私信、notify 消息通知、trending 微博热搜、call 来电、frame 手机外框"),
    start: seconds, duration: z.number().min(0.5).max(600).optional(), set: templateFields.optional().describe("替换示例内容的字段；省略的保留示例"),
  }),
  z.strictObject({ op: z.literal("setPhoneScreen"), id: itemId.describe("phoneScreen 生成的文字项"), set: templateFields }),
  z.strictObject({ op: z.literal("phoneFrame"), id: itemId.describe("视频或图片片段：缩进手机屏幕，没有外框时自动加 frame 模板") }),
  z.strictObject({ op: z.literal("duplicate"), ids: itemIds.describe("片段或文字，复制一份放在原项之后") }),
  z.strictObject({
    op: z.literal("setTrack"), id: itemId.describe("轨道 id 或名称"), name: z.string().min(1).max(40).optional(),
    hidden: z.boolean().optional(), muted: z.boolean().optional(), locked: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal("removeTrack"), id: itemId.describe("轨道 id 或名称，连同其中内容删除；V1 不能删") }),
  z.strictObject({ op: z.literal("clearTimeline"), confirm: z.literal(true).describe("清空所有未锁定轨道的片段、文字和全部标记，轨道保留") }),
  z.strictObject({
    op: z.literal("watermark"), text: z.string().min(1).max(100).optional(), image: path.optional().describe("工作区图片（png 透明底最佳）"),
    position: z.enum(["topLeft", "topRight", "bottomLeft", "bottomRight", "center"]).default("topRight"),
    opacity: z.number().min(0.05).max(1).default(0.6), size: z.number().min(0.02).max(20).optional().describe("文字为字号（画面高度百分比，默认 2.6）；图片为缩放（默认 0.16）"),
  }),
  z.strictObject({ op: z.literal("link"), ids: itemIds.describe("两个以上视频 / 音频片段编成音画联动组：之后一起移动、修剪、切开和删除（V1 片段只带动别人，不跟随）") }),
  z.strictObject({ op: z.literal("unlink"), ids: itemIds.describe("解除这些片段所在的整个联动组") }),
  z.strictObject({
    op: z.literal("safeZone"), platform: safePlatform.default("all"),
    ids: itemIds.optional().describe("只处理这些文字 / 片段；省略为所有文字、贴纸、画中画"),
    avoidOverlap: z.boolean().default(true).describe("字幕（字幕轨或画面下半部的文字）再避开同一时间的其他图形"),
  }),
  z.strictObject({
    op: z.literal("highlightReel"), id: itemId.describe("视频或音频片段（本批之前已有）：只保留其中最精彩的几段，其余切掉（V1 上同步切除并合拢所有轨道，切掉部分里的字幕和其他片段也会删除，notes 会列出；字幕宜剪完再加）"),
    ...highlightOptions,
  }),
  z.strictObject({
    op: z.literal("normalizeLoudness"), ids: itemIds.optional().describe("省略时为本批之前所有有声音的片段"),
    target: z.number().min(-40).max(-5).default(-14).describe("目标响度 LUFS，短视频平台常用 -14"),
  }),
]);

export const videoSchemas = {
  getVideoEditor: z.strictObject({}),
  openVideoProject: z.strictObject({
    path: z.string().trim().min(1).max(4096).optional().describe("已有剪辑工程路径（getVideoEditor 的 projects）"),
    create: z.string().trim().min(1).max(120).optional().describe("新建工程的名称"),
    aspect: z.enum(["9:16", "16:9", "1:1", "4:5", "3:4"]).optional().describe("新建工程的画幅，默认 9:16（1080×1920）；横屏素材成片用 16:9"),
  }).refine(value => !!value.path !== !!value.create, "path 和 create 二选一")
    .refine(value => !value.aspect || !!value.create, "aspect 只用于 create"),
  editVideo: z.strictObject({
    revision: z.string().min(1).max(200).describe("最近一次 getVideoEditor/editVideo 返回的 revision；用户在此期间改过工程时拒绝执行"),
    ops: z.array(videoOp).min(1).max(100),
  }),
  analyzeVideoAudio: z.strictObject({
    ids: itemIds.max(20).describe("要分析的视频或音频片段"),
    ...silenceOptions,
  }),
  detectVideoScenes: z.strictObject({ ids: itemIds.max(20).describe("要检测的视频片段"), ...sceneOptions }),
  transcribeVideo: z.strictObject({
    ids: itemIds.max(20).describe("要转写的视频或音频片段"),
    language: z.enum(["auto", "zh", "en", "ja", "ko", "yue", "fr", "de", "es"]).optional().describe("口语语言，省略时用面板设置（默认自动识别）"),
    query: z.string().min(1).max(100).optional().describe("只返回含这段文字的位置（找某句台词在哪），每处带前后文"),
  }),
  viewVideoFrames: z.strictObject({
    times: z.array(seconds).min(1).max(12).describe("时间线秒（按导出效果渲染，含字幕、特效、手机界面）；给 path 时为该素材的源文件秒"),
    path: path.optional().describe("看素材文件本身的画面而不是时间线"), width: z.number().int().min(160).max(1280).default(480).describe("图片宽度像素"),
  }),
  watchVideo: z.strictObject({
    start: seconds.describe("时间线起点秒"), end: seconds.describe("时间线终点秒；一次最多看 30 秒"),
    fps: z.number().min(0.5).max(8).default(2).describe("每秒几张画面；超过 48 张时自动降低"),
    width: z.number().int().min(160).max(720).default(384).describe("画面宽度像素"),
  }).refine(args => args.end > args.start && args.end - args.start <= 30, "end 要晚于 start，且一次最多 30 秒"),
  probeVideoMedia: z.strictObject({ paths: z.array(path).min(1).max(50).describe("工作区相对路径") }),
  listVideoMedia: z.strictObject({
    kind: z.enum(["video", "image", "audio"]).optional(), query: z.string().max(100).optional().describe("路径包含的文字"),
    folder: path.optional().describe("只列这个工作区文件夹"), limit: z.number().int().min(1).max(1000).default(200),
  }),
  importVideoMedia: z.strictObject({
    sources: z.array(z.string().trim().min(1).max(4096)).min(1).max(50).describe("本机文件或文件夹的绝对路径、工作区相对路径或 http(s) 直链（单个最大 500MB）"),
  }),
  inspectVideoColor: z.strictObject({ ids: itemIds.max(20).describe("视频或图片片段") }),
  findVideoHighlights: z.strictObject({
    ids: itemIds.max(10).optional().describe("时间线上的视频或音频片段"), path: path.optional().describe("或工作区素材文件（不必先放上时间线）"),
    ...highlightOptions,
  }).refine(args => !!args.ids !== !!args.path, "ids 和 path 二选一"),
  // 平铺参数并默认 list：模型常省略 action 或 save 的名称，联合类型会直接拒绝整次调用。
  manageVideoProjects: z.strictObject({
    action: z.enum(["list", "rename", "duplicate"]).default("list"),
    path: path.optional().describe("rename / duplicate 的工程路径（list 返回）"),
    name: z.string().trim().min(1).max(120).optional().describe("rename 必填的新名称；duplicate 可选，省略为「原名 副本」"),
  }).refine(args => args.action === "list" || args.path, "rename / duplicate 需要 path")
    .refine(args => args.action !== "rename" || args.name, "rename 需要 name"),
  videoVersions: z.strictObject({
    action: z.enum(["list", "save", "restore"]).default("list"),
    name: z.string().trim().min(1).max(80).optional().describe("save 的快照名称，省略时按当前时间命名"),
    id: z.string().min(1).max(64).optional().describe("restore 必填：list 返回的快照 id；恢复前当前时间线自动另存快照，可撤销"),
  }).refine(args => args.action !== "restore" || args.id, "restore 需要 id"),
  listVideoFonts: z.strictObject({}),
  videoExports: z.strictObject({ limit: z.number().int().min(1).max(100).default(20) }),
  undoVideo: z.strictObject({ steps: z.number().int().min(1).max(50).default(1), redo: z.boolean().default(false).describe("true 为重做") }),
  exportVideo: z.strictObject({
    format: z.enum(["mp4", "gif", "mp3", "wav", "fcpxml", "jianying"]).default("mp4").describe("jianying：生成剪映 / CapCut 草稿并放进本机草稿目录，继续在剪映精剪"), quality: z.enum(["high", "medium", "small"]).default("high"),
    scale: z.number().min(0.1).max(1).optional(), range: z.strictObject({ start: seconds, end: seconds }).optional(),
  }),
};
export type VideoOperationName = keyof typeof videoSchemas;
export const isVideoOperation = (name: string): name is VideoOperationName => Object.hasOwn(videoSchemas, name);

const descriptions: Record<VideoOperationName, [string, string]> = {
  getVideoEditor: ["读取剪辑", "打开工作区的「剪辑」面板并读取当前剪辑工程：工程列表、画幅、轨道、片段（id、轨道、源文件、入出点、时间线起止、速度、转场）、文字/字幕、标记、总时长、revision，以及共享项目里正在剪这个工程的人 lockedBy（name，by 为 person 或 agent；没人占用时为 null）。剪辑前先调用。"],
  openVideoProject: ["打开剪辑工程", "打开已有剪辑工程（path）或新建一个（create）并切换过去，返回与 getVideoEditor 相同的内容。没有工程时先新建。"],
  editVideo: ["编辑剪辑", "按顺序执行一批剪辑操作，整批算一次撤销；任一项失败则整批不生效。必须带最新 revision。时间单位均为秒。返回修改后的工程内容和新 revision。"],
  analyzeVideoAudio: ["分析声音", "分析片段声音，不修改工程：静音段、节拍（BPM、每拍与每小节首拍）、积分响度 LUFS。时间为源文件秒，片段在时间线上的位置见 getVideoEditor。"],
  detectVideoScenes: ["检测镜头", "检测视频片段里的镜头切换，不修改工程：返回每处切换的源文件秒、分数、硬切(cut)或渐变(transition)，以及对应的时间线秒。"],
  transcribeVideo: ["逐词转写", "用本地 whisper 把片段的对白转成逐词文稿，不修改工程：每行「词序号 源文件秒 词」，只列片段可见范围内的词。首次转写较慢，结果按文件缓存。未安装转写组件时会提示用户在剪辑面板「文稿」里安装。"],
  undoVideo: ["撤销剪辑", "撤销（或 redo:true 重做）剪辑面板最近的修改，与用户按 Ctrl+Z 相同；返回撤销后的工程内容和新 revision。"],
  exportVideo: ["导出剪辑", "把当前剪辑工程导出到工作区 exports/（MP4/GIF/MP3/WAV，或 FCPXML 工程交给 Final Cut / 达芬奇继续剪），等待完成后返回输出路径。耗时较长，只在用户要导出时调用。"],
  viewVideoFrames: ["查看画面", "渲染时间线（或素材文件）指定时间的画面并以图片返回，用来检查构图、字幕位置、转场和调色结果，不修改工程。一次最多 12 张。"],
  watchVideo: ["看一段成片", "【只在用户明确要你看片、审片、看某几秒、听声音时调用，不要自行调用；不支持视频或音频输入的模型调用后也看不到、听不到】按导出效果只渲染时间线 start–end 这一段（含字幕、特效、手机界面和混音，不导出整片、不修改工程），返回按时间排列的连续画面，并附带这段的混音音频，用来审片：动作是否连贯、表演节奏、音画同步、剪辑节奏。一次最多 30 秒，更长的分段看。结果里只有音频标记文字而听不到声音时，告诉用户当前模型或接入方式不支持音频输入，只能根据画面判断。"],
  probeVideoMedia: ["读取素材信息", "读取素材文件的时长、像素尺寸、是否有画面和声音，不修改工程。"],
  listVideoMedia: ["列出素材", "列出工作区里的视频、图片、音频文件（不需要打开剪辑面板），按修改时间新到旧。"],
  importVideoMedia: ["导入素材", "把本机文件/文件夹或网址下载的素材复制到工作区 assets/videoEditor/imports（工作区内的文件原样使用），返回工作区路径，之后用 editVideo addMedia 放到时间线。"],
  findVideoHighlights: ["找精彩片段", "按音量、声音起伏（台词、打斗、音效）和画面动作给素材打分，找出最精彩、互不重叠的几段，不修改工程：返回每段的源文件秒、时间线秒（片段时）、得分和理由。剪预告、高光、开头钩子时用；直接剪成只剩这几段用 editVideo highlightReel。"],
  inspectVideoColor: ["检查色彩", "统计片段画面的平均亮度、反差、饱和度、过曝/死黑比例、亮度直方图与偏色，并给出文字判断，不修改工程。调色前后可对比。"],
  manageVideoProjects: ["管理剪辑工程", "列出、重命名或复制剪辑工程（不提供删除）。"],
  videoVersions: ["剪辑快照", "列出、保存或恢复当前剪辑工程的快照（大改之前先 save）。恢复进入撤销记录。"],
  listVideoFonts: ["列出字体", "列出 setTextStyle 可用的字体名。"],
  videoExports: ["导出记录", "列出工作区 exports/ 里已导出的文件和剪映草稿（最新在前）；最后一次导出的状态和质检结果见 getVideoEditor 的 lastExport。"],
};

const guidelines = [
  "剪辑流程：getVideoEditor 看工程 → 没有工程用 openVideoProject{create} → 素材来自画布节点的输出（findCanvasNodes 找视频/图片/音频节点，getCanvasNodes fields:['outputs'] 读取工作区路径）或工作区文件 → editVideo 一次提交一批操作 → 用户要成片时 exportVideo。",
  "V1 是磁性主轨：片段首尾相接，顺序即成片顺序；addMedia 不给 at 时追加到末尾，按分镜顺序粗剪时一次 addMedia 传入全部路径。画中画、B-roll 放 V2 等上层视频轨（addTrack 新建），配乐和音效放音频轨，字幕放文字轨。",
  "对白字幕用 subtitles 按时间批量写入；标题用 addText style:'title'。镜头间默认硬切，只在用户要求或情绪转换处加 transition（dissolve 叠化、dipBlack 黑场）。",
  "去口播停顿用 removeSilence；配乐卡点先 beatMarkers 看节拍，再 cutToBeats 让 V1 镜头切在节拍上；多段素材音量不齐用 normalizeLoudness。这几项只能用于本批之前已在时间线上的片段，返回的 notes 说明结果。",
  "一段长视频里有多个镜头时，splitScenes 在镜头切换处切开（之后可按镜头删减、重排、加转场），sceneMarkers 只加标记；先用 detectVideoScenes 看切换点是否合理。",
  "口播按文稿剪：transcribeVideo 拿逐词文稿 → cutWords 按词序号删掉说错、重复、跑题的句子（删词即剪，V1 上会同步合拢所有轨道）→ cleanSpeech 清理口癖和重说 → speechSubtitles 按剩下的对白生成字幕。词序号针对素材文件，切开后仍然有效。",
  "调色、旋转、裁切、混合模式用 setClip；字幕样式（字体、颜色、描边、位置、入场动画）用 setTextStyle；画面特效用 addEffect；位置/缩放/透明度动画用 keyframes。",
  "转场 kind：dissolve 叠化、dipBlack/dipWhite/dipColor 闪黑/闪白/闪色、flash 闪光、leak 漏光、burn 烧胶片、lumaBlend 亮度溶解、rackFocus 焦点转移、radialBlur 径向模糊、whip 甩镜、blink 眨眼、wipe/softWipe/lineWipe 硬边/柔边/亮线擦除、pageCurl 翻页、push 推、slide 滑入、zoom 缩放、circle 圆形展开、glitch 故障、spin 旋转、impact 冲击（抖动+闪白）、windup 蓄力推进。",
  "手机界面（短剧常用的社交媒体画面）：phoneScreen 放 IG/小红书帖子滑动、微信/IG 聊天逐条弹出、消息通知、微博热搜、来电或手机外框，set 填真实内容（图片用工作区路径）；phoneFrame 把某个视频片段缩进手机屏幕。",
  "横屏素材做竖屏（或反过来）：format 改画幅后对视频片段 reframe，取景自动跟随人物左右移动。多机位：multicamSync 按声音对齐其他机位，再用 showAngle 指定某段时间切到哪个机位。画面发灰发暗用 autoColor，先 inspectVideoColor 看统计。",
  "短剧发布前：editVideo safeZone 把字幕、贴纸、画中画挪进平台安全区（避开抖音/Reels/Shorts 右侧按钮和底部文案），并让字幕避开同时出现的图形。剪预告或开头钩子：findVideoHighlights 找高光，或 highlightReel 直接只留高光。",
  "音画联动：分离音频、人声分离、多机位外录会自动联动（片段带 link）；联动的片段一起移动、修剪、切开、删除。要单独挪声音先 unlink，手动编组用 link。",
  "拆开并行剪的几段要合回一条：addMedia 传入其他剪辑工程的 .json 路径（manageVideoProjects 列出），成为嵌套片段（clips 里 nested: true），预览和导出时渲染那个工程的画面和声音，它改了这里跟着变；可以像视频片段一样裁剪、移动、调音量。",
  "素材：listVideoMedia 找工作区已有的视频/图片/音频；用户给出本机路径或网址时先 importVideoMedia，再 addMedia。改完关键处用 viewVideoFrames 看实际画面确认。",
  "共享项目：getVideoEditor/openVideoProject 返回的 lockedBy 不为 null 时，这个工程正被别人（by:person）或别人的 Agent（by:agent）剪辑，editVideo、undoVideo、恢复快照都会被拒绝。这时先告诉用户谁在剪，问用户是等对方完成、请对方放开，还是改剪别的工程；不要先去生成配音、视频等素材，也不要反复重试。lockedBy 为 null 才开始。",
  "每次 editVideo 用上一次返回的 revision；被拒绝时重新 getVideoEditor，基于最新内容重做，不要覆盖用户的手动修改。不要直接改剪辑工程 JSON 文件。大改之前 videoVersions save 一个快照。",
];

/** 不经过剪辑面板、在服务端执行的工具。 */
const serverTools: Partial<Record<VideoOperationName, (cwd: string, args: any, signal: AbortSignal) => Promise<unknown>>> = {
  listVideoMedia: (cwd, args) => listMedia(cwd, args),
  importVideoMedia: (cwd, args, signal) => importMedia(cwd, args.sources, signal),
  videoExports: (cwd, args) => listExports(cwd, args.limit),
};

/**
 * 工具结果只能带文字和图片，watchVideo 的音频存到本机临时目录，留一行标记：本机订阅代理（claude-sub-proxy）把标记换成音频输入
 * 交给支持的模型（Codex）。其他接入方式只看到这行文字。
 * ACT: 标记路径须在 toonflowWatch 目录且为 .mp3，代理只读这种文件；文件不删除，会话重放时代理再读一次。
 */
async function audioMarker(audio: { data: string }, start: number, end: number) {
  const folder = join(tmpdir(), "toonflowWatch");
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${randomUUID()}.mp3`);
  await writeFile(file, Buffer.from(audio.data, "base64"));
  return `${start}–${end} 秒的混音音频：[toonflow-audio:${file}]`;
}

/** 页面返回的 `images`（base64 JPEG）转为图片内容，模型能直接看到；`audio` 见 audioMarker。 */
async function toContent(result: unknown) {
  if (!result || typeof result !== "object" || !Array.isArray((result as { images?: unknown }).images)) return [{ type: "text" as const, text: JSON.stringify(result ?? null) }];
  const { images, audio, ...rest } = result as { images: { time: number; data: string }[]; audio?: { data: string } | null; start?: number; end?: number };
  const sound = audio ? [{ type: "text" as const, text: await audioMarker(audio, rest.start ?? 0, rest.end ?? 0) }] : "audio" in result ? [{ type: "text" as const, text: "这段没有声音。" }] : [];
  return [
    { type: "text" as const, text: JSON.stringify({ ...rest, images: images.map(image => image.time) }) },
    ...images.flatMap(image => [{ type: "text" as const, text: `${image.time} 秒：` }, { type: "image" as const, data: image.data, mimeType: "image/jpeg" }]),
    ...sound,
  ];
}

/** 暂时停用、不交给 Agent 的工具；代码保留，删掉这里的名字即可恢复。 */
const disabledTools = new Set<VideoOperationName>(["watchVideo"]);

export function createVideoEditorTools(canvas?: CanvasContext, cwd?: string): ToolDefinition[] {
  if (!canvas) return [];
  return (Object.keys(videoSchemas) as VideoOperationName[]).filter(name => !disabledTools.has(name)).map(name => ({
    name, label: descriptions[name][0], description: descriptions[name][1],
    promptGuidelines: name === "getVideoEditor" ? guidelines : [],
    parameters: z.toJSONSchema(videoSchemas[name], { io: "input", target: "draft-07" }),
    executionMode: "sequential" as const,
    async execute(_id: string, params: unknown, signal?: AbortSignal) {
      const args = videoSchemas[name].parse(params) as Record<string, unknown>;
      const local = serverTools[name];
      if (local && !cwd) throw new Error("没有工作区");
      const result = local ? await local(cwd!, args, signal ?? new AbortController().signal) : await canvas.call({ name, args }, signal);
      // 图片和音频只放进内容，不进会话记录的 details。
      const details = result && typeof result === "object" && "images" in result ? { ...result, images: undefined, audio: undefined } : result;
      return { content: await toContent(result), details };
    },
  }));
}

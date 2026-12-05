// 手机界面模板（短剧里刷 IG / 小红书、微信聊天、消息通知、热搜、来电、手机外框）的动画与绘制。
// 每个时刻先算出“状态”（只含决定画面的数值，已取整），再按状态绘制：预览逐帧绘制；导出时状态相同的帧共用一张 PNG，
// 静止的时段只占一张图，因此导出只需为动画中的帧生成图片。

import { ref } from "vue";
import type { TemplateMessage, TemplatePost, VideoTemplate, VideoTemplateKind } from "./types";

const fonts = `"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif`;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const smooth = (k: number) => k * k * (3 - 2 * k);
const easeOut = (k: number) => 1 - (1 - k) ** 3;
const round = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

// ---- 图片：工作区路径 → 已加载的图片；加载完成后 `templateImagesVersion` 递增，预览据此重绘 ----

const images = new Map<string, HTMLImageElement | null>();
let loader: ((path: string) => Promise<string>) | null = null;
export const templateImagesVersion = ref(0);

/** 由剪辑面板设置：把工作区路径转为可加载的地址。 */
export function setTemplateLoader(load: (path: string) => Promise<string>) {
  loader = load;
}

function loadImage(path: string): Promise<void> {
  if (images.has(path) || !loader) return Promise.resolve();
  images.set(path, null);
  return loader(path).then(url => new Promise<void>(resolve => {
    const image = new Image();
    image.onload = () => {
      images.set(path, image);
      templateImagesVersion.value++;
      resolve();
    };
    image.onerror = () => resolve();
    image.src = url;
  }), () => {});
}

const imageOf = (path?: string) => {
  if (!path) return null;
  if (!images.has(path)) void loadImage(path);
  return images.get(path) ?? null;
};

/** 模板用到的图片路径。 */
export function templateImagePaths(template: VideoTemplate): string[] {
  const paths: (string | undefined)[] = [];
  if (template.kind === "post") for (const post of template.posts) paths.push(post.avatar, post.image);
  if (template.kind === "chat") paths.push(template.avatar, template.myAvatar, ...template.messages.map(message => message.image));
  if (template.kind === "notify") paths.push(template.icon);
  if (template.kind === "call") paths.push(template.avatar);
  return [...new Set(paths.filter((path): path is string => !!path))];
}

/** 导出前加载模板的全部图片。 */
export const preloadTemplate = (template: VideoTemplate) => Promise.all(templateImagePaths(template).map(loadImage));

// ---- 默认内容与名称 ----

export const templateNames: Record<string, string> = {
  igCarousel: "IG 多图滑动", igSwipe: "IG 帖子左右滑", igFeed: "IG 信息流上下刷", xhs: "小红书笔记",
  wechat: "微信聊天", igChat: "IG 私信", notify: "消息通知", trending: "微博热搜", call: "来电", frame: "手机外框",
};
export const templateIcons: Record<string, string> = {
  igCarousel: "🖼️", igSwipe: "📱", igFeed: "📜", xhs: "📕", wechat: "💬", igChat: "✉️", notify: "🔔", trending: "🔥", call: "📞", frame: "▯",
};
/** 新模板的时长。 */
export const templateSeconds: Record<VideoTemplateKind, number> = { post: 6, chat: 8, notify: 3, trending: 4, call: 4, frame: 5 };

const samplePosts: TemplatePost[] = [
  { user: "lin_wanqing", caption: "今天的晚宴，他也来了。", likes: "2.3万" },
  { user: "lin_wanqing", caption: "有些人，一眼就认出来了。", likes: "1.8万" },
  { user: "lin_wanqing", caption: "晚安，过去的自己。", likes: "3.1万" },
];

/** 素材面板里每个模板按钮对应的初始内容。 */
export function newTemplate(name: string): VideoTemplate {
  switch (name) {
    case "igCarousel": return { kind: "post", platform: "ig", motion: "carousel", posts: samplePosts, like: true };
    case "igSwipe": return { kind: "post", platform: "ig", motion: "swipe", posts: samplePosts };
    case "igFeed": return { kind: "post", platform: "ig", motion: "scroll", posts: samplePosts, like: true };
    case "xhs": return { kind: "post", platform: "xhs", motion: "carousel", posts: samplePosts.map(post => ({ ...post, user: "晚晴" })), like: true };
    case "wechat":
    case "igChat":
      return {
        kind: "chat", app: name === "wechat" ? "wechat" : "ig", title: "顾总", time: "晚上 11:42",
        messages: [
          { from: "them", text: "你今天为什么不来？" },
          { from: "me", text: "我们已经结束了。" },
          { from: "them", text: "我在你楼下。" },
          { from: "me", text: "……" },
        ],
      };
    case "notify": return { kind: "notify", app: "微信", title: "顾总", body: "我在你楼下，下来。" };
    case "trending":
      return {
        kind: "trending", highlight: 0,
        items: [
          { text: "顾氏总裁深夜现身", tag: "爆", heat: "498万" }, { text: "林晚晴 退婚", tag: "沸", heat: "312万" }, { text: "豪门千金真假身份", tag: "热", heat: "205万" },
          { text: "今晚的月亮", tag: "", heat: "148万" }, { text: "晚宴现场照片曝光", tag: "新", heat: "96万" }, { text: "顾氏集团股价", tag: "", heat: "74万" },
          { text: "城市夜景", tag: "", heat: "52万" }, { text: "周末去哪儿", tag: "", heat: "31万" },
        ],
      };
    case "call": return { kind: "call", name: "顾总", subtitle: "邀请你语音通话…" };
    default: return { kind: "frame", color: "#1c1c1e", background: "#000000" };
  }
}

// ---- 版面：竖屏时界面铺满画面，横屏时画在居中的手机里 ----

export interface ScreenRect { x: number; y: number; w: number; h: number; framed: boolean }

/** 界面所在的屏幕区域（画面像素）。手机外框模板的屏幕与画面同比例，方便把片段缩放进去。 */
export function screenRect(width: number, height: number, kind: VideoTemplateKind): ScreenRect {
  if (kind === "frame") {
    const portrait = width / height < 0.8;
    const h = height * (portrait ? 0.8 : 0.86);
    const w = portrait ? (h * width) / height : (h * 9) / 16;
    return { x: (width - w) / 2, y: (height - h) / 2, w, h, framed: true };
  }
  if (width / height < 0.8 || kind === "notify") return { x: 0, y: 0, w: width, h: height, framed: false };
  const h = height * 0.9;
  const w = (h * 9) / 16;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h, framed: true };
}

/** 手机外框模板屏幕占画面的比例（片段缩放到此即可放进屏幕）。 */
export const frameScale = (width: number, height: number) => screenRect(width, height, "frame").h / height;

// ---- 状态 ----

export type TemplateState = Record<string, number | boolean | number[]>;

/** 帖子模板：每条帖子停留时长、滑动时长。 */
function postTiming(count: number, duration: number) {
  const per = duration / Math.max(1, count);
  return { per, slide: Math.min(0.45, per * 0.4) };
}

/** 聊天消息出现的时刻：给定 `at` 时用之，否则在时长内均匀分布。 */
export function messageTimes(messages: TemplateMessage[], duration: number): number[] {
  const gap = clamp((duration - 1.2) / Math.max(1, messages.length), 0.5, 2.2);
  return messages.map((message, index) => message.at ?? 0.5 + index * gap);
}

const popSeconds = 0.25;
const slideSeconds = 0.4;

/** 模板在 `local` 秒（相对起点）的状态；`duration` 为模板时长，`fps` 用于循环动画取整。 */
export function templateState(template: VideoTemplate, local: number, duration: number, fps = 30): TemplateState {
  const t = clamp(local, 0, duration);
  switch (template.kind) {
    case "post": {
      const { per, slide } = postTiming(template.posts.length, duration);
      let index = 0;
      for (let i = 1; i < template.posts.length; i++) index += smooth(clamp((t - (i * per - slide)) / slide, 0, 1));
      // 双击点赞：每条帖子停留的 35% 处，心形放大后消失，点赞数 +1。
      const likes: number[] = [];
      let pop = 0;
      if (template.like) {
        template.posts.forEach((_, i) => {
          const at = i * per + per * 0.35;
          if (t >= at) likes.push(i);
          if (t >= at && t < at + 0.8) pop = round((t - at) / 0.8, 2);
        });
      }
      return { index: round(index), pop, likes };
    }
    case "chat": {
      const times = messageTimes(template.messages, duration);
      const pops = times.map(at => round(easeOut(clamp((t - at) / popSeconds, 0, 1)), 2));
      const typing = template.messages.some((message, i) => message.from === "them" && t >= times[i]! - 1 && t < times[i]!);
      return { pops, typing };
    }
    case "notify": {
      const k = Math.min(easeOut(clamp(t / slideSeconds, 0, 1)), smooth(clamp((duration - t) / slideSeconds, 0, 1)));
      return { k: round(k) };
    }
    case "trending": {
      const reveal = round(clamp(t / 0.7, 0, 1), 2);
      const glow = template.highlight === undefined ? 0 : round(smooth(clamp((t - 0.9) / 0.35, 0, 1)), 2);
      return { reveal, glow };
    }
    case "call": {
      // 光圈 1.5 秒循环，按帧取整，导出时循环的各帧复用同一批图片。
      const steps = Math.max(1, Math.round(1.5 * fps));
      return { ring: Math.floor(((t % 1.5) / 1.5) * steps) / steps };
    }
    case "frame":
      return {};
  }
}

// ---- 绘制工具 ----

type Ctx = CanvasRenderingContext2D;

function font(ctx: Ctx, size: number, weight = 400) {
  ctx.font = `${weight} ${size}px ${fonts}`;
}

function wrapLines(ctx: Ctx, text: string, max: number, limit = 99): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > max) {
        lines.push(line);
        line = char;
      } else line += char;
    }
    lines.push(line);
  }
  if (lines.length > limit) {
    const kept = lines.slice(0, limit);
    kept[limit - 1] = kept[limit - 1]!.slice(0, -1) + "…";
    return kept;
  }
  return lines;
}

/** 按名字生成的头像底色。 */
function nameColor(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return `hsl(${hash % 360}, 55%, 58%)`;
}

/** `cover` 方式把图片画进矩形。 */
function cover(ctx: Ctx, image: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(image, (image.naturalWidth - sw) / 2, (image.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}

function avatar(ctx: Ctx, path: string | undefined, name: string, x: number, y: number, size: number, radius = size / 2) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.clip();
  const image = imageOf(path);
  if (image) cover(ctx, image, x, y, size, size);
  else {
    ctx.fillStyle = nameColor(name);
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = "#ffffff";
    font(ctx, size * 0.45, 600);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText([...name.trim()][0] ?? "?", x + size / 2, y + size / 2);
  }
  ctx.restore();
}

/** 没有图片时的占位画面：柔和渐变。 */
function placeholder(ctx: Ctx, seed: string, x: number, y: number, w: number, h: number) {
  const gradient = ctx.createLinearGradient(x, y, x + w, y + h);
  gradient.addColorStop(0, nameColor(seed));
  gradient.addColorStop(1, nameColor(seed + "·"));
  ctx.fillStyle = gradient;
  ctx.fillRect(x, y, w, h);
}

function picture(ctx: Ctx, path: string | undefined, seed: string, x: number, y: number, w: number, h: number) {
  const image = imageOf(path);
  if (image) cover(ctx, image, x, y, w, h);
  else placeholder(ctx, seed, x, y, w, h);
}

function heartPath(ctx: Ctx, cx: number, cy: number, size: number) {
  const r = size / 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy + r * 0.85);
  ctx.bezierCurveTo(cx - r * 1.5, cy - r * 0.05, cx - r * 0.55, cy - r * 1.15, cx, cy - r * 0.4);
  ctx.bezierCurveTo(cx + r * 0.55, cy - r * 1.15, cx + r * 1.5, cy - r * 0.05, cx, cy + r * 0.85);
  ctx.closePath();
}

function statusBar(ctx: Ctx, r: ScreenRect, u: number, color: string) {
  ctx.fillStyle = color;
  font(ctx, 16 * u, 600);
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText("9:41", r.x + 54 * u, r.y + 26 * u);
  // 信号、Wi-Fi、电池
  const right = r.x + r.w - 26 * u;
  ctx.beginPath();
  ctx.roundRect(right - 25 * u, r.y + 20 * u, 22 * u, 11 * u, 3 * u);
  ctx.lineWidth = 1.2 * u;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.fillRect(right - 23 * u, r.y + 22 * u, 15 * u, 7 * u);
  for (let i = 0; i < 4; i++) ctx.fillRect(right - 64 * u + i * 4.5 * u, r.y + (29 - 3 * i) * u, 3 * u, (3 + 3 * i) * u);
  ctx.beginPath();
  ctx.arc(right - 37 * u, r.y + 31 * u, 9 * u, -Math.PI * 0.75, -Math.PI * 0.25);
  ctx.lineTo(right - 37 * u, r.y + 31 * u);
  ctx.closePath();
  ctx.fill();
}

function fillScreen(ctx: Ctx, r: ScreenRect, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(r.x, r.y, r.w, r.h);
}

/** 横屏时的手机外壳（屏幕之外）。 */
function phoneBody(ctx: Ctx, r: ScreenRect, color: string) {
  const bezel = r.w * 0.035;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x - bezel, r.y - bezel, r.w + bezel * 2, r.h + bezel * 2, r.w * 0.14);
  ctx.roundRect(r.x, r.y, r.w, r.h, r.w * 0.11);
  ctx.fillStyle = color;
  ctx.fill("evenodd");
  // 灵动岛
  ctx.beginPath();
  ctx.roundRect(r.x + r.w * 0.36, r.y + r.w * 0.03, r.w * 0.28, r.w * 0.075, r.w * 0.04);
  ctx.fillStyle = "#000000";
  ctx.fill();
  ctx.restore();
}

// ---- 各模板 ----

interface PostTheme { bg: string; fg: string; sub: string; line: string }

/** IG 帖子（或小红书笔记）的一屏：页头、图片区、操作栏、文案。`imageX` 为图片区内容的横向偏移。 */
function postScreen(ctx: Ctx, template: Extract<VideoTemplate, { kind: "post" }>, post: TemplatePost, r: ScreenRect, u: number, theme: PostTheme, liked: boolean, pop: number, drawImages: (x: number, y: number, w: number, h: number) => void, dots: { count: number; index: number }) {
  const xhs = template.platform === "xhs";
  fillScreen(ctx, r, theme.bg);
  statusBar(ctx, r, u, theme.fg);
  let y = r.y + 54 * u;
  const left = r.x + 14 * u;
  ctx.textBaseline = "middle";
  // 页头
  ctx.fillStyle = theme.fg;
  font(ctx, 22 * u, 600);
  ctx.textAlign = "left";
  ctx.fillText("‹", left, y + 18 * u);
  avatar(ctx, post.avatar, post.user, left + 22 * u, y + 2 * u, 34 * u);
  font(ctx, 15 * u, 600);
  ctx.fillText(post.user, left + 64 * u, y + 19 * u);
  if (xhs) {
    ctx.beginPath();
    ctx.roundRect(r.x + r.w - 84 * u, y + 5 * u, 64 * u, 28 * u, 14 * u);
    ctx.strokeStyle = "#ff2442";
    ctx.lineWidth = 1.2 * u;
    ctx.stroke();
    ctx.fillStyle = "#ff2442";
    font(ctx, 14 * u, 500);
    ctx.textAlign = "center";
    ctx.fillText("关注", r.x + r.w - 52 * u, y + 19 * u);
  } else {
    ctx.textAlign = "right";
    font(ctx, 20 * u, 700);
    ctx.fillText("···", r.x + r.w - 16 * u, y + 17 * u);
  }
  y += 44 * u;
  // 图片区
  const imageH = r.w * (xhs ? 4 / 3 : 5 / 4);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, y, r.w, imageH);
  ctx.clip();
  drawImages(r.x, y, r.w, imageH);
  if (pop > 0) {
    const scale = pop < 0.25 ? easeOut(pop / 0.25) * 1.15 : pop < 0.4 ? 1.15 - ((pop - 0.25) / 0.15) * 0.15 : 1;
    ctx.globalAlpha = pop > 0.7 ? 1 - (pop - 0.7) / 0.3 : 1;
    ctx.shadowColor = "rgba(0,0,0,0.3)";
    ctx.shadowBlur = 20 * u;
    heartPath(ctx, r.x + r.w / 2, y + imageH / 2, 110 * u * scale);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  }
  ctx.restore();
  y += imageH;
  // 多图圆点
  if (dots.count > 1) {
    for (let i = 0; i < dots.count; i++) {
      ctx.beginPath();
      ctx.arc(r.x + r.w / 2 + (i - (dots.count - 1) / 2) * 10 * u, y + 14 * u, 3 * u, 0, Math.PI * 2);
      ctx.fillStyle = i === dots.index ? (xhs ? "#ff2442" : "#0095f6") : theme.line;
      ctx.fill();
    }
  }
  const likeColor = liked ? (xhs ? "#ff2442" : "#ff3040") : theme.fg;
  const count = liked ? bump(post.likes) : post.likes;
  if (xhs) {
    y += 30 * u;
    ctx.fillStyle = theme.fg;
    ctx.textAlign = "left";
    font(ctx, 18 * u, 600);
    const lines = wrapLines(ctx, post.caption, r.w - 28 * u, 3);
    lines.forEach((line, i) => ctx.fillText(line, left, y + 12 * u + i * 26 * u));
    // 底栏
    const bar = r.y + r.h - 56 * u;
    ctx.fillStyle = theme.line;
    ctx.fillRect(r.x, bar, r.w, 1 * u);
    ctx.beginPath();
    ctx.roundRect(left, bar + 10 * u, r.w * 0.42, 36 * u, 18 * u);
    ctx.fillStyle = theme.line;
    ctx.fill();
    ctx.fillStyle = theme.sub;
    font(ctx, 14 * u);
    ctx.fillText("说点什么...", left + 14 * u, bar + 28 * u);
    heartPath(ctx, r.x + r.w * 0.6, bar + 28 * u, 22 * u);
    if (liked) {
      ctx.fillStyle = likeColor;
      ctx.fill();
    } else {
      ctx.strokeStyle = theme.fg;
      ctx.lineWidth = 1.8 * u;
      ctx.stroke();
    }
    ctx.fillStyle = theme.fg;
    font(ctx, 13 * u);
    ctx.fillText(count, r.x + r.w * 0.6 + 16 * u, bar + 28 * u);
    ctx.fillText("☆ 收藏", r.x + r.w * 0.76, bar + 28 * u);
    return;
  }
  // 操作栏：心形、评论、分享、收藏
  y += 24 * u;
  heartPath(ctx, left + 12 * u, y, 26 * u);
  if (liked) {
    ctx.fillStyle = likeColor;
    ctx.fill();
  } else {
    ctx.strokeStyle = theme.fg;
    ctx.lineWidth = 2 * u;
    ctx.stroke();
  }
  ctx.strokeStyle = theme.fg;
  ctx.lineWidth = 2 * u;
  ctx.beginPath();
  ctx.arc(left + 54 * u, y, 11 * u, Math.PI * 0.75, Math.PI * 2.55);
  ctx.lineTo(left + 43 * u, y + 11 * u);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(left + 80 * u, y - 10 * u);
  ctx.lineTo(left + 104 * u, y - 10 * u);
  ctx.lineTo(left + 92 * u, y + 11 * u);
  ctx.lineTo(left + 89 * u, y);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(r.x + r.w - 30 * u, y - 11 * u);
  ctx.lineTo(r.x + r.w - 12 * u, y - 11 * u);
  ctx.lineTo(r.x + r.w - 12 * u, y + 12 * u);
  ctx.lineTo(r.x + r.w - 21 * u, y + 4 * u);
  ctx.lineTo(r.x + r.w - 30 * u, y + 12 * u);
  ctx.closePath();
  ctx.stroke();
  y += 30 * u;
  ctx.fillStyle = theme.fg;
  ctx.textAlign = "left";
  font(ctx, 15 * u, 600);
  ctx.fillText(`${count} 次赞`, left, y);
  y += 26 * u;
  font(ctx, 15 * u, 600);
  const name = post.user + " ";
  ctx.fillText(name, left, y);
  const nameWidth = ctx.measureText(name).width;
  font(ctx, 15 * u);
  const lines = wrapLines(ctx, post.caption, r.w - 28 * u - nameWidth, 2);
  lines.forEach((line, i) => ctx.fillText(line, left + (i ? 0 : nameWidth), y + i * 22 * u));
  ctx.fillStyle = theme.sub;
  font(ctx, 13 * u);
  ctx.fillText("2 小时前", left, y + lines.length * 22 * u + 6 * u);
}

/** “2.3万”“1,024”之类的点赞数加一。 */
function bump(likes: string) {
  const digits = likes.replace(/,/g, "");
  return /^\d+$/.test(digits) ? (Number(digits) + 1).toLocaleString("en-US") : likes;
}

function drawPost(ctx: Ctx, template: Extract<VideoTemplate, { kind: "post" }>, state: TemplateState, r: ScreenRect, u: number) {
  const theme: PostTheme = template.dark ? { bg: "#000000", fg: "#f5f5f5", sub: "#a8a8a8", line: "#363636" } : { bg: "#ffffff", fg: "#111111", sub: "#8e8e8e", line: "#e6e6e6" };
  const posts = template.posts.length ? template.posts : [{ user: "user", caption: "", likes: "0" }];
  const index = state.index as number;
  const likes = state.likes as number[];
  const pop = state.pop as number;
  const current = clamp(Math.round(index), 0, posts.length - 1);
  if (template.motion === "carousel") {
    // 帖内多图：页头与文案取第一条，图片区左右滑。
    const first = posts[0]!;
    postScreen(ctx, template, first, r, u, theme, likes.length > 0, pop, (x, y, w, h) => {
      posts.forEach((post, i) => {
        const left = x + (i - index) * w;
        if (left < x + w && left + w > x) picture(ctx, post.image, post.caption + i, left, y, w, h);
      });
    }, { count: posts.length, index: current });
    return;
  }
  if (template.motion === "swipe") {
    posts.forEach((post, i) => {
      const offset = (i - index) * r.w;
      if (Math.abs(offset) >= r.w) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      ctx.translate(offset, 0);
      postScreen(ctx, template, post, r, u, theme, likes.includes(i), Math.round(index) === i ? pop : 0, (x, y, w, h) => picture(ctx, post.image, post.caption + i, x, y, w, h), { count: 0, index: 0 });
      ctx.restore();
    });
    return;
  }
  // 信息流：帖子竖排，按索引上滚；顶栏固定。
  const top = 98 * u;
  const block = r.w * 1.25 + 44 * u + 120 * u;
  fillScreen(ctx, r, theme.bg);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y + top, r.w, r.h - top);
  ctx.clip();
  posts.forEach((post, i) => {
    const y = r.y + top - 54 * u + (i - index) * block;
    if (y > r.y + r.h || y + block < r.y) return;
    ctx.save();
    ctx.translate(0, y - r.y);
    // 只画内容部分：去掉状态栏后的帖子。
    ctx.beginPath();
    ctx.rect(r.x, r.y + 54 * u, r.w, block);
    ctx.clip();
    postScreen(ctx, template, post, r, u, theme, likes.includes(i), Math.round(index) === i ? pop : 0, (x, yy, w, h) => picture(ctx, post.image, post.caption + i, x, yy, w, h), { count: 0, index: 0 });
    ctx.restore();
  });
  ctx.restore();
  ctx.fillStyle = theme.bg;
  ctx.fillRect(r.x, r.y, r.w, top);
  statusBar(ctx, r, u, theme.fg);
  ctx.fillStyle = theme.fg;
  ctx.font = `italic 600 ${26 * u}px "Segoe Script", "Brush Script MT", cursive`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Instagram", r.x + 14 * u, r.y + 76 * u);
  ctx.fillStyle = theme.line;
  ctx.fillRect(r.x, r.y + top - 1 * u, r.w, 1 * u);
}

function drawChat(ctx: Ctx, template: Extract<VideoTemplate, { kind: "chat" }>, state: TemplateState, r: ScreenRect, u: number) {
  const wechat = template.app === "wechat";
  const dark = !!template.dark;
  const bg = wechat ? (dark ? "#111111" : "#ededed") : dark ? "#000000" : "#ffffff";
  const fg = dark ? "#f2f2f2" : "#111111";
  fillScreen(ctx, r, bg);
  const pops = state.pops as number[];
  const header = 98 * u;
  const footer = 64 * u;
  const size = 17 * u;
  const avatarSize = wechat ? 40 * u : 28 * u;
  const maxBubble = r.w * 0.66;
  font(ctx, size);
  // 排版：每条消息的高度（图片为固定尺寸）。
  const layout = template.messages.map(message => {
    if (message.image) return { lines: [] as string[], w: 150 * u, h: 200 * u };
    const lines = wrapLines(ctx, message.text, maxBubble - 24 * u);
    const w = Math.max(...lines.map(line => ctx.measureText(line).width)) + 24 * u;
    return { lines, w, h: lines.length * size * 1.4 + 20 * u };
  });
  const gap = wechat ? 18 * u : 8 * u;
  const stamp = template.time ? 36 * u : 0;
  // 内容按弹出进度占位，超出可视区时上滚使最新一条可见。
  let content = stamp;
  layout.forEach((item, i) => { content += (item.h + gap) * clamp(pops[i] ?? 0, 0, 1); });
  const view = r.h - header - footer - 16 * u;
  const scroll = Math.max(0, content - view);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y + header, r.w, r.h - header - footer);
  ctx.clip();
  let y = r.y + header + 16 * u - scroll;
  if (template.time && (pops[0] ?? 0) > 0) {
    ctx.fillStyle = dark ? "#777777" : "#9a9a9a";
    font(ctx, 13 * u);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(template.time, r.x + r.w / 2, y + 10 * u);
  }
  y += stamp;
  template.messages.forEach((message, i) => {
    const pop = pops[i] ?? 0;
    const item = layout[i]!;
    if (pop <= 0) return;
    const mine = message.from === "me";
    const side = 12 * u;
    const avatarX = mine ? r.x + r.w - side - avatarSize : r.x + side;
    const bubbleX = mine ? (wechat ? avatarX - 10 * u - item.w : r.x + r.w - side - item.w) : wechat ? avatarX + avatarSize + 10 * u : avatarX + avatarSize + 8 * u;
    ctx.save();
    ctx.globalAlpha = clamp(pop * 1.5, 0, 1);
    // 弹出：从说话人一侧放大。
    const originX = mine ? bubbleX + item.w : bubbleX;
    const scale = 0.7 + 0.3 * pop;
    ctx.translate(originX, y);
    ctx.scale(scale, scale);
    ctx.translate(-originX, -y);
    if (wechat || !mine) avatar(ctx, mine ? template.myAvatar : template.avatar, mine ? "我" : template.title, avatarX, wechat ? y : y + item.h - avatarSize, avatarSize, wechat ? 5 * u : avatarSize / 2);
    if (message.image) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(bubbleX, y, item.w, item.h, 8 * u);
      ctx.clip();
      picture(ctx, message.image, message.text + i, bubbleX, y, item.w, item.h);
      ctx.restore();
    } else {
      const fill = wechat ? (mine ? "#95ec69" : dark ? "#2c2c2c" : "#ffffff") : mine ? "#3797f0" : dark ? "#262626" : "#efefef";
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(bubbleX, y, item.w, item.h, wechat ? 6 * u : 20 * u);
      ctx.fill();
      if (wechat) {
        // 气泡小尖角
        const tipX = mine ? bubbleX + item.w : bubbleX;
        const dir = mine ? 1 : -1;
        ctx.beginPath();
        ctx.moveTo(tipX, y + 14 * u);
        ctx.lineTo(tipX + dir * 6 * u, y + 20 * u);
        ctx.lineTo(tipX, y + 26 * u);
        ctx.fill();
      }
      ctx.fillStyle = !wechat && mine ? "#ffffff" : wechat && mine ? "#111111" : fg;
      font(ctx, size);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      item.lines.forEach((line, n) => ctx.fillText(line, bubbleX + 12 * u, y + 10 * u + size * 0.7 + n * size * 1.4));
    }
    ctx.restore();
    y += (item.h + gap) * clamp(pop, 0, 1);
  });
  ctx.restore();
  // 顶栏
  ctx.fillStyle = wechat ? (dark ? "#1e1e1e" : "#ededed") : bg;
  ctx.fillRect(r.x, r.y, r.w, header);
  statusBar(ctx, r, u, fg);
  ctx.fillStyle = fg;
  ctx.textBaseline = "middle";
  const title = state.typing ? (wechat ? "对方正在输入..." : "正在输入…") : template.title;
  if (wechat) {
    font(ctx, 17 * u, 600);
    ctx.textAlign = "center";
    ctx.fillText(title, r.x + r.w / 2, r.y + 76 * u);
    font(ctx, 26 * u, 400);
    ctx.textAlign = "left";
    ctx.fillText("‹", r.x + 14 * u, r.y + 74 * u);
    ctx.textAlign = "right";
    font(ctx, 20 * u, 700);
    ctx.fillText("···", r.x + r.w - 16 * u, r.y + 74 * u);
  } else {
    font(ctx, 26 * u, 400);
    ctx.textAlign = "left";
    ctx.fillText("‹", r.x + 12 * u, r.y + 74 * u);
    avatar(ctx, template.avatar, template.title, r.x + 36 * u, r.y + 58 * u, 34 * u);
    font(ctx, 16 * u, 600);
    ctx.fillText(template.title, r.x + 80 * u, r.y + (state.typing ? 68 : 75) * u);
    if (state.typing) {
      ctx.fillStyle = dark ? "#a8a8a8" : "#8e8e8e";
      font(ctx, 12 * u);
      ctx.fillText(title, r.x + 80 * u, r.y + 86 * u);
    }
  }
  ctx.fillStyle = dark ? "#2a2a2a" : wechat ? "#d6d6d6" : "#efefef";
  ctx.fillRect(r.x, r.y + header - 1 * u, r.w, 1 * u);
  // 底栏输入框
  const bar = r.y + r.h - footer;
  ctx.fillStyle = wechat ? (dark ? "#1e1e1e" : "#f7f7f7") : bg;
  ctx.fillRect(r.x, bar, r.w, footer);
  ctx.beginPath();
  if (wechat) {
    ctx.roundRect(r.x + 52 * u, bar + 12 * u, r.w - 140 * u, 38 * u, 5 * u);
    ctx.fillStyle = dark ? "#2c2c2c" : "#ffffff";
    ctx.fill();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.6 * u;
    for (const cx of [r.x + 28 * u, r.x + r.w - 68 * u, r.x + r.w - 30 * u]) {
      ctx.beginPath();
      ctx.arc(cx, bar + 31 * u, 13 * u, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = fg;
    font(ctx, 20 * u, 300);
    ctx.textAlign = "center";
    ctx.fillText("+", r.x + r.w - 30 * u, bar + 31 * u);
  } else {
    ctx.roundRect(r.x + 12 * u, bar + 10 * u, r.w - 24 * u, 42 * u, 21 * u);
    ctx.strokeStyle = dark ? "#363636" : "#dbdbdb";
    ctx.lineWidth = 1.2 * u;
    ctx.stroke();
    ctx.fillStyle = dark ? "#a8a8a8" : "#8e8e8e";
    font(ctx, 15 * u);
    ctx.textAlign = "left";
    ctx.fillText("发消息…", r.x + 30 * u, bar + 31 * u);
  }
}

const appColors: Record<string, string> = { 微信: "#07c160", WeChat: "#07c160", Instagram: "#d62976", IG: "#d62976", 抖音: "#111111", 短信: "#34c759", 信息: "#34c759", 微博: "#e6162d", 小红书: "#ff2442", QQ: "#12b7f5" };

function drawNotify(ctx: Ctx, template: Extract<VideoTemplate, { kind: "notify" }>, state: TemplateState, width: number, height: number) {
  const k = state.k as number;
  if (k <= 0) return;
  const u = Math.min(width, (height * 9) / 16) / 390;
  const w = Math.min(width - 16 * u, 374 * u);
  const x = (width - w) / 2;
  const pad = 14 * u;
  font(ctx, 15 * u);
  const body = wrapLines(ctx, template.body, w - pad * 2 - 50 * u, 2);
  const h = 62 * u + body.length * 20 * u;
  const top = 12 * u;
  const y = top - (1 - k) * (h + top + 10 * u);
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.25)";
  ctx.shadowBlur = 24 * u;
  ctx.shadowOffsetY = 6 * u;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 22 * u);
  ctx.fillStyle = "rgba(246,246,246,0.96)";
  ctx.fill();
  ctx.restore();
  const icon = 38 * u;
  const image = imageOf(template.icon);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + pad, y + pad, icon, icon, 9 * u);
  ctx.clip();
  if (image) cover(ctx, image, x + pad, y + pad, icon, icon);
  else {
    ctx.fillStyle = appColors[template.app] ?? "#0a84ff";
    ctx.fillRect(x + pad, y + pad, icon, icon);
    ctx.fillStyle = "#ffffff";
    font(ctx, 18 * u, 600);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText([...template.app][0] ?? "!", x + pad + icon / 2, y + pad + icon / 2);
  }
  ctx.restore();
  const textX = x + pad + icon + 12 * u;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = "#111111";
  font(ctx, 15 * u, 600);
  ctx.fillText(template.title, textX, y + pad + 10 * u);
  ctx.textAlign = "right";
  ctx.fillStyle = "#8e8e93";
  font(ctx, 13 * u);
  ctx.fillText("现在", x + w - pad, y + pad + 10 * u);
  ctx.textAlign = "left";
  ctx.fillStyle = "#222222";
  font(ctx, 15 * u);
  body.forEach((line, i) => ctx.fillText(line, textX, y + pad + 34 * u + i * 20 * u));
}

const tagColors: Record<string, string> = { 爆: "#bd0000", 沸: "#f86400", 热: "#ff9406", 新: "#ff3852" };

function drawTrending(ctx: Ctx, template: Extract<VideoTemplate, { kind: "trending" }>, state: TemplateState, r: ScreenRect, u: number) {
  const dark = !!template.dark;
  const fg = dark ? "#eeeeee" : "#222222";
  fillScreen(ctx, r, dark ? "#121212" : "#ffffff");
  // 页头渐变
  const head = ctx.createLinearGradient(r.x, r.y, r.x, r.y + 150 * u);
  head.addColorStop(0, dark ? "#3a1416" : "#ffe3d6");
  head.addColorStop(1, dark ? "#121212" : "#ffffff");
  ctx.fillStyle = head;
  ctx.fillRect(r.x, r.y, r.w, 150 * u);
  statusBar(ctx, r, u, fg);
  ctx.fillStyle = "#ff3852";
  font(ctx, 26 * u, 800);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(template.title ?? "微博热搜", r.x + 18 * u, r.y + 84 * u);
  font(ctx, 15 * u, 500);
  ["热搜", "文娱", "要闻", "同城"].forEach((tab, i) => {
    ctx.fillStyle = i === 0 ? fg : dark ? "#888888" : "#939393";
    ctx.fillText(tab, r.x + 18 * u + i * 62 * u, r.y + 122 * u);
  });
  ctx.fillStyle = "#ff3852";
  ctx.fillRect(r.x + 22 * u, r.y + 136 * u, 24 * u, 3 * u);
  const reveal = state.reveal as number;
  const glow = state.glow as number;
  const rowH = 54 * u;
  template.items.forEach((item, i) => {
    const appear = clamp(reveal * template.items.length * 0.8 - i * 0.6, 0, 1);
    if (appear <= 0) return;
    const y = r.y + 156 * u + i * rowH;
    if (y > r.y + r.h) return;
    ctx.save();
    ctx.globalAlpha = appear;
    ctx.translate(0, (1 - appear) * 14 * u);
    if (template.highlight === i && glow > 0) {
      ctx.fillStyle = `rgba(255, 200, 60, ${0.28 * glow})`;
      ctx.fillRect(r.x, y, r.w, rowH);
      ctx.fillStyle = `rgba(255, 56, 82, ${glow})`;
      ctx.fillRect(r.x, y, 4 * u, rowH);
    }
    const rankColors = ["#ff3852", "#ff8a00", "#ffbe00"];
    ctx.fillStyle = rankColors[i] ?? (dark ? "#888888" : "#ff9406");
    font(ctx, 18 * u, 800);
    ctx.textAlign = "center";
    ctx.fillText(String(i + 1), r.x + 30 * u, y + rowH / 2);
    ctx.textAlign = "left";
    ctx.fillStyle = fg;
    font(ctx, 16 * u, template.highlight === i && glow > 0 ? 700 : 400);
    const text = wrapLines(ctx, item.text, r.w - 150 * u, 1)[0] ?? "";
    ctx.fillText(text, r.x + 52 * u, y + rowH / 2);
    const textEnd = r.x + 52 * u + ctx.measureText(text).width;
    if (item.heat) {
      ctx.fillStyle = dark ? "#777777" : "#a0a0a0";
      font(ctx, 12 * u);
      ctx.fillText(item.heat, textEnd + 8 * u, y + rowH / 2 + 1 * u);
    }
    if (item.tag) {
      const size = 20 * u;
      const tagX = r.x + r.w - 18 * u - size;
      ctx.beginPath();
      ctx.roundRect(tagX, y + (rowH - size) / 2, size, size, 4 * u);
      ctx.fillStyle = tagColors[item.tag] ?? "#ff9406";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      font(ctx, 13 * u, 700);
      ctx.textAlign = "center";
      ctx.fillText(item.tag, tagX + size / 2, y + rowH / 2 + 0.5 * u);
    }
    ctx.fillStyle = dark ? "#222222" : "#f2f2f2";
    ctx.fillRect(r.x + 52 * u, y + rowH - 1 * u, r.w - 52 * u, 1 * u);
    ctx.restore();
  });
}

function handset(ctx: Ctx, cx: number, cy: number, size: number, angle: number) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.strokeStyle = "#ffffff";
  ctx.lineCap = "round";
  ctx.lineWidth = size * 0.22;
  ctx.beginPath();
  ctx.arc(0, size * 0.55, size * 0.7, Math.PI * 1.22, Math.PI * 1.78);
  ctx.stroke();
  ctx.lineWidth = size * 0.3;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * size * 0.5, size * 0.05);
    ctx.lineTo(side * size * 0.55, size * 0.18);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCall(ctx: Ctx, template: Extract<VideoTemplate, { kind: "call" }>, state: TemplateState, r: ScreenRect, u: number) {
  const image = imageOf(template.avatar);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  if (image) {
    ctx.filter = `blur(${Math.round(40 * u)}px) brightness(0.45)`;
    cover(ctx, image, r.x - 60 * u, r.y - 60 * u, r.w + 120 * u, r.h + 120 * u);
    ctx.filter = "none";
  } else {
    const gradient = ctx.createLinearGradient(r.x, r.y, r.x, r.y + r.h);
    gradient.addColorStop(0, "#2b2f3a");
    gradient.addColorStop(1, "#0d0e12");
    ctx.fillStyle = gradient;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }
  ctx.restore();
  statusBar(ctx, r, u, "#ffffff");
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h * 0.3;
  const size = 110 * u;
  // 两道向外扩散的光圈
  const ring = state.ring as number;
  for (const phase of [ring, (ring + 0.5) % 1]) {
    ctx.beginPath();
    ctx.arc(cx, cy, (size / 2) * (1 + phase * 0.7), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255,255,255,${0.45 * (1 - phase)})`;
    ctx.lineWidth = 2.5 * u;
    ctx.stroke();
  }
  avatar(ctx, template.avatar, template.name, cx - size / 2, cy - size / 2, size);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  font(ctx, 32 * u, 500);
  ctx.fillText(template.name, cx, cy + size / 2 + 44 * u);
  ctx.fillStyle = "rgba(255,255,255,0.7)";
  font(ctx, 17 * u);
  ctx.fillText(template.subtitle, cx, cy + size / 2 + 82 * u);
  const buttonY = r.y + r.h - 130 * u;
  const button = 72 * u;
  [["#ff3b30", "拒绝", r.x + r.w * 0.27, Math.PI * 0.75], ["#34c759", "接听", r.x + r.w * 0.73, 0]].forEach(([color, label, x, angle]) => {
    ctx.beginPath();
    ctx.arc(x as number, buttonY, button / 2, 0, Math.PI * 2);
    ctx.fillStyle = color as string;
    ctx.fill();
    handset(ctx, x as number, buttonY, 34 * u, angle as number);
    ctx.fillStyle = "#ffffff";
    font(ctx, 15 * u);
    ctx.fillText(label as string, x as number, buttonY + button / 2 + 24 * u);
  });
}

function drawFrame(ctx: Ctx, template: Extract<VideoTemplate, { kind: "frame" }>, r: ScreenRect, width: number, height: number) {
  if (template.background !== "transparent") {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.roundRect(r.x, r.y, r.w, r.h, r.w * 0.11);
    ctx.fillStyle = template.background;
    ctx.fill("evenodd");
    ctx.restore();
  }
  phoneBody(ctx, r, template.color);
}

/** 在画面大小的画布上绘制模板在某一状态的样子。 */
export function drawTemplate(ctx: Ctx, template: VideoTemplate, state: TemplateState, width: number, height: number) {
  const r = screenRect(width, height, template.kind);
  const u = r.w / 390;
  ctx.save();
  if (template.kind === "notify") drawNotify(ctx, template, state, width, height);
  else if (template.kind === "frame") drawFrame(ctx, template, r, width, height);
  else {
    if (r.framed) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, r.w * 0.11);
      ctx.clip();
    }
    if (template.kind === "post") drawPost(ctx, template, state, r, u);
    else if (template.kind === "chat") drawChat(ctx, template, state, r, u);
    else if (template.kind === "trending") drawTrending(ctx, template, state, r, u);
    else drawCall(ctx, template, state, r, u);
    if (r.framed) {
      ctx.restore();
      phoneBody(ctx, r, "#1c1c1e");
    }
  }
  ctx.restore();
}

/** 模板在画面上的范围（预览选框）。 */
export function templateBox(template: VideoTemplate, width: number, height: number) {
  if (template.kind === "notify") {
    const u = Math.min(width, (height * 9) / 16) / 390;
    const w = Math.min(width - 16 * u, 374 * u);
    return { x: (width - w) / 2, y: 12 * u, w, h: 100 * u };
  }
  const r = screenRect(width, height, template.kind);
  return template.kind === "frame" ? { x: 0, y: 0, w: width, h: height } : { x: r.x, y: r.y, w: r.w, h: r.h };
}

/** 导出：按帧取状态，相同状态合并为一段。返回 [开始, 结束) 秒（相对起点）与状态。 */
export function templateRuns(template: VideoTemplate, duration: number, fps: number): { start: number; end: number; key: string; state: TemplateState }[] {
  const runs: { start: number; end: number; key: string; state: TemplateState }[] = [];
  const frames = Math.max(1, Math.ceil(duration * fps));
  for (let frame = 0; frame < frames; frame++) {
    const time = frame / fps;
    const state = templateState(template, time, duration, fps);
    const key = JSON.stringify(state);
    const last = runs[runs.length - 1];
    if (last && last.key === key) last.end = Math.min(duration, (frame + 1) / fps);
    else runs.push({ start: time, end: Math.min(duration, (frame + 1) / fps), key, state });
  }
  return runs;
}

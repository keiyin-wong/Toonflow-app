// 安全区避让：把文字、贴纸和画中画挪进平台安全区（避开抖音 / Reels / Shorts 的按钮、标题与文案），
// 并让字幕避开同一时间的其他图形。尺寸按绘制规则估算（与 captions.ts 的换行、内边距一致），不依赖画布。

import type { VideoClip, VideoDoc, VideoText } from "./types";
import { platformZones } from "./guides";
import { boxSize, magneticTrack, patchClips, patchTexts, placeAll } from "./timeline";
import { isKeyed } from "./videoModel";

export type SafePlatform = "tiktok" | "reels" | "shorts" | "all" | "generic";
export const safePlatforms: Record<SafePlatform, string> = { tiktok: "抖音 / TikTok", reels: "Instagram Reels", shorts: "YouTube Shorts", all: "三个平台都避开", generic: "通用安全区（四边 5%）" };

/** 画面比例的盒子：左上 (x0, y0)，右下 (x1, y1)。 */
export interface Box { x0: number; y0: number; x1: number; y1: number }
interface Area { left: number; top: number; right: number; bottom: number }

const round = (value: number) => Math.round(value * 10000) / 10000;
const generic: Area = { left: 0.05, top: 0.05, right: 0.05, bottom: 0.05 };

/** 平台安全区边距（画面比例）。横屏工程没有竖屏平台界面，一律用通用安全区。 */
export function safeArea(doc: VideoDoc, platform: SafePlatform): { area: Area; note?: string } {
  if (platform === "generic") return { area: generic };
  if (doc.width >= doc.height) return { area: generic, note: "横屏工程没有竖屏平台的按钮区，按通用安全区（四边 5%）处理" };
  if (platform === "all") {
    const zones = Object.values(platformZones);
    return { area: { left: Math.max(...zones.map(zone => zone.left)), top: Math.max(...zones.map(zone => zone.top)), right: Math.max(...zones.map(zone => zone.right)), bottom: Math.max(...zones.map(zone => zone.bottom)) } };
  }
  return { area: platformZones[platform] };
}

/** 估算一个字符的宽度（字号的倍数）：中日韩与全角字符约 1，空格 0.3，其余约 0.56（粗体 0.6）。 */
const charWidth = (char: string, bold: boolean) => (char === " " ? 0.3 : /[⺀-￯\u{1f000}-\u{1faff}]/u.test(char) ? 1 : bold ? 0.6 : 0.56);

/** 文字项在画面中占的范围（含底框内边距）；手机界面模板铺满画面，返回 null。 */
export function textBox(doc: VideoDoc, text: VideoText, style = text.style): Box | null {
  if (text.template) return null;
  const W = doc.width;
  const H = doc.height;
  const cx = style.x * W;
  const cy = style.y * H;
  let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  if (text.shape) {
    const w = text.shape.w * W;
    const h = text.shape.h * H;
    box = { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
  }
  if (text.text.trim()) {
    const size = Math.max(6, (style.size / 100) * H);
    const spacing = style.letterSpacing ? (size * style.letterSpacing) / 100 : 0;
    const max = Math.max(size, style.maxWidth * W);
    const widths: number[] = [];
    for (const paragraph of text.text.split("\n")) {
      let width = 0;
      for (const char of paragraph) {
        const next = charWidth(char, style.bold) * size + spacing;
        if (width && width + next > max) { widths.push(width); width = next; } else width += next;
      }
      widths.push(width);
    }
    const blockWidth = Math.max(1, ...widths);
    const blockHeight = widths.length * size * (style.lineHeight ?? 1.3);
    const pad = size * 0.3;
    const own = { x0: cx - blockWidth / 2 - pad * 1.4, y0: cy - blockHeight / 2 - pad, x1: cx + blockWidth / 2 + pad * 1.4, y1: cy + blockHeight / 2 + pad };
    box = box ? { x0: Math.min(box.x0, own.x0), y0: Math.min(box.y0, own.y0), x1: Math.max(box.x1, own.x1), y1: Math.max(box.y1, own.y1) } : own;
  }
  if (!box) return null;
  return { x0: box.x0 / W, y0: box.y0 / H, x1: box.x1 / W, y1: box.y1 / H };
}

/** 画中画、贴图片段的范围；铺满画面的片段（宽高都超过 90%）不算图形，返回 null。 */
export function clipBox(doc: VideoDoc, clip: VideoClip): Box | null {
  const { w, h } = boxSize(doc, clip);
  const fw = w / doc.width;
  const fh = h / doc.height;
  if (fw >= 0.9 && fh >= 0.9) return null;
  const x = clip.x ?? 0.5;
  const y = clip.y ?? 0.5;
  return { x0: x - fw / 2, y0: y - fh / 2, x1: x + fw / 2, y1: y + fh / 2 };
}

/** 一条轴上把 [a, b] 挪进 [low, high]：返回位移与需要的缩放（放不下时缩小并居中）。 */
function fitAxis(a: number, b: number, low: number, high: number): { shift: number; scale: number } {
  const size = b - a;
  const room = high - low;
  if (size > room) return { shift: (low + high) / 2 - (a + b) / 2, scale: room / size };
  if (a < low) return { shift: low - a, scale: 1 };
  if (b > high) return { shift: high - b, scale: 1 };
  return { shift: 0, scale: 1 };
}

/**
 * 让文字放得进 `room`（宽、高为画面比例）：先收窄换行宽度（多换几行），仍放不下再缩小字号与底框。
 * 只缩字号不行：换行宽度不变时，字变小后每行能放更多字，文字块照样那么宽。
 */
function fitText(doc: VideoDoc, text: VideoText, room: { w: number; h: number }): Pick<VideoText, "style" | "shape"> {
  let style = { ...text.style };
  let shape = text.shape;
  for (let step = 0; step < 16; step++) {
    const box = textBox(doc, { ...text, shape }, style);
    if (!box) break;
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    if (w <= room.w + 1e-6 && h <= room.h + 1e-6) break;
    const pad = ((style.size / 100) * doc.height * 0.3 * 2.8) / doc.width;
    if (w > room.w + 1e-6 && !shape && style.maxWidth > room.w - pad - 0.01) {
      style = { ...style, maxWidth: round(Math.max(0.05, room.w - pad - 0.01)) };
      continue;
    }
    const k = Math.min(room.w / w, room.h / h, 0.95);
    style = { ...style, size: round(style.size * Math.max(0.5, k * 0.98)) };
    if (shape) shape = { ...shape, w: round(shape.w * k), h: round(shape.h * k) };
  }
  return { style, ...(shape && { shape }) };
}

const overlaps = (p: Box, q: Box) => p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;

export interface SafeZoneOptions {
  platform?: SafePlatform;
  /** 只处理这些文字或片段；省略时处理时间线上所有文字、贴纸与画中画。 */
  ids?: string[];
  /** 字幕避开同一时间的其他图形（默认 true）。 */
  avoidOverlap?: boolean;
}

/**
 * 把文字、贴纸、画中画挪进安全区，放不下的缩小。字幕轨（名称含“字幕”，或位于画面下半部的普通文字）
 * 再避开同一时间出现的其他图形：先往上挪到图形上方，上方放不下就挪到下方。
 * 跳过：隐藏的项、隐藏轨、手机界面模板、铺满画面的片段、V1、带位置关键帧的片段（只提示）。
 */
export function avoidSafeZone(doc: VideoDoc, options: SafeZoneOptions = {}): { doc: VideoDoc; moved: string[]; notes: string[] } {
  const { area, note } = safeArea(doc, options.platform ?? "all");
  const notes: string[] = note ? [note] : [];
  const low = { x: area.left, y: area.top };
  const high = { x: 1 - area.right, y: 1 - area.bottom };
  const hiddenTracks = new Set(doc.tracks.filter(track => track.hidden).map(track => track.id));
  const lockedTracks = new Set(doc.tracks.filter(track => track.locked).map(track => track.id));
  const wanted = options.ids ? new Set(options.ids) : null;
  const magneticId = magneticTrack(doc).id;
  const places = placeAll(doc);
  const moved = new Set<string>();
  let next = doc;

  // 1. 挪进安全区。
  for (const text of doc.texts) {
    if (wanted && !wanted.has(text.id)) continue;
    if (text.hidden || hiddenTracks.has(text.track) || lockedTracks.has(text.track)) continue;
    const box = textBox(next, text);
    if (!box) continue;
    const fx = fitAxis(box.x0, box.x1, low.x, high.x);
    const fy = fitAxis(box.y0, box.y1, low.y, high.y);
    if (!fx.shift && !fy.shift && fx.scale === 1 && fy.scale === 1) continue;
    const fitted = fx.scale < 1 || fy.scale < 1 ? fitText(next, text, { w: high.x - low.x, h: high.y - low.y }) : { style: text.style };
    const after = textBox(next, { ...text, ...fitted }, fitted.style) ?? box;
    const sx = fitAxis(after.x0, after.x1, low.x, high.x).shift;
    const sy = fitAxis(after.y0, after.y1, low.y, high.y).shift;
    next = patchTexts(next, [text.id], () => ({ ...fitted, style: { ...fitted.style, x: round(fitted.style.x + sx), y: round(fitted.style.y + sy) } }));
    moved.add(text.id);
  }
  for (const clip of doc.clips) {
    if (wanted && !wanted.has(clip.id)) continue;
    if (clip.kind === "audio" || clip.kind === "effect" || clip.track === magneticId || clip.hidden || hiddenTracks.has(clip.track) || lockedTracks.has(clip.track)) continue;
    if (doc.tracks.find(track => track.id === clip.track)?.kind !== "video") continue;
    const box = clipBox(next, clip);
    if (!box) continue;
    const fx = fitAxis(box.x0, box.x1, low.x, high.x);
    const fy = fitAxis(box.y0, box.y1, low.y, high.y);
    if (!fx.shift && !fy.shift && fx.scale === 1 && fy.scale === 1) continue;
    if (isKeyed(clip, "x") || isKeyed(clip, "y") || clip.moveTo) {
      notes.push(`${clip.name}（${clip.id}）有位置动画，没有挪动，请手动检查是否超出安全区`);
      continue;
    }
    const scale = Math.min(fx.scale, fy.scale);
    // 缩小后中心不变、尺寸按比例缩，再重新算一次位移。
    const patched: VideoClip = { ...clip, ...(scale < 1 && { scale: round((clip.scale ?? 1) * scale * 0.98) }) };
    const after = clipBox(next, patched) ?? box;
    const sx = fitAxis(after.x0, after.x1, low.x, high.x).shift;
    const sy = fitAxis(after.y0, after.y1, low.y, high.y).shift;
    next = patchClips(next, [clip.id], { ...(scale < 1 && { scale: patched.scale }), x: round((clip.x ?? 0.5) + sx), y: round((clip.y ?? 0.5) + sy) });
    moved.add(clip.id);
  }

  // 2. 字幕避开同一时间的其他图形。
  if (options.avoidOverlap ?? true) {
    const textTrackNames = new Map(next.tracks.map(track => [track.id, track.name]));
    const isCaption = (text: VideoText) => !text.shape && !text.template && (textTrackNames.get(text.track)?.includes("字幕") || text.style.y > 0.6);
    const obstacles: { id: string; start: number; end: number; box: Box }[] = [];
    for (const text of next.texts) {
      if (isCaption(text) || text.hidden || hiddenTracks.has(text.track)) continue;
      const box = textBox(next, text);
      if (box) obstacles.push({ id: text.id, start: text.start, end: text.start + text.duration, box });
    }
    for (const clip of next.clips) {
      if (clip.kind === "audio" || clip.kind === "effect" || clip.track === magneticId || clip.hidden || hiddenTracks.has(clip.track)) continue;
      if (next.tracks.find(track => track.id === clip.track)?.kind !== "video") continue;
      const box = clipBox(next, clip);
      const place = places.get(clip.id);
      if (box && place) obstacles.push({ id: clip.id, start: place.start, end: place.end, box });
    }
    for (const text of next.texts) {
      if (!isCaption(text) || (wanted && !wanted.has(text.id)) || text.hidden || hiddenTracks.has(text.track) || lockedTracks.has(text.track)) continue;
      let box = textBox(next, text)!;
      const blocking = obstacles.filter(item => item.start < text.start + text.duration && text.start < item.end && overlaps(item.box, box));
      if (!blocking.length) continue;
      const height = box.y1 - box.y0;
      const gap = 0.01;
      const above = Math.min(...blocking.map(item => item.box.y0)) - gap - height;
      const below = Math.max(...blocking.map(item => item.box.y1)) + gap;
      const target = above >= low.y ? above : below + height <= high.y ? below : null;
      if (target === null) {
        notes.push(`字幕「${text.text.slice(0, 12)}」与图形 ${blocking.map(item => item.id).join("、")} 重叠，上下都放不下，请手动调整`);
        continue;
      }
      const shift = target - box.y0;
      next = patchTexts(next, [text.id], item => ({ style: { ...item.style, y: round(item.style.y + shift) } }));
      box = { ...box, y0: box.y0 + shift, y1: box.y1 + shift };
      moved.add(text.id);
    }
  }
  return { doc: next, moved: [...moved], notes };
}

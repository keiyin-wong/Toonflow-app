// 自动调色与色彩检查：从片段里抽几帧小图，算亮度、反差、饱和度与过曝 / 欠曝比例，
// 自动调色把它们拉到适合手机观看的中间值（亮度 → 对比度 → 饱和度，与导出滤镜顺序一致）。

import type { VideoClip } from "./types";

/** 抽出的 RGB 帧：`count` 帧 `w`×`h`，每像素 3 字节。 */
export interface RgbFrames { w: number; h: number; count: number; data: Uint8Array }

export interface ColorStats {
  /** 平均亮度 0–1。 */
  luma: number;
  /** 亮度标准差（反差）0–0.5。 */
  spread: number;
  /** 平均饱和度 0–1。 */
  saturation: number;
  /** 过曝（亮度 > 0.96）与欠曝（< 0.04）像素比例。 */
  clipped: { high: number; low: number };
  /** 亮度直方图，10 档，比例。 */
  histogram: number[];
  /** 平均颜色偏向：R−G、B−G（−1–1），偏色明显时提示。 */
  cast: { red: number; blue: number };
}

const round = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function colorStats(frames: RgbFrames): ColorStats {
  const pixels = frames.w * frames.h * frames.count;
  if (!pixels) throw new Error("没有读到画面");
  let lumaSum = 0;
  let lumaSquares = 0;
  let saturationSum = 0;
  let high = 0;
  let low = 0;
  let red = 0;
  let blue = 0;
  const histogram = new Array<number>(10).fill(0);
  for (let i = 0; i < pixels; i++) {
    const r = frames.data[i * 3]! / 255;
    const g = frames.data[i * 3 + 1]! / 255;
    const b = frames.data[i * 3 + 2]! / 255;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    lumaSum += luma;
    lumaSquares += luma * luma;
    saturationSum += max ? (max - min) / max : 0;
    if (luma > 0.96) high++;
    if (luma < 0.04) low++;
    red += r - g;
    blue += b - g;
    histogram[Math.min(9, Math.floor(luma * 10))]!++;
  }
  const luma = lumaSum / pixels;
  return {
    luma: round(luma), spread: round(Math.sqrt(Math.max(0, lumaSquares / pixels - luma * luma))), saturation: round(saturationSum / pixels),
    clipped: { high: round(high / pixels), low: round(low / pixels) }, histogram: histogram.map(count => round(count / pixels)),
    cast: { red: round(red / pixels), blue: round(blue / pixels) },
  };
}

/** 文字说明，给 Agent 与提示用。 */
export function describeColor(stats: ColorStats): string[] {
  const notes: string[] = [];
  if (stats.luma < 0.32) notes.push("偏暗");
  else if (stats.luma > 0.62) notes.push("偏亮");
  if (stats.spread < 0.14) notes.push("反差低、发灰");
  else if (stats.spread > 0.3) notes.push("反差很强");
  if (stats.saturation < 0.15) notes.push("颜色很淡");
  else if (stats.saturation > 0.55) notes.push("颜色过浓");
  if (stats.clipped.high > 0.05) notes.push(`${Math.round(stats.clipped.high * 100)}% 过曝`);
  if (stats.clipped.low > 0.08) notes.push(`${Math.round(stats.clipped.low * 100)}% 死黑`);
  if (stats.cast.red > 0.06) notes.push("偏红 / 偏暖");
  if (stats.cast.blue > 0.06) notes.push("偏蓝 / 偏冷");
  if (stats.cast.red < -0.06 && stats.cast.blue < -0.06) notes.push("偏绿");
  return notes.length ? notes : ["曝光与颜色正常"];
}

/** 让画面接近目标（平均亮度 0.46、反差 0.2、饱和度 0.32）的亮度 / 对比度 / 饱和度，幅度有上限，不会调过头。 */
export function autoColorPatch(stats: ColorStats, target = { luma: 0.46, spread: 0.2, saturation: 0.32 }): Pick<VideoClip, "brightness" | "contrast" | "saturation"> {
  const contrast = clamp(target.spread / Math.max(0.05, stats.spread), 0.85, 1.3);
  // 导出先乘亮度、再按 0.5 为中心拉对比度：(luma·b − 0.5)·c + 0.5 = 目标。
  const brightness = clamp(((target.luma - 0.5) / contrast + 0.5) / Math.max(0.05, stats.luma), 0.75, 1.4);
  const saturation = stats.saturation < 0.04 ? 1 : clamp(target.saturation / stats.saturation, 0.8, 1.35);
  return { brightness: round(brightness, 2), contrast: round(contrast, 2), saturation: round(saturation, 2) };
}

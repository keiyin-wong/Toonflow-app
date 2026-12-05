// 自动换画幅（横转竖时画面跟随主体）：在低分辨率灰度帧上找细节与运动最集中的位置，像摄影师一样平滑跟随，
// 写成片段 x（或 y）位置关键帧。片段改为“填充”，超出画面的部分被裁掉。

import type { VideoClip, VideoDoc, VideoKeyframe } from "./types";
import { boxSize, tidyKeys } from "./videoModel";
import { patchClips } from "./timeline";

/** 抽帧：每帧 `w`×`h` 的灰度像素，`times` 为源文件秒。 */
export interface GrayFrames { w: number; h: number; times: number[]; data: Uint8Array }

export interface ReframeOptions {
  /** 主体偏离当前取景超过取景宽度的这个比例才移动（默认 0.12），越小越跟得紧。 */
  deadZone?: number;
}

/** 片段在画面上溢出的方向与可移动范围：`span` 为取景窗口占源画面的比例。 */
export function reframeAxis(doc: VideoDoc, clip: VideoClip): { axis: "x" | "y"; span: number } | null {
  const fill = { ...clip, fit: "fill" as const, scale: 1 };
  const box = boxSize(doc, fill);
  if (box.w > doc.width * 1.02) return { axis: "x", span: doc.width / box.w };
  if (box.h > doc.height * 1.02) return { axis: "y", span: doc.height / box.h };
  return null;
}

/** 每帧沿 `axis` 的能量分布：边缘强度 + 2 × 与上一帧的差（运动的人比静止背景更重要）；同时返回每帧与上一帧的平均差（判断镜头切换）。 */
function profiles(frames: GrayFrames, axis: "x" | "y") {
  const { w, h, data } = frames;
  const count = frames.times.length;
  const length = axis === "x" ? w : h;
  const result: Float64Array[] = [];
  const change: number[] = [];
  for (let f = 0; f < count; f++) {
    const base = f * w * h;
    const previous = f > 0 ? base - w * h : -1;
    const profile = new Float64Array(length);
    let diffSum = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = base + y * w + x;
        const gx = data[i + 1]! - data[i - 1]!;
        const gy = data[i + w]! - data[i - w]!;
        const diff = previous >= 0 ? Math.abs(data[i]! - data[previous + y * w + x]!) : 0;
        diffSum += diff;
        // 画面中部略加权：主体通常不贴边。
        const along = axis === "x" ? x / w : y / h;
        const across = axis === "x" ? y / h : x / w;
        const prior = 0.6 + 0.4 * Math.sin(Math.PI * across);
        profile[axis === "x" ? x : y]! += (Math.hypot(gx, gy) + 2 * diff) * prior * (0.85 + 0.15 * Math.sin(Math.PI * along));
      }
    }
    result.push(profile);
    change.push(diffSum / Math.max(1, (w - 2) * (h - 2)));
  }
  return { result, change, length };
}

/** 窗口宽 `span`（比例）时，能量最多的窗口中心（0–1）。 */
function bestWindow(profile: Float64Array, span: number): number {
  const length = profile.length;
  const width = Math.max(1, Math.round(span * length));
  if (width >= length) return 0.5;
  let sum = 0;
  for (let i = 0; i < width; i++) sum += profile[i]!;
  let best = sum;
  let at = 0;
  for (let i = width; i < length; i++) {
    sum += profile[i]! - profile[i - width]!;
    if (sum > best + 1e-9) {
      best = sum;
      at = i - width + 1;
    }
  }
  // 平分时偏向中间：与中间窗口能量相差不到 3% 时取中间。
  const middle = Math.round((length - width) / 2);
  let centre = 0;
  for (let i = middle; i < middle + width; i++) centre += profile[i]!;
  if (centre >= best * 0.97) at = middle;
  return (at + width / 2) / length;
}

/**
 * 主体位置随时间的平滑路径（源画面比例，窗口中心）。
 * 摄影师式跟随：主体留在死区内时不动；超出时缓动到新位置；镜头切换时直接跳到新位置。
 */
export function focusPath(frames: GrayFrames, axis: "x" | "y", span: number, options: ReframeOptions = {}): { time: number; at: number; cut: boolean }[] {
  const { result, change } = profiles(frames, axis);
  const low = span / 2;
  const high = 1 - span / 2;
  const raw = result.map(profile => Math.min(high, Math.max(low, bestWindow(profile, span))));
  // 3 帧中值，去掉单帧跳动。
  const steady = raw.map((value, i) => {
    const window = raw.slice(Math.max(0, i - 1), i + 2).sort((a, b) => a - b);
    return window[Math.floor(window.length / 2)]!;
  });
  const meanChange = change.reduce((sum, value) => sum + value, 0) / Math.max(1, change.length);
  const dead = (options.deadZone ?? 0.12) * span;
  const path: { time: number; at: number; cut: boolean }[] = [];
  let current = steady[0] ?? 0.5;
  steady.forEach((target, i) => {
    const cut = i > 0 && change[i]! > Math.max(18, meanChange * 3);
    if (cut) current = target;
    else if (Math.abs(target - current) > dead) current = target;
    path.push({ time: frames.times[i]!, at: current, cut });
  });
  return path;
}

/**
 * 路径转为片段位置关键帧（相对片段起点的时间线秒）：只在取景移动处加关键帧，移动用缓入缓出，镜头切换处保持后跳变。
 * `centre` 把源画面位置换成片段中心在画面中的位置。
 */
export function reframeKeys(path: { time: number; at: number; cut: boolean }[], clip: VideoClip, centre: (at: number) => number): VideoKeyframe[] {
  const speed = clip.kind === "image" ? 1 : clip.speed ?? 1;
  const local = (time: number) => Math.max(0, (time - clip.in) / speed);
  const keys: VideoKeyframe[] = [];
  const push = (t: number, v: number, ease: VideoKeyframe["ease"]) => {
    const last = keys[keys.length - 1];
    if (last && Math.abs(last.t - t) < 1e-3) Object.assign(last, { v, ease });
    else keys.push({ t: Math.round(t * 1000) / 1000, v: Math.round(v * 10000) / 10000, ease });
  };
  let previous: number | null = null;
  path.forEach((point, i) => {
    const t = local(point.time);
    if (previous === null) push(t, centre(point.at), "inOut");
    else if (Math.abs(point.at - previous) > 1e-4) {
      const before = local(path[i - 1]!.time);
      if (point.cut) {
        // 切换前一帧保持旧位置，切点处直接到新位置。
        push(Math.max(before, t - 0.04), centre(previous), "hold");
        push(t, centre(point.at), "inOut");
      } else {
        // 移动约 0.8 秒，从上一个采样点开始。
        push(before, centre(previous), "inOut");
        push(Math.max(before + 0.2, Math.min(t + 0.4, before + 0.8)), centre(point.at), "inOut");
      }
    }
    previous = point.at;
  });
  return keys.length > 1 ? keys : [];
}

/** 片段中心位置：让源画面 `at` 处落在画面中央，且不露出黑边。 */
export function centreFor(doc: VideoDoc, clip: VideoClip, axis: "x" | "y", at: number): number {
  const box = boxSize(doc, { ...clip, fit: "fill", scale: 1 });
  const ratio = axis === "x" ? box.w / doc.width : box.h / doc.height;
  const limit = (ratio - 1) / 2;
  return 0.5 + Math.min(limit, Math.max(-limit, (0.5 - at) * ratio));
}

/** 把片段改为填充画面并写入跟随主体的位置关键帧；画幅与画面一致时不改。 */
export function reframeClip(doc: VideoDoc, clip: VideoClip, frames: GrayFrames, options: ReframeOptions = {}): { doc: VideoDoc; note: string } {
  if (!clip.width || !clip.height) throw new Error("片段尺寸未知，等素材读取完成后再试");
  const fit = reframeAxis(doc, clip);
  if (!fit) return { doc, note: "片段比例与画面一致，不需要换画幅" };
  if (!frames.times.length) throw new Error("没有读到画面");
  const path = focusPath(frames, fit.axis, fit.span, options);
  const centre = (at: number) => centreFor(doc, clip, fit.axis, at);
  const keys = reframeKeys(path, clip, centre);
  const other = fit.axis === "x" ? "y" : "x";
  const next = patchClips(doc, [clip.id], {
    fit: "fill", scale: 1, [fit.axis]: Math.round(centre(path[0]!.at) * 10000) / 10000, [other]: 0.5,
    keys: tidyKeys({ ...clip.keys, scale: undefined, [other]: undefined, [fit.axis]: keys.length ? keys : undefined }),
  });
  const moves = keys.length ? path.filter((point, i) => i > 0 && point.at !== path[i - 1]!.at).length : 0;
  const cuts = path.filter(point => point.cut).length;
  return { doc: next, note: `${fit.axis === "x" ? "左右" : "上下"}跟随主体，取景移动 ${moves} 次${cuts ? `，镜头切换 ${cuts} 处` : ""}` };
}

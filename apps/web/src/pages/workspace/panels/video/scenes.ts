// 镜头切换检测：FFmpeg 低帧率解码并计算相邻帧的 scene 分数，这里解析结果、去抖，并据此切开片段或加标记。
// 参照 OpenChatCut 的 scene-detection/detect 重新实现，时间单位为源文件秒。

import type { VideoDoc } from "./types";
import { isStill, placeAll, splitItems, uid } from "./timeline";

export interface SceneOptions { threshold?: number; minScene?: number }
export interface SceneChange { time: number; score: number; kind: "cut" | "transition" }

/** 解析 `metadata=print` 输出：每帧一行 pts_time，随后一行 lavfi.scene_score。 */
export function parseSceneScores(text: string): { time: number; score: number }[] {
  const result: { time: number; score: number }[] = [];
  let time: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const pts = /\bpts_time:([-+\d.eE]+)/.exec(line);
    if (pts) {
      time = Number.isFinite(Number(pts[1])) ? Number(pts[1]) : null;
      continue;
    }
    const score = /\blavfi\.scene_score=([-+\d.eE]+)/.exec(line);
    if (!score || time === null) continue;
    if (Number.isFinite(Number(score[1]))) result.push({ time, score: Number(score[1]) });
    time = null;
  }
  return result;
}

export const sceneThreshold = (value?: number) => Math.min(0.95, Math.max(0.05, value ?? 0.3));

/**
 * 排序、过滤并去抖：距开头或结尾不足 `minScene` 的不算；相距不足 `minScene` 的候选只保留分数最高的，避免闪光造成多个切点。
 * 分数达到 max(0.4, 阈值×1.25) 视为硬切，其余为渐变转场。
 */
export function normalizeScenes(candidates: { time: number; score: number }[], duration: number, options: SceneOptions = {}): SceneChange[] {
  const threshold = sceneThreshold(options.threshold);
  const minScene = Math.max(0.1, options.minScene ?? 0.75);
  const merged: { time: number; score: number }[] = [];
  for (const candidate of [...candidates].filter(item => item.score >= threshold && item.time >= minScene && item.time <= duration - minScene).sort((a, b) => a.time - b.time)) {
    const previous = merged[merged.length - 1];
    if (!previous || candidate.time - previous.time >= minScene) merged.push(candidate);
    else if (candidate.score > previous.score) merged[merged.length - 1] = candidate;
  }
  const hardCut = Math.max(0.4, threshold * 1.25);
  return merged.slice(0, 500).map(item => ({ time: Math.round(item.time * 1000) / 1000, score: Math.round(item.score * 1000) / 1000, kind: item.score >= hardCut ? "cut" : "transition" }));
}

/** 镜头切换在时间线上的位置，只保留片段可见范围内部的。 */
export function sceneTimes(doc: VideoDoc, clipId: string, scenes: SceneChange[]): number[] {
  const clip = doc.clips.find(item => item.id === clipId);
  if (!clip) throw new Error(`没有片段 ${clipId}`);
  if (clip.kind !== "video") throw new Error(`片段 ${clipId} 不是视频`);
  const place = placeAll(doc).get(clip.id)!;
  const speed = isStill(clip) ? 1 : clip.speed ?? 1;
  return scenes.map(scene => place.start + (scene.time - clip.in) / speed).filter(t => t > place.start + 0.05 && t < place.end - 0.05);
}

/** 在每个镜头切换处把片段切开，返回新时间线与切出的片段 id（不含第一段）。 */
export function splitAtScenes(doc: VideoDoc, clipId: string, times: number[]): { doc: VideoDoc; made: string[] } {
  let next = doc;
  let current = clipId;
  const made: string[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    const result = splitItems(next, [current], time);
    const second = result.made[current];
    if (!second) continue;
    next = result.doc;
    current = second;
    made.push(second);
  }
  return { doc: next, made };
}

/** 在镜头切换处加标记，同一位置（±0.02 秒）已有标记时跳过。 */
export function addSceneMarkers(doc: VideoDoc, times: number[]): { doc: VideoDoc; made: string[] } {
  const markers = times.filter(time => !doc.markers.some(marker => Math.abs(marker.time - time) < 0.02)).map(time => ({ id: uid(), time: Math.round(time * 1000) / 1000, label: "镜头" }));
  return { doc: markers.length ? { ...doc, markers: [...doc.markers, ...markers] } : doc, made: markers.map(marker => marker.id) };
}

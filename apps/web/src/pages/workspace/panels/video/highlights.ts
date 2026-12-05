// 精彩片段：按音量、声音起伏（台词、打斗、音效）与画面动作给素材每半秒打分，挑出得分最高、互不重叠的几段。
// 不用模型；给了关键词时，念到关键词的位置额外加分（需要逐词文稿）。时间单位为源文件秒。

import type { Samples, Span } from "./audioAnalysis";
import type { GrayFrames } from "./reframe";
import type { Word } from "./transcript";

export interface HighlightOptions {
  /** 要几段，默认 3。 */
  count?: number;
  /** 每段秒数，默认 5。 */
  length?: number;
  /** 关键词：念到它的位置额外加分。 */
  query?: string;
}
export interface Highlight { start: number; end: number; score: number; reasons: string[] }
interface Signals { samples?: Samples | null; frames?: GrayFrames | null; words?: Word[] | null }

const step = 0.5;
const round = (value: number) => Math.round(value * 1000) / 1000;
const toDb = (value: number) => 20 * Math.log10(Math.max(value, 1e-6));

/** 稳健标准分：减中位数、除以 MAD，限制在 ±3，一段很响的爆音不会压低其余部分的差别。 */
function robust(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const deviations = values.map(value => Math.abs(value - median)).sort((a, b) => a - b);
  const mad = (deviations[Math.floor(deviations.length / 2)] ?? 0) * 1.4826;
  // 几乎不变的信号（静止画面、恒定底噪）不参与区分。
  if (mad < 1e-6) return values.map(() => 0);
  return values.map(value => Math.max(-3, Math.min(3, (value - median) / mad)));
}

/** 每格的音量（dB）与声音起伏（20 毫秒能量上升量之和）。 */
function audioFeatures({ rate, data }: Samples, from: number, count: number) {
  const hop = Math.max(1, Math.round(rate * 0.02));
  const loud: number[] = [];
  const onset: number[] = [];
  for (let cell = 0; cell < count; cell++) {
    const a = Math.floor((from + cell * step) * rate);
    const b = Math.min(data.length, Math.floor((from + (cell + 1) * step) * rate));
    let sum = 0;
    let rise = 0;
    let previous: number | null = null;
    for (let at = a; at < b; at += hop) {
      let energy = 0;
      const end = Math.min(b, at + hop);
      for (let i = at; i < end; i++) energy += data[i]! * data[i]!;
      sum += energy;
      const level = toDb(Math.sqrt(energy / Math.max(1, end - at)));
      if (previous !== null && level > previous) rise += level - previous;
      previous = level;
    }
    loud.push(b > a ? toDb(Math.sqrt(sum / (b - a))) : -120);
    onset.push(rise);
  }
  return { loud, onset };
}

/** 每格的画面变化：相邻灰度小图逐像素差的平均值，没有帧的格子取最近一帧的值。 */
function motionFeature(frames: GrayFrames, from: number, count: number): number[] {
  const size = frames.w * frames.h;
  const diffs: { time: number; value: number }[] = [];
  for (let index = 1; index < frames.times.length; index++) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Math.abs(frames.data[index * size + i]! - frames.data[(index - 1) * size + i]!);
    diffs.push({ time: frames.times[index]!, value: sum / size });
  }
  if (!diffs.length) return Array.from({ length: count }, () => 0);
  return Array.from({ length: count }, (_, cell) => {
    const middle = from + (cell + 0.5) * step;
    let best = diffs[0]!;
    for (const diff of diffs) if (Math.abs(diff.time - middle) < Math.abs(best.time - middle)) best = diff;
    return best.value;
  });
}

/** 源文件 [from, to) 内每半秒一格的综合得分与各项标准分。 */
export function highlightScores(signals: Signals, from: number, to: number, query?: string) {
  const count = Math.max(1, Math.floor((to - from) / step));
  const features: { name: string; weight: number; values: number[] }[] = [];
  if (signals.samples) {
    const { loud, onset } = audioFeatures(signals.samples, from, count);
    features.push({ name: "音量高", weight: 0.4, values: robust(loud) }, { name: "声音起伏多", weight: 0.3, values: robust(onset) });
  }
  if (signals.frames && signals.frames.times.length > 1) features.push({ name: "画面动作大", weight: 0.3, values: robust(motionFeature(signals.frames, from, count)) });
  const weights = features.reduce((sum, feature) => sum + feature.weight, 0) || 1;
  const score = Array.from({ length: count }, (_, cell) => features.reduce((sum, feature) => sum + (feature.weight / weights) * feature.values[cell]!, 0));
  const target = query?.toLowerCase().replace(/\s+/g, "");
  if (target && signals.words?.length) {
    // 关键词可能被拆成几个词：把相邻词拼起来找，命中范围内的格子加分。
    const words = signals.words;
    const hit = new Set<number>();
    for (let first = 0; first < words.length; first++) {
      let text = "";
      for (let last = first; last < Math.min(words.length, first + 8); last++) {
        text += words[last]!.text.toLowerCase().replace(/\s+/g, "");
        if (!text.includes(target)) continue;
        const a = Math.max(0, Math.floor((words[first]!.start - from) / step));
        const b = Math.min(count - 1, Math.floor((words[last]!.end - from) / step));
        for (let cell = a; cell <= b; cell++) hit.add(cell);
        break;
      }
    }
    for (const cell of hit) score[cell]! += 2;
    if (hit.size) features.push({ name: `念到“${query}”`, weight: 0, values: score.map((_, cell) => (hit.has(cell) ? 3 : 0)) });
  }
  return { count, score, features };
}

/**
 * 挑出得分最高、互不重叠的 `count` 段，每段约 `length` 秒，边界挪到附近最安静处（±0.75 秒）方便剪切。
 * 返回按得分从高到低排列；素材比要求的总长还短时整段返回。
 */
export function findHighlights(signals: Signals, from: number, to: number, options: HighlightOptions = {}): Highlight[] {
  const total = to - from;
  if (total <= 0) return [];
  const count = Math.max(1, options.count ?? 3);
  const length = Math.max(1, Math.min(options.length ?? 5, total / count));
  if (length * count >= total - step) return [{ start: round(from), end: round(to), score: 0, reasons: ["素材比要求的总长短，整段保留"] }];
  const { count: cells, score, features } = highlightScores(signals, from, to, options.query);
  const span = Math.max(1, Math.round(length / step));
  const sums: number[] = [];
  for (let cell = 0; cell + span <= cells; cell++) {
    let sum = 0;
    for (let i = cell; i < cell + span; i++) sum += score[i]!;
    sums.push(sum / span);
  }
  const taken: [number, number][] = [];
  const picks: Highlight[] = [];
  const loud = signals.samples ? audioFeatures(signals.samples, from, cells).loud : null;
  // 在 ±0.75 秒内找最安静的格子边界作为剪切点。
  const quietEdge = (cell: number) => {
    if (!loud) return cell;
    let best = cell;
    for (let near = Math.max(0, cell - 1); near <= Math.min(cells, cell + 1); near++) {
      const level = (index: number) => loud[Math.min(cells - 1, Math.max(0, index))]!;
      if (Math.min(level(near - 1), level(near)) < Math.min(level(best - 1), level(best))) best = near;
    }
    return best;
  };
  while (picks.length < count) {
    let best = -1;
    for (let cell = 0; cell < sums.length; cell++) {
      if (taken.some(([a, b]) => cell < b && cell + span > a)) continue;
      if (best < 0 || sums[cell]! > sums[best]!) best = cell;
    }
    if (best < 0) break;
    let a = quietEdge(best);
    let b = quietEdge(best + span);
    // 挪动边界不能压到已选的段。
    for (const [p, q] of taken) {
      if (a < q && a >= p) a = q;
      if (b > p && b <= q) b = p;
    }
    if (b - a < 2) { a = best; b = best + span; }
    taken.push([a, b]);
    const reasons = features
      .map(feature => ({ name: feature.name, value: feature.values.slice(a, b).reduce((sum, value) => sum + value, 0) / Math.max(1, b - a) }))
      .filter(item => item.value > 0.6).sort((p, q) => q.value - p.value).map(item => item.name);
    picks.push({ start: round(from + a * step), end: round(Math.min(to, from + b * step)), score: round(sums[best]!), reasons: reasons.length ? reasons : ["整体比其他部分热闹"] });
  }
  return picks;
}

/** 只保留精彩片段时要切掉的源文件区间（片段 [from, to) 内精彩片段之外的部分）。 */
export function outsideSpans(picks: Highlight[], from: number, to: number): Span[] {
  const kept = [...picks].sort((a, b) => a.start - b.start);
  const spans: Span[] = [];
  let cursor = from;
  for (const pick of kept) {
    if (pick.start - cursor > 0.05) spans.push({ start: cursor, end: pick.start });
    cursor = Math.max(cursor, pick.end);
  }
  if (to - cursor > 0.05) spans.push({ start: cursor, end: to });
  return spans;
}

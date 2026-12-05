// 声音分析：静音段、节拍、积分响度，以及据此修改时间线（去除停顿、节拍标记、卡点、响度标准化）。
// 算法参照 OpenChatCut 的 audio/silence、beats、loudness 重新实现；输入为单声道 PCM，时间单位为源文件秒。

import type { VideoClip, VideoDoc } from "./types";
import { clipLength, isStill, magneticTrack, patchClips, placeAll, removeRange, trim, uid, type Place } from "./timeline";

export interface Samples { rate: number; data: Float32Array }
export interface Span { start: number; end: number }
export interface SilenceOptions { thresholdDb?: number; minSilence?: number; pad?: number }
export interface Beats { bpm: number; confidence: number; beats: number[]; downbeats: number[] }

const toDb = (value: number) => 20 * Math.log10(Math.max(value, 1e-8));
const round = (value: number) => Math.round(value * 1000) / 1000;

// ---- 静音 ----

const envelopeSeconds = 0.05;
/** 整段文件的高位电平低于此值时视为没有可判断的声音。 */
const signalFloorDb = -45;
/** 无论相对阈值多低，高于此电平都不算静音。 */
const absoluteSilenceDb = -35;

function rmsEnvelope({ rate, data }: Samples): Float32Array {
  const window = Math.max(1, Math.round(rate * envelopeSeconds));
  const out = new Float32Array(Math.ceil(data.length / window));
  for (let index = 0; index < out.length; index++) {
    const from = index * window;
    const to = Math.min(from + window, data.length);
    let sum = 0;
    for (let i = from; i < to; i++) sum += data[i]! * data[i]!;
    out[index] = Math.sqrt(sum / (to - from));
  }
  return out;
}

/**
 * 安静段（源文件秒）：以录音 90% 分位电平为参考，低于参考 + `thresholdDb`（且低于 −35 dBFS）的连续段，
 * 长度不少于 `minSilence`，两端各留 `pad` 的气口。
 * ACT: 仅凭电平判断，背景音乐或环境声持续时不会被识别为静音；OpenChatCut 另用 Silero VAD 复核，需要时可接入。
 */
export function detectSilence(samples: Samples, options: SilenceOptions = {}): Span[] {
  const { thresholdDb = -26, minSilence = 0.6, pad = 0.15 } = options;
  const envelope = rmsEnvelope(samples);
  if (!envelope.length) return [];
  const sorted = Float32Array.from(envelope).sort();
  const reference = toDb(sorted[Math.floor(0.9 * (sorted.length - 1))]!);
  if (reference < signalFloorDb) return [];
  const gate = Math.min(reference + thresholdDb, absoluteSilenceDb);
  const spans: Span[] = [];
  let runStart = -1;
  for (let index = 0; index <= envelope.length; index++) {
    const silent = index < envelope.length && toDb(envelope[index]!) < gate;
    if (silent && runStart < 0) runStart = index;
    if (silent || runStart < 0) continue;
    const from = runStart * envelopeSeconds;
    const to = index * envelopeSeconds;
    if (to - from >= minSilence && to - from > 2 * pad) spans.push({ start: round(from + pad), end: round(to - pad) });
    runStart = -1;
  }
  return spans;
}

// ---- 响度 ----

/** 积分响度（近似 LUFS）：400ms 块均方，−70 LUFS 绝对门限。ACT: 未做 K 加权与相对门限，与标准值约差 1–2 dB。 */
export function loudness({ rate, data }: Samples): number {
  if (!data.length) return -70;
  const block = Math.max(1, Math.round(rate * 0.4));
  const squares: number[] = [];
  for (let from = 0; from < data.length; from += block) {
    const to = Math.min(from + block, data.length);
    let sum = 0;
    for (let i = from; i < to; i++) sum += data[i]! * data[i]!;
    squares.push(sum / (to - from));
  }
  const gate = 10 ** ((-70 + 0.691) / 10);
  const kept = squares.filter(value => value > gate);
  const used = kept.length ? kept : squares;
  return round(-0.691 + 10 * Math.log10(Math.max(used.reduce((sum, value) => sum + value, 0) / used.length, 1e-10)));
}

/** 达到目标响度需要的音量倍数，限制在面板允许的 0.05–4。 */
export function gainFor(current: number, target: number): number {
  const gain = 10 ** ((target - current) / 20);
  return Number.isFinite(gain) ? round(Math.min(4, Math.max(0.05, gain))) : 1;
}

// ---- 节拍 ----

const fftSize = 1024;
const hop = 512;

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let i = 0; i < n; i += size) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = i + k;
        const b = a + size / 2;
        const tRe = re[b]! * curRe - im[b]! * curIm;
        const tIm = re[b]! * curIm + im[b]! * curRe;
        re[b] = re[a]! - tRe;
        im[b] = im[a]! - tIm;
        re[a] = re[a]! + tRe;
        im[a] = im[a]! + tIm;
        const nextRe = curRe * stepRe - curIm * stepIm;
        curIm = curRe * stepIm + curIm * stepRe;
        curRe = nextRe;
      }
    }
  }
}

/** 频谱通量起音包络，减去 0.5 秒滑动均值后半波整流。 */
function onsetEnvelope({ rate, data }: Samples): Float64Array {
  const frames = Math.floor((data.length - fftSize) / hop);
  if (frames <= 2) return new Float64Array(0);
  const hann = Float64Array.from({ length: fftSize }, (_, i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1))));
  const previous = new Float64Array(fftSize / 2);
  const flux = new Float64Array(frames);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let frame = 0; frame < frames; frame++) {
    for (let i = 0; i < fftSize; i++) {
      re[i] = data[frame * hop + i]! * hann[i]!;
      im[i] = 0;
    }
    fft(re, im);
    let sum = 0;
    for (let k = 0; k < fftSize / 2; k++) {
      const magnitude = Math.hypot(re[k]!, im[k]!);
      if (magnitude > previous[k]!) sum += magnitude - previous[k]!;
      previous[k] = magnitude;
    }
    flux[frame] = frame ? sum : 0;
  }
  const half = Math.max(1, Math.round(0.25 / (hop / rate)));
  return flux.map((value, frame) => {
    const from = Math.max(0, frame - half);
    const to = Math.min(frames - 1, frame + half);
    let mean = 0;
    for (let i = from; i <= to; i++) mean += flux[i]!;
    return Math.max(0, value - mean / (to - from + 1));
  });
}

/**
 * 固定速度的节拍网格：自相关在 60–180 BPM 内取峰（偏好 120 附近，抑制倍频），相位拟合出等距节拍，4/4 重音挑出每小节首拍。
 * 置信度低于 1.2（人声、环境声）时不给节拍。适合节奏稳定的配乐，变速曲目需分段分析。
 */
export function detectBeats(samples: Samples): Beats {
  const none: Beats = { bpm: 0, confidence: 0, beats: [], downbeats: [] };
  if (samples.data.length < samples.rate * 4) return none;
  const envelope = onsetEnvelope(samples);
  const hopSeconds = hop / samples.rate;
  const minLag = Math.max(2, Math.floor(60 / 180 / hopSeconds));
  const maxLag = Math.ceil(60 / 60 / hopSeconds);
  if (envelope.length < maxLag * 2) return none;
  const correlation = new Float64Array(maxLag + 1);
  let mean = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const n = envelope.length - lag;
    for (let t = 0; t < n; t++) sum += envelope[t]! * envelope[t + lag]!;
    correlation[lag] = sum / n;
    mean += correlation[lag]!;
  }
  mean /= maxLag - minLag + 1;
  if (mean <= 0) return none;
  let best = minLag;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const octaves = Math.log2(60 / (lag * hopSeconds) / 120);
    const score = correlation[lag]! * Math.exp(-0.5 * (octaves / 0.6) ** 2);
    if (score > bestScore) [best, bestScore] = [lag, score];
  }
  let period = best;
  if (best > minLag && best < maxLag) {
    const [y0, y1, y2] = [correlation[best - 1]!, correlation[best]!, correlation[best + 1]!];
    const denominator = y0 - 2 * y1 + y2;
    if (Math.abs(denominator) > 1e-12) period = best + 0.5 * ((y0 - y2) / denominator);
  }
  const confidence = Math.round((correlation[best]! / mean) * 100) / 100;
  if (confidence < 1.2) return { ...none, confidence };
  const sample = (x: number) => {
    const i = Math.floor(x);
    if (i < 0 || i >= envelope.length - 1) return i === envelope.length - 1 ? envelope[i]! : 0;
    return envelope[i]! * (1 - (x - i)) + envelope[i + 1]! * (x - i);
  };
  let offset = 0;
  let offsetScore = -Infinity;
  for (let step = 0; step < 64; step++) {
    const candidate = (step / 64) * period;
    let score = 0;
    for (let x = candidate; x < envelope.length; x += period) score += sample(x);
    if (score > offsetScore) [offset, offsetScore] = [candidate, score];
  }
  const grid: number[] = [];
  for (let x = offset; x < envelope.length; x += period) grid.push(x);
  let phase = 0;
  let phaseScore = -Infinity;
  for (let candidate = 0; candidate < 4; candidate++) {
    let score = 0;
    for (let i = candidate; i < grid.length; i += 4) score += sample(grid[i]!);
    if (score > phaseScore) [phase, phaseScore] = [candidate, score];
  }
  // 起音在进入分析窗口末端时就使通量上升，帧时间按窗口末端计。
  const seconds = (x: number) => round(x * hopSeconds + fftSize / samples.rate);
  return {
    bpm: Math.round((60 / (period * hopSeconds)) * 10) / 10,
    confidence,
    beats: grid.map(seconds),
    downbeats: grid.filter((_, i) => i >= phase && (i - phase) % 4 === 0).map(seconds),
  };
}

// ---- 时间线 ----

/** 源文件秒对应的时间线秒。 */
export const toTimeline = (clip: VideoClip, place: Place, source: number) => place.start + (source - clip.in) / (isStill(clip) ? 1 : clip.speed ?? 1);

/** 源文件片段内的时间段换算为时间线区间，只保留落在片段可见范围内的部分。 */
export function timelineSpans(clip: VideoClip, place: Place, spans: Span[]): Span[] {
  return spans
    .map(span => ({ start: Math.max(place.start, toTimeline(clip, place, span.start)), end: Math.min(place.end, toTimeline(clip, place, span.end)) }))
    .filter(span => span.end - span.start > 0.05);
}

/**
 * 去除片段中的静音段。V1 片段按区间提取（所有未锁定轨道同步切除并前移，保持音画与字幕同步）；
 * 其他轨的片段只切自身，剩下的几段在原位置首尾相接。返回新时间线与切掉的总秒数。
 */
export function removeSpans(doc: VideoDoc, clipId: string, spans: Span[]): { doc: VideoDoc; removed: number } {
  const clip = doc.clips.find(item => item.id === clipId);
  if (!clip) throw new Error(`没有片段 ${clipId}`);
  const place = placeAll(doc).get(clip.id)!;
  const ranges = timelineSpans(clip, place, spans);
  const removed = round(ranges.reduce((sum, range) => sum + range.end - range.start, 0));
  if (!ranges.length) return { doc, removed: 0 };
  if (clip.track === magneticTrack(doc).id) {
    let next = doc;
    for (const range of [...ranges].reverse()) next = removeRange(next, range.start, range.end, true);
    return { doc: next, removed };
  }
  // ACT: 自由轨片段只在本片段内合拢，后面同轨内容不前移，会在片段末尾留出空隙。
  const speed = isStill(clip) ? 1 : clip.speed ?? 1;
  const keep: Span[] = [];
  let cursor = place.start;
  for (const range of ranges) {
    if (range.start - cursor > 0.05) keep.push({ start: cursor, end: range.start });
    cursor = range.end;
  }
  if (place.end - cursor > 0.05) keep.push({ start: cursor, end: place.end });
  let at = place.start;
  const { keys: _keys, fadeIn: _fadeIn, fadeOut: _fadeOut, audioFadeIn: _audioFadeIn, audioFadeOut: _audioFadeOut, ...base } = clip;
  const pieces = keep.map((span, index) => {
    const piece: VideoClip = {
      ...base, id: index ? uid() : clip.id, start: round(at),
      in: round(clip.in + (span.start - place.start) * speed), out: round(clip.in + (span.end - place.start) * speed),
    };
    at += span.end - span.start;
    return piece;
  });
  const index = doc.clips.findIndex(item => item.id === clip.id);
  return { doc: { ...doc, clips: [...doc.clips.slice(0, index), ...pieces, ...doc.clips.slice(index + 1)] }, removed };
}

/** 把源文件中的节拍换算为时间线秒，只保留片段可见范围内的。 */
export function timelineBeats(clip: VideoClip, place: Place, beats: number[]): number[] {
  return beats.map(beat => round(toTimeline(clip, place, beat))).filter(t => t >= place.start - 1e-3 && t <= place.end + 1e-3);
}

/** 在时间线节拍处加标记，已有同一位置（±0.02 秒）的标记不重复添加。 */
export function addBeatMarkers(doc: VideoDoc, times: number[], label: string): { doc: VideoDoc; made: string[] } {
  const markers = times
    .filter(time => !doc.markers.some(marker => Math.abs(marker.time - time) < 0.02))
    .map(time => ({ id: uid(), time, label }));
  return { doc: markers.length ? { ...doc, markers: [...doc.markers, ...markers] } : doc, made: markers.map(marker => marker.id) };
}

/**
 * 卡点：从头依次调整 V1 片段的出点，让每个切点落在之后第一个与片段起点相距至少 `minLength` 的节拍上。
 * 视频不能超出源文件，够不着下一拍时退到之前最近的节拍；图片可任意延长。
 * ACT: 按无转场的首尾相接计算；有转场重叠时切点会提前转场时长。
 */
export function cutToBeats(doc: VideoDoc, times: number[], minLength = 0.5): { doc: VideoDoc; changed: number } {
  const sorted = [...times].sort((a, b) => a - b);
  const magneticId = magneticTrack(doc).id;
  let next = doc;
  let changed = 0;
  let cursor = 0;
  for (const id of doc.clips.filter(clip => clip.track === magneticId).map(clip => clip.id)) {
    const clip = next.clips.find(item => item.id === id)!;
    const length = clipLength(clip);
    const speed = isStill(clip) ? 1 : clip.speed ?? 1;
    const longest = isStill(clip) ? Infinity : cursor + ((clip.srcDuration ?? clip.out) - clip.in) / speed;
    const after = sorted.find(t => t >= cursor + minLength);
    const target = after !== undefined && after <= longest ? after : sorted.filter(t => t >= cursor + minLength && t <= longest).pop();
    if (target === undefined || Math.abs(target - (cursor + length)) < 0.01) {
      cursor += length;
      continue;
    }
    next = trim(next, id, "end", target - (cursor + length));
    const trimmed = next.clips.find(item => item.id === id)!;
    cursor += clipLength(trimmed);
    changed++;
  }
  return { doc: next, changed };
}

/** 设置一批片段的音量。 */
export const setVolumes = (doc: VideoDoc, volumes: Map<string, number>) =>
  [...volumes].reduce((value, [id, volume]) => patchClips(value, [id], { volume }), doc);

// 多机位同步：几台机器（或外接录音）同时录同一场戏，按声音对齐。
// 每个文件取 50 Hz 的声音起伏（能量上升处），互相关找出时间差，再把其他机位放到参考片段上方的新轨道上。

import type { VideoClip, VideoDoc } from "./types";
import type { Samples } from "./audioAnalysis";
import { addTrack, clipLength, patchClips, patchTracks, placeAll, placeClip, splitItems, uid } from "./timeline";

/** 多机位轨道名前缀，showAngle 据此找到其他机位。 */
export const anglePrefix = "机位";

const envelopeRate = 50;
/** 只用开头这么多秒找对齐点，足够长又不会算太久。 */
const searchSeconds = 300;

/** 声音起伏：每 20 毫秒的对数能量相对上一格的上升量，去掉音量差异的影响。 */
export function onsetEnvelope(samples: Samples, from = 0, seconds = searchSeconds): Float32Array {
  const hop = Math.max(1, Math.round(samples.rate / envelopeRate));
  const start = Math.max(0, Math.floor(from * samples.rate));
  const end = Math.min(samples.data.length, start + Math.floor(seconds * samples.rate));
  const count = Math.max(0, Math.floor((end - start) / hop));
  const energy = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let j = start + i * hop, stop = j + hop; j < stop; j++) sum += samples.data[j]! * samples.data[j]!;
    energy[i] = Math.log10(1e-8 + sum / hop);
  }
  const onset = new Float32Array(count);
  for (let i = 1; i < count; i++) onset[i] = Math.max(0, energy[i]! - energy[i - 1]!);
  // 标准化，互相关值可在文件之间比较。
  let mean = 0;
  for (const value of onset) mean += value;
  mean /= Math.max(1, count);
  let deviation = 0;
  for (const value of onset) deviation += (value - mean) ** 2;
  deviation = Math.sqrt(deviation / Math.max(1, count)) || 1;
  for (let i = 0; i < count; i++) onset[i] = (onset[i]! - mean) / deviation;
  return onset;
}

/**
 * `other` 相对 `reference` 的时间差（秒）：reference 的 t 秒对应 other 的 t − lag 秒。
 * `confidence` 为最高峰与次高峰（相隔 1 秒以上）之比，低于 1.3 时结果不可靠。
 */
export function syncOffset(reference: Float32Array, other: Float32Array): { lag: number; confidence: number } {
  const minOverlap = Math.min(5 * envelopeRate, Math.floor(Math.min(reference.length, other.length) / 2));
  const scores: { lag: number; score: number }[] = [];
  for (let lag = -(other.length - minOverlap); lag <= reference.length - minOverlap; lag++) {
    const from = Math.max(0, lag);
    const to = Math.min(reference.length, other.length + lag);
    let sum = 0;
    for (let i = from; i < to; i++) sum += reference[i]! * other[i - lag]!;
    scores.push({ lag, score: sum / Math.sqrt(to - from) });
  }
  if (!scores.length) return { lag: 0, confidence: 0 };
  const best = scores.reduce((a, b) => (b.score > a.score ? b : a));
  const runnerUp = scores.filter(item => Math.abs(item.lag - best.lag) > envelopeRate).reduce((a, b) => (b.score > a.score ? b : a), { lag: 0, score: 1e-9 });
  return { lag: best.lag / envelopeRate, confidence: Math.round((best.score / Math.max(1e-9, runnerUp.score)) * 100) / 100 };
}

/**
 * 按时间差把其他机位放到参考片段上方各自的新轨道上（视频静音并隐藏，需要哪个机位时取消隐藏或切开后显示；
 * 外接录音放到新音轨，参考片段静音）。`lags` 为源文件秒的时间差（见 `syncOffset`）。
 */
export function placeAngles(doc: VideoDoc, referenceId: string, lags: Map<string, number>): { doc: VideoDoc; made: string[]; notes: string[] } {
  const reference = doc.clips.find(clip => clip.id === referenceId);
  if (!reference) throw new Error(`没有片段 ${referenceId}`);
  const referenceStart = placeAll(doc).get(referenceId)!.start;
  const referenceSpeed = reference.speed ?? 1;
  const made: string[] = [];
  const notes: string[] = [];
  let externalAudio = false;
  for (const [id, lag] of lags) {
    const clip = doc.clips.find(item => item.id === id);
    if (!clip) throw new Error(`没有片段 ${id}`);
    if ((clip.speed ?? 1) !== 1 || referenceSpeed !== 1) throw new Error("变速的片段不能做多机位同步");
    // 参考片段源文件 t 秒在时间线 referenceStart + (t − reference.in) 处；other 的 s 秒对应参考 s + lag。
    let start = referenceStart + lag - reference.in;
    let from = 0;
    if (start < 0) {
      from = -start;
      start = 0;
    }
    const length = (clip.srcDuration ?? clip.out) - from;
    if (length <= 0.1) throw new Error(`${clip.name} 与参考片段没有重叠`);
    const kind = clip.kind === "audio" ? "audio" : "video";
    const added = addTrack(doc, kind);
    added.track.name = kind === "video" ? `${anglePrefix}${doc.tracks.filter(item => item.name.startsWith(anglePrefix)).length + 2}` : `外录${doc.tracks.filter(item => item.name.startsWith("外录")).length + 1}`;
    doc = patchTracks(added.doc, added.track.id, { name: added.track.name });
    const angle: VideoClip = { ...clip, track: added.track.id, in: from, out: from + length, transition: undefined };
    doc = { ...doc, clips: doc.clips.map(item => (item.id === id ? angle : item)) };
    doc = placeClip(doc, id, added.track.id, { start });
    if (kind === "video") doc = patchClips(doc, [id], { muted: true, hidden: true });
    else {
      // 外录声音替代参考片段的机内声音：两者联动，移动、修剪参考片段时声音保持同步。
      externalAudio = true;
      const link = doc.clips.find(item => item.id === referenceId)?.link ?? uid();
      doc = patchClips(doc, [id, referenceId], { link });
    }
    made.push(added.track.id);
    notes.push(`${clip.name}：对齐到 ${Math.round(start * 1000) / 1000} 秒（与参考相差 ${Math.round(lag * 1000) / 1000} 秒），放在 ${added.track.name}`);
  }
  if (externalAudio && reference.kind === "video") {
    doc = patchClips(doc, [referenceId], { muted: true });
    notes.push("已静音参考片段的机内声音，改用外接录音");
  }
  notes.push(`参考片段 ${Math.round(clipLength(reference) * 1000) / 1000} 秒；其他机位已静音并隐藏，切到某个机位：在该轨切开片段后对那一段取消隐藏`);
  return { doc, made, notes };
}

/** 把轨道上 [start, end) 内的画面设为显示或隐藏（必要时在两端切开）。 */
function showRange(doc: VideoDoc, trackId: string, start: number, end: number, show: boolean): VideoDoc {
  const inTrack = () => doc.clips.filter(clip => clip.track === trackId);
  for (const at of [start, end]) {
    const places = placeAll(doc);
    const ids = inTrack().filter(clip => places.get(clip.id)!.start < at && places.get(clip.id)!.end > at).map(clip => clip.id);
    if (ids.length) doc = splitItems(doc, ids, at).doc;
  }
  const places = placeAll(doc);
  const inside = inTrack().filter(clip => places.get(clip.id)!.start >= start - 0.02 && places.get(clip.id)!.end <= end + 0.02).map(clip => clip.id);
  return patchClips(doc, inside, { hidden: show ? undefined : true });
}

/** 时间线 [start, end) 切到机位片段 `id` 所在的轨道；`exclusive` 时同时隐藏其他机位轨道这段时间的画面（主机位在 V1，被上方显示的机位盖住）。 */
export function showAngle(doc: VideoDoc, id: string, start: number, end: number, exclusive = true): VideoDoc {
  const clip = doc.clips.find(item => item.id === id);
  if (!clip) throw new Error(`没有片段 ${id}`);
  const track = doc.tracks.find(item => item.id === clip.track)!;
  if (track.magnetic) throw new Error("主机位在 V1，用 showAngle 指定上方机位轨道的片段；要回到主机位，对其他机位 exclusive 隐藏即可");
  if (end - start < 0.1) throw new Error("时间范围太短");
  doc = showRange(doc, track.id, start, end, true);
  if (exclusive) for (const other of doc.tracks) if (other.id !== track.id && other.kind === "video" && other.name.startsWith(anglePrefix)) doc = showRange(doc, other.id, start, end, false);
  return doc;
}

// Agent 剪辑操作：服务端已按 schema 校验参数，这里把一批操作套到时间线上，复用面板自己的纯函数。

import type { VideoClip, VideoDirection, VideoDoc, VideoEase, VideoEffectKind, VideoKeyProp, VideoTemplate, VideoText, VideoTextStyle, VideoTransitionKind } from "./types";
import {
  addEffectTrack, addTrack, clipLength, closeGaps, docLength, effectSeconds, effectTrackFor, insertIndex, magneticTrack, mediaKind, newEffect, patchClips, patchTexts,
  placeAll, placeClip, placeStems, splitItems, subtitleStyle, syncDelete, textSeconds, tidyKeys, titleStyle, transitionSeconds, trim, uid, itemsAcross, fits,
  boxSize, duplicate, frameClip, patchTracks, placeTemplate,
} from "./timeline";
import { newTemplate, templateNames, templateSeconds } from "./phoneUi";
import { autoColorPatch, colorStats, describeColor, type ColorStats, type RgbFrames } from "./colorMatch";
import { onsetEnvelope, placeAngles, showAngle, syncOffset } from "./multicam";
import { captionLines, fillerIndices, removeWords, repeatIndices, timelineWords, type Word } from "./transcript";
import { captionPresets } from "./presets";
import { isNested, isNestedPath } from "./nested";
import { builtinLuts, builtinPrefix } from "./lut";
import { addSceneMarkers, sceneTimes, splitAtScenes, type SceneChange, type SceneOptions } from "./scenes";
import { addBeatMarkers, cutToBeats, detectBeats, detectSilence, gainFor, loudness, removeSpans, setVolumes, timelineBeats, type Beats, type Samples, type SilenceOptions, type Span } from "./audioAnalysis";
import { reframeClip, type GrayFrames } from "./reframe";
import { linkClips, syncLinks, unlinkClips } from "./links";
import { avoidSafeZone, textBox, type SafeZoneOptions } from "./safeZone";
import { findHighlights, outsideSpans, type Highlight, type HighlightOptions } from "./highlights";

type Op =
  | { op: "addMedia"; paths: string[]; track?: string; at?: number }
  | { op: "remove"; ids: string[]; ripple?: boolean }
  | { op: "split"; at: number; ids?: string[] }
  | { op: "trim"; id: string; in?: number; out?: number }
  | { op: "move"; id: string; at: number; track?: string }
  | ({ op: "setClip"; ids: string[]; kenBurns?: boolean; lut?: string; lutAmount?: number } & Partial<Pick<VideoClip, "speed" | "volume" | "muted" | "hidden" | "fit" | "opacity" | "scale" | "x" | "y" | "fadeIn" | "fadeOut" | "audioFadeIn" | "audioFadeOut"
    | "rotation" | "brightness" | "contrast" | "saturation" | "hue" | "sepia" | "grayscale" | "blur" | "blend" | "crop" | "border">>)
  | { op: "transition"; ids: string[]; kind: VideoTransitionKind | "cut"; duration?: number; direction?: VideoDirection; color?: string }
  | { op: "addText"; text: string; start: number; duration?: number; track?: string; style?: "subtitle" | "title" }
  | { op: "setText"; id: string; text?: string; start?: number; duration?: number }
  | { op: "subtitles"; lines: { start: number; end: number; text: string }[]; track?: string; replace?: boolean }
  | { op: "format"; width?: number; height?: number; fps?: number; background?: string }
  | { op: "marker"; time: number; label?: string }
  | { op: "closeGaps"; track?: string }
  | { op: "addTrack"; kind: "video" | "audio" | "text" }
  | ({ op: "setTextStyle"; ids: string[] } & Partial<VideoTextStyle> & Partial<Pick<VideoText, "fadeIn" | "fadeOut" | "motionIn" | "motionOut" | "wipeIn" | "wipeOut">>)
  | { op: "addEffect"; kind: VideoEffectKind; start: number; duration?: number; amount?: number; color?: string; track?: string }
  | { op: "keyframes"; id: string; prop: VideoKeyProp; keys: { t: number; v: number; ease?: VideoEase }[] }
  | ({ op: "removeSilence"; id: string } & SilenceOptions)
  | { op: "beatMarkers"; id: string; downbeats?: boolean }
  | { op: "cutToBeats"; id: string; downbeats?: boolean; minLength?: number }
  | { op: "normalizeLoudness"; ids?: string[]; target?: number }
  | ({ op: "splitScenes"; id: string } & SceneOptions)
  | ({ op: "sceneMarkers"; id: string } & SceneOptions)
  | { op: "cutWords"; id: string; ranges: { from: number; to: number }[] }
  | { op: "cleanSpeech"; id: string; fillers?: boolean; repeats?: boolean; phrases?: boolean }
  | { op: "separateVoice"; id: string; keep?: "voice" | "music" | "both" }
  | { op: "speechSubtitles"; ids: string[]; track?: string; replace?: boolean; maxChars?: number; preset?: string; karaoke?: boolean | string }
  | { op: "reframe"; ids: string[]; deadZone?: number }
  | { op: "phoneScreen"; template: string; start: number; duration?: number; set?: Record<string, unknown> }
  | { op: "setPhoneScreen"; id: string; set: Record<string, unknown> }
  | { op: "phoneFrame"; id: string }
  | { op: "autoColor"; ids: string[] }
  | { op: "multicamSync"; reference: string; ids: string[] }
  | { op: "showAngle"; id: string; start: number; end: number; exclusive?: boolean }
  | { op: "duplicate"; ids: string[] }
  | { op: "setTrack"; id: string; name?: string; hidden?: boolean; muted?: boolean; locked?: boolean }
  | { op: "removeTrack"; id: string }
  | { op: "clearTimeline"; confirm?: true }
  | { op: "watermark"; text?: string; image?: string; position?: WatermarkPosition; opacity?: number; size?: number }
  | { op: "link"; ids: string[] }
  | { op: "unlink"; ids: string[] }
  | ({ op: "safeZone" } & SafeZoneOptions)
  | ({ op: "highlightReel"; id: string } & HighlightOptions);

type WatermarkPosition = "topLeft" | "topRight" | "bottomLeft" | "bottomRight" | "center";
type Sync = { lag: number; confidence: number };

/** 需要先读取声音的操作，每项的分析结果按操作序号存放。 */
export type Analysis = Map<number, Span[] | Beats | Map<string, number> | SceneChange[] | Word[] | Map<string, Word[]> | Stems | Map<string, GrayFrames> | Map<string, ColorStats> | Map<string, Sync> | Highlight[]>;
type Stems = { voice: string; music: string };
export interface Analyzer {
  samplesOf: (path: string) => Promise<Samples>;
  scenesOf: (path: string, options?: SceneOptions, signal?: AbortSignal) => Promise<SceneChange[]>;
  transcriptOf: (path: string, signal?: AbortSignal) => Promise<Word[]>;
  stemsOf: (path: string, signal?: AbortSignal) => Promise<Stems>;
  framesOf: (path: string, from: number, to: number, signal?: AbortSignal) => Promise<GrayFrames>;
  colorFramesOf: (path: string, from: number, to: number, signal?: AbortSignal) => Promise<RgbFrames>;
}
const audible = (clip: VideoClip) => clip.kind === "audio" || clip.kind === "video";

const round = (value: number) => Math.round(value * 1000) / 1000;

/** 先读取所有要加入的素材（探测时长与尺寸），失败时整批不生效。 */
export async function probeOps(ops: Op[], clipFor: (path: string, track: string) => Promise<VideoClip | null>) {
  const clips = new Map<string, VideoClip>();
  for (const op of ops) {
    if (op.op !== "addMedia" && !(op.op === "watermark" && op.image)) continue;
    for (const path of op.op === "addMedia" ? op.paths : [op.image!]) {
      if (clips.has(path)) continue;
      if (!mediaKind(path) && !isNestedPath(path)) throw new Error(`${path} 不是视频、图片、音频或剪辑工程，不能放到时间线上`);
      const clip = await clipFor(path, "");
      if (!clip) throw new Error(`无法读取 ${path}`);
      clips.set(path, clip);
    }
  }
  return clips;
}

/** 读取文件声音，同一文件在一次调用内只解码一次。 */
export function sampleCache(samplesOf: (path: string) => Promise<Samples>) {
  const decoded = new Map<string, Promise<Samples>>();
  return (src: string) => {
    let job = decoded.get(src);
    if (!job) decoded.set(src, job = samplesOf(src));
    return job;
  };
}

/** 片段的声音分析：静音段、节拍与积分响度（时间为源文件秒）。 */
export async function analyzeClip(clip: VideoClip, samples: Samples, silence: SilenceOptions = {}) {
  return { id: clip.id, name: clip.name, silence: detectSilence(samples, silence), beats: detectBeats(samples), loudness: loudness(samples) };
}

/**
 * 读取分析类操作所需的声音。只能分析本批开始前已在时间线上的片段。
 * ACT: 每个文件整段解码为 22.05kHz 单声道（约 5MB/分钟），超长素材会占用较多内存。
 */
export async function analyzeOps(doc: VideoDoc, ops: Op[], analyzer: Analyzer, signal?: AbortSignal): Promise<Analysis> {
  const samples = sampleCache(analyzer.samplesOf);
  const clipOf = (id: string) => {
    const clip = doc.clips.find(item => item.id === id);
    if (!clip) throw new Error(`没有片段 ${id}（分析类操作只能用于本批之前已有的片段）`);
    if (!audible(clip)) throw new Error(`片段 ${id} 不是视频或音频`);
    return clip;
  };
  const result: Analysis = new Map();
  for (const [index, op] of ops.entries()) {
    signal?.throwIfAborted();
    try {
      if (op.op === "separateVoice") {
        const clip = clipOf(op.id);
        if (clip.kind !== "video" && clip.kind !== "audio") throw new Error(`片段 ${op.id} 没有声音`);
        result.set(index, await analyzer.stemsOf(clip.src, signal));
      } else if (op.op === "cutWords" || op.op === "cleanSpeech") result.set(index, await analyzer.transcriptOf(clipOf(op.id).src, signal));
      else if (op.op === "speechSubtitles") {
        const words = new Map<string, Word[]>();
        for (const id of op.ids) words.set(id, await analyzer.transcriptOf(clipOf(id).src, signal));
        result.set(index, words);
      } else if (op.op === "splitScenes" || op.op === "sceneMarkers") {
        const clip = clipOf(op.id);
        if (clip.kind !== "video") throw new Error(`片段 ${op.id} 不是视频`);
        result.set(index, await analyzer.scenesOf(clip.src, op, signal));
      } else if (op.op === "removeSilence") result.set(index, detectSilence(await samples(clipOf(op.id).src), op));
      else if (op.op === "beatMarkers" || op.op === "cutToBeats") result.set(index, detectBeats(await samples(clipOf(op.id).src)));
      else if (op.op === "normalizeLoudness") {
        const clips = op.ids ? op.ids.map(clipOf) : doc.clips.filter(audible);
        const levels = new Map<string, number>();
        for (const clip of clips) levels.set(clip.id, await samples(clip.src).then(loudness, () => NaN));
        result.set(index, levels);
      } else if (op.op === "reframe") {
        const frames = new Map<string, GrayFrames>();
        for (const id of op.ids) {
          const clip = doc.clips.find(item => item.id === id);
          if (!clip || clip.kind !== "video") throw new Error(`片段 ${id} 不是视频`);
          frames.set(id, await analyzer.framesOf(clip.src, clip.in, clip.out, signal));
        }
        result.set(index, frames);
      } else if (op.op === "autoColor") {
        const stats = new Map<string, ColorStats>();
        for (const id of op.ids) {
          const clip = doc.clips.find(item => item.id === id);
          if (!clip || (clip.kind !== "video" && clip.kind !== "image")) throw new Error(`片段 ${id} 不是视频或图片`);
          stats.set(id, colorStats(await analyzer.colorFramesOf(clip.src, clip.in, clip.out, signal)));
        }
        result.set(index, stats);
      } else if (op.op === "highlightReel") {
        const clip = clipOf(op.id);
        result.set(index, await clipHighlights(clip, analyzer, op, signal, samples));
      } else if (op.op === "multicamSync") {
        const reference = onsetEnvelope(await samples(clipOf(op.reference).src));
        const lags = new Map<string, Sync>();
        for (const id of op.ids) {
          if (id === op.reference) continue;
          lags.set(id, syncOffset(reference, onsetEnvelope(await samples(clipOf(id).src))));
        }
        result.set(index, lags);
      }
    } catch (error) {
      throw new Error(`第 ${index + 1} 项 ${op.op}：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** 片段可见范围内的精彩片段（源文件秒）：声音、画面变化，给了关键词时再读文稿。 */
export async function clipHighlights(clip: VideoClip, analyzer: Analyzer, options: HighlightOptions, signal?: AbortSignal, samples = sampleCache(analyzer.samplesOf)): Promise<Highlight[]> {
  const sound = await samples(clip.src).catch(() => null);
  const frames = clip.kind === "video" ? await analyzer.framesOf(clip.src, clip.in, clip.out, signal) : null;
  const words = options.query ? await analyzer.transcriptOf(clip.src, signal) : null;
  if (!sound && !frames) throw new Error(`片段 ${clip.id} 读不出声音和画面`);
  return findHighlights({ samples: sound, frames, words }, clip.in, clip.out, options);
}

/** 区间切除顺带删掉的其他文字与片段（V1 上切除会同步切掉所有轨），写进 notes 让人知道。 */
function lostItems(before: VideoDoc, after: VideoDoc, except: string): string | null {
  const texts = new Set(after.texts.map(text => text.id));
  const clips = new Set(after.clips.map(clip => clip.id));
  const goneTexts = before.texts.filter(text => !texts.has(text.id));
  const goneClips = before.clips.filter(clip => clip.id !== except && !clips.has(clip.id));
  if (!goneTexts.length && !goneClips.length) return null;
  const names = [...goneTexts.map(text => `「${text.text.slice(0, 12)}」`), ...goneClips.map(clip => clip.name)];
  return `切掉的时间段里还有 ${goneTexts.length} 条文字、${goneClips.length} 个其他片段一并删除：${names.slice(0, 8).join("、")}${names.length > 8 ? " …" : ""}`;
}

export function applyOps(start: VideoDoc, ops: Op[], probed: Map<string, VideoClip>, analysis: Analysis = new Map()): { doc: VideoDoc; made: string[]; notes: string[] } {
  let doc = start;
  const made: string[] = [];
  const notes: string[] = [];
  const track = (id: string) => {
    const found = doc.tracks.find(item => item.id === id || item.name === id);
    if (!found) throw new Error(`没有轨道 ${id}`);
    if (found.locked) throw new Error(`轨道 ${found.name} 已锁定`);
    return found;
  };
  const clipOf = (id: string) => {
    const found = doc.clips.find(item => item.id === id);
    if (!found) throw new Error(`没有片段 ${id}`);
    return found;
  };
  const known = (ids: string[]) => {
    for (const id of ids) if (!doc.clips.some(item => item.id === id) && !doc.texts.some(item => item.id === id) && !doc.markers.some(item => item.id === id)) throw new Error(`没有片段或文字 ${id}`);
    return ids;
  };
  const textTrack = (id?: string) => {
    const found = id ? track(id) : doc.tracks.find(item => item.kind === "text" && !item.locked);
    if (!found || found.kind !== "text") throw new Error("没有可用的文字轨，先 addTrack kind:'text'");
    return found;
  };
  const styleOn = (trackId: string, kind: "subtitle" | "title" = "subtitle"): VideoTextStyle =>
    kind === "title" ? titleStyle : doc.texts.filter(item => item.track === trackId && !item.shape).pop()?.style ?? subtitleStyle;

  for (const [index, op] of ops.entries()) {
    const previous = doc;
    try {
      if (op.op === "addMedia") {
        const target = op.track ? track(op.track) : undefined;
        let at = op.at;
        let insert = target?.magnetic !== false && at !== undefined ? insertIndex(doc, at) : undefined;
        for (const path of op.paths) {
          const source = probed.get(path)!;
          const destination = source.kind === "audio"
            ? (target?.kind === "audio" ? target : doc.tracks.find(item => item.kind === "audio" && !item.locked))
            : target?.kind === "video" ? target : magneticTrack(doc);
          if (!destination || !fits(source, destination)) throw new Error(`没有可放 ${path} 的轨道`);
          const clip = { ...source, id: uid(), track: destination.id };
          doc = { ...doc, clips: [...doc.clips, clip] };
          if (destination.magnetic) {
            doc = placeClip(doc, clip.id, destination.id, { index: insert ?? Infinity });
            if (insert !== undefined) insert++;
          } else {
            const from = at ?? 0;
            doc = placeClip(doc, clip.id, destination.id, { start: from });
            at = from + clipLength(clip);
          }
          made.push(clip.id);
        }
      } else if (op.op === "remove") doc = syncDelete(doc, known(op.ids), op.ripple ?? true);
      else if (op.op === "split") {
        const ids = op.ids ? known(op.ids) : itemsAcross(doc, op.at);
        doc = splitItems(doc, ids, op.at).doc;
      } else if (op.op === "trim") {
        const text = doc.texts.find(item => item.id === op.id);
        if (text) throw new Error("文字用 setText 修改 start/duration");
        const clip = clipOf(op.id);
        const speed = clip.kind === "image" || clip.kind === "effect" ? 1 : clip.speed ?? 1;
        if (op.in !== undefined) doc = trim(doc, clip.id, "start", (op.in - clip.in) / speed);
        if (op.out !== undefined) {
          const current = clipOf(op.id);
          doc = trim(doc, clip.id, "end", (op.out - current.out) / speed);
        }
      } else if (op.op === "move") {
        const text = doc.texts.find(item => item.id === op.id);
        if (text) {
          const destination = op.track ? textTrack(op.track) : undefined;
          doc = patchTexts(doc, [op.id], () => ({ start: op.at, ...(destination && { track: destination.id }) }));
        } else {
          const clip = clipOf(op.id);
          const destination = op.track ? track(op.track) : track(clip.track);
          if (!fits(clip, destination)) throw new Error(`片段不能放到 ${destination.name}`);
          doc = destination.magnetic
            ? placeClip(doc, clip.id, destination.id, { index: insertIndex(doc, op.at, clip.id) })
            : placeClip(doc, clip.id, destination.id, { start: op.at });
        }
      } else if (op.op === "setClip") {
        const { op: _op, ids, kenBurns, lut, lutAmount, ...patch } = op;
        for (const id of ids) clipOf(id);
        const lutSrc = lut === undefined ? undefined : !lut ? "" : lut in builtinLuts ? `${builtinPrefix}${lut}` : lut;
        if (lutSrc?.startsWith(builtinPrefix) && !(lutSrc.slice(builtinPrefix.length) in builtinLuts)) throw new Error(`没有内置 LUT ${lut}`);
        doc = patchClips(doc, ids, {
          ...patch,
          ...(lutSrc !== undefined && { lut: lutSrc ? { src: lutSrc, ...(lutAmount !== undefined && lutAmount < 1 && { amount: lutAmount }) } : undefined }),
          ...(kenBurns !== undefined && { kenBurns: kenBurns ? { from: { zoom: 1, x: 0.5, y: 0.5 }, to: { zoom: 1.15, x: 0.5, y: 0.5 } } : undefined }),
        });
      } else if (op.op === "transition") {
        const magneticId = magneticTrack(doc).id;
        for (const id of op.ids) if (clipOf(id).track !== magneticId) throw new Error(`转场只能加在 V1 片段上：${id}`);
        doc = patchClips(doc, op.ids, {
          transition: op.kind === "cut" ? undefined : { kind: op.kind, duration: op.duration ?? transitionSeconds[op.kind], ...(op.direction && { direction: op.direction }), ...(op.kind === "dipColor" && op.color && { color: op.color }) },
        });
      } else if (op.op === "addText") {
        const target = textTrack(op.track);
        const id = uid();
        doc = { ...doc, texts: [...doc.texts, { id, track: target.id, text: op.text, start: op.start, duration: op.duration ?? textSeconds, style: styleOn(target.id, op.style) }] };
        made.push(id);
      } else if (op.op === "setText") {
        if (!doc.texts.some(item => item.id === op.id)) throw new Error(`没有文字 ${op.id}`);
        doc = patchTexts(doc, [op.id], () => ({
          ...(op.text !== undefined && { text: op.text }), ...(op.start !== undefined && { start: op.start }), ...(op.duration !== undefined && { duration: op.duration }),
        }));
      } else if (op.op === "subtitles") {
        const target = textTrack(op.track);
        const style = styleOn(target.id);
        const lines = op.lines.filter(line => line.end > line.start).map(line => ({ id: uid(), track: target.id, text: line.text, start: line.start, duration: line.end - line.start, style }));
        doc = { ...doc, texts: [...doc.texts.filter(item => !(op.replace ?? true) || item.track !== target.id || item.shape || item.template), ...lines] };
        made.push(...lines.map(line => line.id));
      } else if (op.op === "format") {
        const { op: _op, ...patch } = op;
        doc = { ...doc, ...patch };
      } else if (op.op === "marker") {
        const id = uid();
        doc = { ...doc, markers: [...doc.markers, { id, time: op.time, label: op.label ?? "" }] };
        made.push(id);
      } else if (op.op === "closeGaps") {
        const target = op.track ? track(op.track) : magneticTrack(doc);
        if (!target.magnetic) doc = closeGaps(doc, target.id);
      } else if (op.op === "addTrack") {
        const result = addTrack(doc, op.kind);
        doc = result.doc;
        made.push(result.track.id);
      } else if (op.op === "setTextStyle") {
        const { op: _op, ids, fadeIn, fadeOut, motionIn, motionOut, wipeIn, wipeOut, ...style } = op;
        for (const id of ids) if (!doc.texts.some(item => item.id === id)) throw new Error(`没有文字 ${id}`);
        const extra = Object.fromEntries(Object.entries({ fadeIn, fadeOut, motionIn, motionOut, wipeIn, wipeOut }).filter(([, value]) => value !== undefined));
        doc = patchTexts(doc, ids, text => ({ style: { ...text.style, ...style }, ...extra }));
      } else if (op.op === "addEffect") {
        const duration = op.duration ?? effectSeconds[op.kind];
        let target = op.track ? track(op.track) : effectTrackFor(doc, op.start, op.start + duration);
        if (target && (target.kind !== "video" || target.magnetic)) throw new Error("特效只能放在 V1 以外的视频轨");
        if (!target) ({ doc, track: target } = addEffectTrack(doc));
        const effect = newEffect(op.kind, target.id, op.start, duration);
        effect.effect = { ...effect.effect!, ...(op.amount !== undefined && { amount: op.amount }), ...(op.color && { color: op.color }) };
        doc = { ...doc, clips: [...doc.clips, effect] };
        made.push(effect.id);
      } else if (op.op === "keyframes") {
        const clip = clipOf(op.id);
        const sorted = [...op.keys].sort((a, b) => a.t - b.t).map(key => ({ t: key.t, v: key.v, ...(key.ease && key.ease !== "linear" && { ease: key.ease }) }));
        doc = patchClips(doc, [clip.id], { keys: tidyKeys({ ...clip.keys, [op.prop]: sorted }) });
      } else if (op.op === "removeSilence") {
        const result = removeSpans(doc, clipOf(op.id).id, analysis.get(index) as Span[]);
        const lost = lostItems(doc, result.doc, op.id);
        doc = result.doc;
        notes.push(result.removed ? `${op.id}：去除静音共 ${result.removed} 秒` : `${op.id}：没有找到可去除的静音`, ...(lost ? [lost] : []));
      } else if (op.op === "beatMarkers" || op.op === "cutToBeats") {
        const beats = analysis.get(index) as Beats;
        if (!beats.bpm) throw new Error(`没有检测到稳定节拍（置信度 ${beats.confidence}），换节奏更清晰的配乐`);
        const clip = clipOf(op.id);
        const times = timelineBeats(clip, placeAll(doc).get(clip.id)!, op.downbeats ? beats.downbeats : beats.beats);
        if (op.op === "beatMarkers") {
          const result = addBeatMarkers(doc, times, op.downbeats ? "重拍" : "节拍");
          doc = result.doc;
          made.push(...result.made);
          notes.push(`${op.id}：${beats.bpm} BPM，添加 ${result.made.length} 个标记`);
        } else {
          const result = cutToBeats(doc, times, op.minLength);
          doc = result.doc;
          notes.push(`${op.id}：${beats.bpm} BPM，调整了 ${result.changed} 个 V1 片段`);
        }
      } else if (op.op === "splitScenes" || op.op === "sceneMarkers") {
        const scenes = analysis.get(index) as SceneChange[];
        const times = sceneTimes(doc, clipOf(op.id).id, scenes);
        const result = op.op === "splitScenes" ? splitAtScenes(doc, op.id, times) : addSceneMarkers(doc, times);
        doc = result.doc;
        made.push(...result.made);
        notes.push(`${op.id}：检测到 ${scenes.length} 处镜头切换（硬切 ${scenes.filter(scene => scene.kind === "cut").length}），${op.op === "splitScenes" ? `切成 ${result.made.length + 1} 段` : `添加 ${result.made.length} 个标记`}`);
      } else if (op.op === "cutWords" || op.op === "cleanSpeech") {
        const words = analysis.get(index) as Word[];
        clipOf(op.id);
        let indices: number[];
        if (op.op === "cutWords") {
          indices = op.ranges.flatMap(range => Array.from({ length: Math.max(0, range.to - range.from + 1) }, (_, offset) => range.from + offset));
          const outside = indices.find(item => item >= words.length);
          if (outside !== undefined) throw new Error(`词序号 ${outside} 超出文稿（共 ${words.length} 个词）`);
        } else {
          indices = [...new Set([...op.fillers ?? true ? fillerIndices(words, op.phrases) : [], ...op.repeats ?? true ? repeatIndices(words) : []])];
        }
        const result = removeWords(doc, op.id, words, indices);
        doc = result.doc;
        const sample = indices.slice(0, 12).map(item => words[item].text).join(" ");
        notes.push(`${op.id}：删除 ${indices.length} 个词（${sample}${indices.length > 12 ? " …" : ""}），时间线缩短 ${result.removed} 秒`);
      } else if (op.op === "separateVoice") {
        clipOf(op.id);
        const result = placeStems(doc, op.id, analysis.get(index) as Stems, op.keep ?? "both");
        doc = result.doc;
        made.push(...result.made);
        notes.push(`${op.id}：${op.keep === "voice" ? "只保留人声" : op.keep === "music" ? "只保留伴奏" : "人声与伴奏分到两条音轨"}，原片段已静音`);
      } else if (op.op === "speechSubtitles") {
        const words = analysis.get(index) as Map<string, Word[]>;
        // 所有片段的词放到一起再分行，切开过的片段不会在切点处断句。
        const lines = captionLines(op.ids.flatMap(id => doc.clips.some(clip => clip.id === id) ? timelineWords(doc, id, words.get(id) ?? []) : []), { maxChars: op.maxChars });
        const target = textTrack(op.track);
        const preset = op.preset ? captionPresets[op.preset] : undefined;
        if (op.preset && !preset) throw new Error(`没有字幕样式 ${op.preset}，可用：${Object.keys(captionPresets).join("、")}`);
        const style = preset?.style ?? styleOn(target.id);
        const color = typeof op.karaoke === "string" ? op.karaoke : op.karaoke ? preset?.karaoke ?? "#ffe14d" : null;
        const texts: VideoText[] = lines.map(line => ({ id: uid(), track: target.id, text: line.text, start: line.start, duration: line.end - line.start, style, ...(color && { karaoke: { color, marks: line.marks } }) }));
        doc = { ...doc, texts: [...doc.texts.filter(item => !(op.replace ?? true) || item.track !== target.id || item.shape || item.template), ...texts] };
        made.push(...texts.map(text => text.id));
        notes.push(`生成 ${texts.length} 行字幕`);
      } else if (op.op === "normalizeLoudness") {
        const target = op.target ?? -14;
        const levels = analysis.get(index) as Map<string, number>;
        const volumes = new Map([...levels].filter(([id, level]) => Number.isFinite(level) && doc.clips.some(clip => clip.id === id)).map(([id, level]) => [id, gainFor(level, target)] as const));
        doc = setVolumes(doc, volumes);
        notes.push(...[...levels].map(([id, level]) => Number.isFinite(level) ? `${id}：${level} LUFS → 音量 ${volumes.get(id)}` : `${id}：没有声音，跳过`));
      } else if (op.op === "reframe") {
        const frames = analysis.get(index) as Map<string, GrayFrames>;
        for (const id of op.ids) {
          const result = reframeClip(doc, clipOf(id), frames.get(id)!, { deadZone: op.deadZone });
          doc = result.doc;
          notes.push(`${id}：${result.note}`);
        }
      } else if (op.op === "autoColor") {
        const stats = analysis.get(index) as Map<string, ColorStats>;
        for (const id of op.ids) {
          const patch = autoColorPatch(stats.get(id)!);
          doc = patchClips(doc, [clipOf(id).id], patch);
          notes.push(`${id}：${describeColor(stats.get(id)!).join("、")} → 亮度 ${patch.brightness}、对比度 ${patch.contrast}、饱和度 ${patch.saturation}`);
        }
      } else if (op.op === "multicamSync") {
        const lags = analysis.get(index) as Map<string, Sync>;
        const weak = [...lags].filter(([, sync]) => sync.confidence < 1.3).map(([id]) => id);
        const result = placeAngles(doc, op.reference, new Map([...lags].map(([id, sync]) => [id, sync.lag])));
        doc = result.doc;
        made.push(...result.made);
        notes.push(...result.notes, ...weak.map(id => `${id}：声音相似度低，对齐可能不准，请回放检查`));
      } else if (op.op === "showAngle") {
        doc = showAngle(doc, clipOf(op.id).id, op.start, op.end, op.exclusive ?? true);
      } else if (op.op === "phoneScreen") {
        const template = { ...newTemplate(op.template), ...op.set } as VideoTemplate;
        if (!(op.template in templateNames)) throw new Error(`没有模板 ${op.template}，可用：${Object.keys(templateNames).join("、")}`);
        template.kind = newTemplate(op.template).kind as never;
        const result = placeTemplate(doc, template, op.start, op.duration ?? templateSeconds[template.kind]);
        doc = result.doc;
        made.push(result.id);
      } else if (op.op === "setPhoneScreen") {
        const text = doc.texts.find(item => item.id === op.id);
        if (!text?.template) throw new Error(`${op.id} 不是手机界面`);
        doc = patchTexts(doc, [op.id], item => ({ template: { ...item.template!, ...op.set, kind: item.template!.kind } as VideoTemplate }));
      } else if (op.op === "phoneFrame") {
        const result = frameClip(doc, clipOf(op.id).id);
        doc = result.doc;
        if (result.frame) made.push(result.frame);
      } else if (op.op === "duplicate") {
        const result = duplicate(doc, known(op.ids));
        doc = result.doc;
        made.push(...result.made);
      } else if (op.op === "setTrack") {
        const found = doc.tracks.find(item => item.id === op.id || item.name === op.id);
        if (!found) throw new Error(`没有轨道 ${op.id}`);
        const { op: _op, id: _id, ...patch } = op;
        doc = patchTracks(doc, found.id, Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, key === "name" ? value : value || undefined])));
      } else if (op.op === "removeTrack") {
        const found = track(op.id);
        if (found.magnetic) throw new Error("主视频轨 V1 不能删除");
        doc = { ...doc, tracks: doc.tracks.filter(item => item.id !== found.id), clips: doc.clips.filter(clip => clip.track !== found.id), texts: doc.texts.filter(text => text.track !== found.id) };
      } else if (op.op === "clearTimeline") {
        doc = { ...doc, clips: doc.clips.filter(clip => doc.tracks.find(item => item.id === clip.track)?.locked), texts: doc.texts.filter(text => doc.tracks.find(item => item.id === text.track)?.locked), markers: [] };
      } else if (op.op === "watermark") {
        const result = addWatermark(doc, op, op.image ? probed.get(op.image) : undefined);
        doc = result.doc;
        made.push(result.id);
      } else if (op.op === "link") {
        doc = linkClips(doc, known(op.ids));
      } else if (op.op === "unlink") {
        doc = unlinkClips(doc, known(op.ids));
      } else if (op.op === "safeZone") {
        if (op.ids) known(op.ids);
        const result = avoidSafeZone(doc, op);
        doc = result.doc;
        notes.push(result.moved.length ? `挪进安全区 / 避让：${result.moved.join("、")}` : "所有文字与图形都已在安全区内", ...result.notes);
      } else if (op.op === "highlightReel") {
        const clip = clipOf(op.id);
        const picks = analysis.get(index) as Highlight[];
        const result = removeSpans(doc, clip.id, outsideSpans(picks, clip.in, clip.out));
        const lost = lostItems(doc, result.doc, clip.id);
        doc = result.doc;
        notes.push(`${op.id}：保留 ${picks.length} 段精彩片段（源文件 ${[...picks].sort((a, b) => a.start - b.start).map(pick => `${pick.start}–${pick.end} 秒：${pick.reasons.join("、")}`).join("；")}），切掉 ${result.removed} 秒`, ...(lost ? [lost] : []));
      }
      // 每项操作后同步音画联动组，后续操作看到的已是同步后的时间线。
      doc = syncLinks(previous, doc);
    } catch (error) {
      throw new Error(`第 ${index + 1} 项 ${op.op}：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { doc, made, notes };
}

/** 水印：文字放在最上层新文字轨，图片放在最上层新视频轨，铺满整个时间线。 */
function addWatermark(doc: VideoDoc, op: { text?: string; image?: string; position?: WatermarkPosition; opacity?: number; size?: number }, source?: VideoClip): { doc: VideoDoc; id: string } {
  if (!op.text === !op.image) throw new Error("text 与 image 二选一");
  const length = docLength(doc);
  if (!length) throw new Error("时间线是空的");
  const position = op.position ?? "topRight";
  const opacity = op.opacity ?? 0.6;
  const margin = 0.04;
  const side = (value: "start" | "end" | "center", half: number) => (value === "center" ? 0.5 : value === "start" ? margin + half : 1 - margin - half);
  const horizontal = position === "center" ? "center" : position.endsWith("Left") ? "start" : "end";
  const vertical = position === "center" ? "center" : position.startsWith("top") ? "start" : "end";
  if (op.text) {
    const added = addTrack(doc, "text");
    const alpha = Math.round(Math.min(1, Math.max(0, opacity)) * 255).toString(16).padStart(2, "0");
    const size = op.size ?? 2.6;
    const style: VideoTextStyle = {
      ...subtitleStyle, size, bold: true, color: `#ffffff${alpha}`, strokeWidth: 0, shadow: true, maxWidth: 0.6,
      align: horizontal === "start" ? "left" : horizontal === "end" ? "right" : "center", x: 0.5, y: 0.5,
    };
    // 文字的 x、y 是文字块中心：按估算的文字块大小把边缘放到边距处。
    const id = uid();
    const box = textBox(doc, { id, track: added.track.id, text: op.text, start: 0, duration: length, style });
    const halfWidth = box ? (box.x1 - box.x0) / 2 : 0.1;
    const halfHeight = box ? (box.y1 - box.y0) / 2 : size / 200;
    style.x = Math.round(side(horizontal, halfWidth) * 10000) / 10000;
    style.y = Math.round(side(vertical, halfHeight) * 10000) / 10000;
    return { doc: { ...added.doc, texts: [...added.doc.texts, { id, track: added.track.id, text: op.text, start: 0, duration: length, style }] }, id };
  }
  if (!source || source.kind !== "image") throw new Error("水印图片只能是图片文件");
  const added = addTrack(doc, "video");
  const clip: VideoClip = { ...source, id: uid(), track: added.track.id, in: 0, out: length, scale: op.size ?? 0.16, opacity };
  const box = boxSize(added.doc, clip);
  clip.x = Math.round(side(horizontal, box.w / 2 / doc.width) * 10000) / 10000;
  clip.y = Math.round(side(vertical, box.h / 2 / doc.height) * 10000) / 10000;
  const next = { ...added.doc, clips: [...added.doc.clips, clip] };
  return { doc: placeClip(next, clip.id, added.track.id, { start: 0 }), id: clip.id };
}

/** 给 Agent 看的工程内容：按轨道列出片段与文字的实际时间线位置。 */
export function describeDoc(doc: VideoDoc) {
  const places = placeAll(doc);
  const magneticId = magneticTrack(doc).id;
  return {
    format: { width: doc.width, height: doc.height, fps: doc.fps, background: doc.background },
    length: round(docLength(doc, places)),
    tracks: doc.tracks.map(({ id, kind, name, magnetic, locked, hidden, muted }) => ({ id, kind, name, ...(magnetic && { magnetic }), ...(locked && { locked }), ...(hidden && { hidden }), ...(muted && { muted }) })),
    clips: doc.clips.map(clip => {
      const place = places.get(clip.id)!;
      return {
        id: clip.id, track: clip.track, kind: clip.kind, name: clip.name, ...(clip.kind !== "effect" && { src: clip.src }), ...(isNested(clip) && { nested: true }),
        start: round(place.start), end: round(place.end), in: round(clip.in), out: round(clip.out),
        ...(clip.srcDuration && { srcDuration: round(clip.srcDuration) }), ...(clip.width && clip.height && { size: `${clip.width}x${clip.height}` }), ...(clip.fit && clip.fit !== "fit" && { fit: clip.fit }), ...(clip.speed && clip.speed !== 1 && { speed: clip.speed }),
        ...(clip.volume !== undefined && { volume: clip.volume }), ...(clip.muted && { muted: true }), ...(clip.hidden && { hidden: true }),
        ...(clip.track === magneticId && clip.transition && { transition: clip.transition }), ...(clip.effect && { effect: clip.effect.kind }), ...(clip.link && { link: clip.link }),
      };
    }).sort((a, b) => a.track.localeCompare(b.track) || a.start - b.start),
    texts: doc.texts.map(text => ({
      id: text.id, track: text.track, text: text.text.length > 200 ? `${text.text.slice(0, 200)}…` : text.text,
      start: round(text.start), end: round(text.start + text.duration), ...(text.shape && { shape: text.shape.kind }), ...(text.template && { template: text.template.kind }),
    })).sort((a, b) => a.track.localeCompare(b.track) || a.start - b.start),
    markers: doc.markers.map(({ id, time, label, note, author }) => ({ id, time: round(time), label, ...(note && { note }), ...(author && { author }) })),
  };
}

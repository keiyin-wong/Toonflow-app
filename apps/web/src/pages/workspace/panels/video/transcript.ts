// 逐词文稿：删词即剪、口癖与重复清理、按词生成字幕。
// 参照 OpenChatCut 的 transcript/edit、clean 重新实现。词的时间为源文件秒，来自服务端 whisper.cpp 转写。
// 一个素材文件只有一份文稿；同一轨道上来自该文件的所有片段共用它，删词会从每段里切掉对应的源区间。

import type { VideoClip, VideoDoc } from "./types";
import { placeAll } from "./timeline";
import { removeSpans, toTimeline, type Span } from "./audioAnalysis";

export interface Word { text: string; start: number; end: number; p?: number }
/** `marks`：每个词开始念的时刻（相对行首）与到它为止的字数（不计空白），用于逐词高亮。 */
export interface CaptionLine { start: number; end: number; text: string; marks: { at: number; end: number }[] }

const round = (value: number) => Math.round(value * 1000) / 1000;
const cjk = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
/** 去掉标点、空白并转小写，用于比较词。 */
export const plain = (text: string) => text.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");

/** 与片段同轨、同一素材的所有片段（按时间线顺序）。 */
export function sourceGroup(doc: VideoDoc, clipId: string): VideoClip[] {
  const clip = doc.clips.find(item => item.id === clipId);
  if (!clip) throw new Error(`没有片段 ${clipId}`);
  const places = placeAll(doc);
  return doc.clips.filter(item => item.track === clip.track && item.src === clip.src)
    .sort((a, b) => places.get(a.id)!.start - places.get(b.id)!.start);
}

/** 每个词在时间线上的开始秒；词的中点不在任何片段可见范围内（已删掉或在入出点外）时为 null。 */
export function wordTimes(doc: VideoDoc, clipId: string, words: Word[]): (number | null)[] {
  const places = placeAll(doc);
  const group = sourceGroup(doc, clipId);
  return words.map(word => {
    const middle = (word.start + word.end) / 2;
    const clip = group.find(item => middle >= item.in && middle < item.out);
    return clip ? round(toTimeline(clip, places.get(clip.id)!, Math.max(word.start, clip.in))) : null;
  });
}

/**
 * 选中词对应的源区间：连续的词合成一段，向两侧各延伸最多 0.1 秒吃掉词间停顿，但不碰到相邻保留的词。
 */
export function wordSpans(words: Word[], indices: Iterable<number>): Span[] {
  const sorted = [...new Set(indices)].filter(index => index >= 0 && index < words.length).sort((a, b) => a - b);
  const spans: Span[] = [];
  for (let at = 0; at < sorted.length;) {
    let end = at;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++;
    const first = words[sorted[at]], last = words[sorted[end]];
    const previous = words[sorted[at] - 1], next = words[sorted[end] + 1];
    spans.push({
      start: round(previous ? Math.min(first.start, Math.max(previous.end, first.start - 0.1)) : Math.max(0, first.start - 0.1)),
      end: round(next ? Math.max(last.end, Math.min(next.start, last.end + 0.1)) : last.end + 0.1),
    });
    at = end + 1;
  }
  return spans;
}

/** 删除词：从同轨同素材的每个片段里切掉对应区间（V1 波纹合拢，其他轨在片段内合拢）。 */
export function removeWords(doc: VideoDoc, clipId: string, words: Word[], indices: Iterable<number>): { doc: VideoDoc; removed: number } {
  const spans = wordSpans(words, indices);
  if (!spans.length) return { doc, removed: 0 };
  let next = doc;
  let removed = 0;
  for (const clip of sourceGroup(doc, clipId)) {
    if (!next.clips.some(item => item.id === clip.id)) continue;
    const result = removeSpans(next, clip.id, spans);
    next = result.doc;
    removed += result.removed;
  }
  return { doc: next, removed: round(removed) };
}

const fillerWords = new Set(["um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "hmm", "hm", "mm", "mhm"]);
// 汉语语气词只在独立出现（前后有标点或停顿）时才算口癖，避免误删「好啊」「对哦」里的字。
const fillerChars = new Set(["嗯", "呃", "额", "唔", "啊", "哦", "噢", "诶", "欸", "哎", "嘛", "呐"]);
const fillerPhrases = [["那", "个"], ["这", "个"], ["就", "是", "说"], ["然", "后", "呢"], ["you", "know"], ["i", "mean"], ["kind", "of"], ["sort", "of"]];

function isolated(words: Word[], from: number, to: number) {
  const before = words[from - 1], after = words[to + 1];
  const pausedBefore = !before || /[\p{P}]$/u.test(before.text) || words[from].start - before.end >= 0.25;
  const pausedAfter = !after || /[\p{P}]$/u.test(words[to].text) || after.start - words[to].end >= 0.25;
  return pausedBefore || pausedAfter;
}

/** 口癖词的序号。phrases 为 true 时也删「那个」「就是说」「you know」等口头禅（独立出现时）。 */
export function fillerIndices(words: Word[], phrases = false): number[] {
  const found = new Set<number>();
  for (let index = 0; index < words.length; index++) {
    const text = plain(words[index].text);
    if (fillerWords.has(text)) found.add(index);
    else if (fillerChars.has(text) && isolated(words, index, index)) found.add(index);
    // 「嗯嗯」「啊啊」这类连续语气词。
    else if (text.length > 1 && [...text].every(char => fillerChars.has(char))) found.add(index);
    if (!phrases) continue;
    for (const phrase of fillerPhrases) {
      const end = index + phrase.length - 1;
      if (end >= words.length || !phrase.every((part, offset) => plain(words[index + offset].text) === part)) continue;
      if (isolated(words, index, end)) for (let at = index; at <= end; at++) found.add(at);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * 紧接着重复的词组（口误重说）：删掉前一次，保留后一次。
 * 汉字一个字一个词，至少两字才算（「谢谢」「看看」不删）；拉丁文字单个词重复也算（the the）。
 */
export function repeatIndices(words: Word[]): number[] {
  const keys = words.map(word => plain(word.text));
  const found: number[] = [];
  for (let index = 0; index < words.length;) {
    let matched = 0;
    for (let size = 8; size >= 1; size--) {
      if (index + size * 2 > words.length) continue;
      const head = keys.slice(index, index + size);
      if (head.some(key => !key)) continue;
      if (size === 1 && cjk.test(head[0])) continue;
      if (head.join(" ") !== keys.slice(index + size, index + size * 2).join(" ")) continue;
      // 两次之间停顿太久多半是有意重复（排比、强调），不删。
      if (words[index + size].start - words[index + size - 1].end > 1.5) continue;
      matched = size;
      break;
    }
    if (matched) {
      for (let at = index; at < index + matched; at++) found.push(at);
      index += matched;
    } else index++;
  }
  return found;
}

export interface CaptionOptions { maxChars?: number; maxGap?: number }

/** 片段可见范围内的词，换算为时间线秒。 */
export function timelineWords(doc: VideoDoc, clipId: string, words: Word[]): Word[] {
  const clip = doc.clips.find(item => item.id === clipId);
  if (!clip) throw new Error(`没有片段 ${clipId}`);
  const place = placeAll(doc).get(clip.id)!;
  return words.filter(word => {
    const middle = (word.start + word.end) / 2;
    return middle >= clip.in && middle < clip.out;
  }).map(word => ({
    text: word.text,
    start: Math.max(place.start, toTimeline(clip, place, word.start)),
    end: Math.min(place.end, toTimeline(clip, place, word.end)),
  }));
}

/** 把时间线上的词（可来自多个片段）按停顿、标点与长度切成字幕行。 */
export function captionLines(words: Word[], options: CaptionOptions = {}): CaptionLine[] {
  const visible = [...words].sort((a, b) => a.start - b.start);
  const wide = visible.some(word => cjk.test(word.text));
  const maxChars = options.maxChars ?? (wide ? 16 : 42);
  const maxGap = options.maxGap ?? 0.7;
  const lines: CaptionLine[] = [];
  let current: { start: number; end: number; parts: string[]; starts: number[] } | null = null;
  const textOf = (parts: string[]) => parts.reduce((text, part) => !text ? part : cjk.test(part[0] ?? "") || cjk.test(text.at(-1) ?? "") ? text + part : `${text} ${part}`, "");
  const flush = () => {
    if (!current) return;
    const text = textOf(current.parts).replace(/[，。,、；;：:]+$/u, "").trim();
    const start = current.start;
    const total = text.replace(/\s/gu, "").length;
    let count = 0;
    const marks = current.parts.map((part, index) => ({ at: round(current!.starts[index]! - start), end: Math.min(total, count += part.replace(/\s/gu, "").length) }));
    if (text) lines.push({ start: round(start), end: round(Math.max(current.end, start + 0.3)), text, marks });
    current = null;
  };
  for (const word of visible) {
    if (current && (word.start - current.end > maxGap || textOf([...current.parts, word.text]).length > maxChars)) flush();
    if (!current) current = { start: word.start, end: word.end, parts: [], starts: [] };
    current.parts.push(word.text);
    current.starts.push(word.start);
    current.end = word.end;
    const length = textOf(current.parts).length;
    if (/[。！？!?.…]$/u.test(word.text) || (/[，,、；;]$/u.test(word.text) && length >= maxChars / 2)) flush();
  }
  flush();
  // 相邻两行不重叠。
  for (let index = 0; index + 1 < lines.length; index++) lines[index].end = Math.min(lines[index].end, lines[index + 1].start);
  return lines.filter(line => line.end - line.start > 0.05);
}

/** 文稿的紧凑文本：每行 `序号 开始秒 词`，供 Agent 选择要删的词。只列片段可见的词。 */
export function describeWords(words: Word[], times: (number | null)[]) {
  return words.flatMap((word, index) => times[index] === null ? [] : [`${index} ${word.start.toFixed(2)} ${word.text}`]).join("\n");
}

/** 文稿里出现 `query` 的位置（忽略空白与大小写，可跨词）：词序号区间、源文件秒、时间线秒（不在片段内为 null）与前后文。最多 50 处。 */
export function findWords(words: Word[], times: (number | null)[], query: string, around = 6) {
  const plain = (value: string) => value.toLowerCase().replace(/\s+/g, "");
  const target = plain(query);
  const starts: number[] = [];
  let text = "";
  for (const word of words) {
    starts.push(text.length);
    text += plain(word.text);
  }
  const wordAt = (offset: number) => {
    let index = 0;
    while (index + 1 < starts.length && starts[index + 1]! <= offset) index++;
    return index;
  };
  const hits: { from: number; to: number; source: number; timeline: number | null; context: string }[] = [];
  if (!target) return hits;
  for (let at = text.indexOf(target); at >= 0 && hits.length < 50; at = text.indexOf(target, at + 1)) {
    const from = wordAt(at);
    const to = wordAt(at + target.length - 1);
    hits.push({ from, to, source: round(words[from]!.start), timeline: times[from] === null || times[from] === undefined ? null : round(times[from]!), context: words.slice(Math.max(0, from - around), to + around + 1).map(word => word.text).join(" ") });
  }
  return hits;
}

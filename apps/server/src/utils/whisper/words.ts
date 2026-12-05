// 把 whisper.cpp `-ojf` 输出的逐 token 时间戳合并成逐词时间戳。
// token 可能只含一个汉字的部分 UTF-8 字节，所以按字节读入、凑齐完整字符后再分词：
// 汉字、假名、韩文每个字算一个词，拉丁文字按空格分词，标点并入前一个词。

export interface WhisperWord {
  text: string;
  /** 源文件秒 */
  start: number;
  end: number;
  /** 平均置信度 0–1 */
  p?: number;
}

interface Token {
  text?: string;
  offsets?: { from?: number; to?: number };
  p?: number;
}

interface Segment {
  offsets?: { from?: number; to?: number };
  tokens?: Token[];
}

interface Char { ch: string; from: number; to: number; p: number }

const cjk = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
const punctuation = /^[\p{P}\p{S}]$/u;
const round = (value: number) => Math.round(value * 1000) / 1000;

/** 字节序列里已凑齐的完整 UTF-8 字符的长度；残缺的尾部留到下一个 token。 */
function completeLength(bytes: number[]) {
  let index = 0;
  while (index < bytes.length) {
    const lead = bytes[index];
    const size = lead < 0x80 ? 1 : lead >> 5 === 0b110 ? 2 : lead >> 4 === 0b1110 ? 3 : lead >> 3 === 0b11110 ? 4 : 1;
    if (index + size > bytes.length) break;
    index += size;
  }
  return index;
}

function segmentChars(segment: Segment): Char[] {
  const chars: Char[] = [];
  const fallback = { from: segment.offsets?.from ?? 0, to: segment.offsets?.to ?? 0 };
  let pending: number[] = [];
  let pendingFrom = fallback.from;
  for (const token of segment.tokens ?? []) {
    const text = token.text ?? "";
    // [_BEG_]、[_TT_150] 等特殊 token 不是文字。
    if (!text || text.startsWith("[_")) continue;
    const from = token.offsets?.from ?? fallback.from;
    const to = Math.max(from, token.offsets?.to ?? fallback.to);
    if (!pending.length) pendingFrom = from;
    for (let index = 0; index < text.length; index++) pending.push(text.charCodeAt(index) & 0xff);
    const length = completeLength(pending);
    if (!length) continue;
    const decoded = [...Buffer.from(pending.slice(0, length)).toString("utf8")];
    const start = pendingFrom;
    // 一个 token 解出多个字时平分它的时间；空格和标点不占时长。
    const timed = decoded.filter(ch => !/\s/.test(ch) && !punctuation.test(ch)).length || 1;
    let order = 0;
    for (const ch of decoded) {
      const at = start + (to - start) * order / timed;
      if (/\s/.test(ch) || punctuation.test(ch)) {
        chars.push({ ch, p: token.p ?? 1, from: at, to: at });
        continue;
      }
      order++;
      chars.push({ ch, p: token.p ?? 1, from: at, to: start + (to - start) * order / timed });
    }
    pending = pending.slice(length);
    pendingFrom = from;
  }
  return chars;
}

export function wordsFromChars(chars: Char[], words: WhisperWord[] = []): WhisperWord[] {
  let current: { text: string; start: number; end: number; ps: number[] } | null = null;
  const flush = () => {
    if (current) words.push(word(current));
    current = null;
  };
  const word = (item: { text: string; start: number; end: number; ps: number[] }): WhisperWord => ({
    text: item.text, start: round(item.start / 1000), end: round(Math.max(item.start, item.end) / 1000),
    p: Math.round(item.ps.reduce((sum, p) => sum + p, 0) / item.ps.length * 100) / 100,
  });
  for (const char of chars) {
    if (/\s/.test(char.ch)) { flush(); continue; }
    if (punctuation.test(char.ch)) {
      if (current) current.text += char.ch;
      else if (words.length) words[words.length - 1].text += char.ch;
      continue;
    }
    if (cjk.test(char.ch)) {
      flush();
      current = { text: char.ch, start: char.from, end: char.to, ps: [char.p] };
      flush();
      continue;
    }
    if (current && !cjk.test(current.text)) {
      current.text += char.ch;
      current.end = char.to;
      current.ps.push(char.p);
    } else {
      flush();
      current = { text: char.ch, start: char.from, end: char.to, ps: [char.p] };
    }
  }
  flush();
  return words;
}

/** 解析 whisper.cpp 的完整 JSON（-ojf）。按 latin1 读入以保留 token 中的残缺字节。 */
export function wordsFromWhisper(raw: Uint8Array): WhisperWord[] {
  const text = Buffer.from(raw).toString("latin1").replace(/[\x00-\x1f]/g, " ");
  const json = JSON.parse(text) as { transcription?: Segment[] };
  const words: WhisperWord[] = [];
  for (const segment of json.transcription ?? []) wordsFromChars(segmentChars(segment), words);
  // 时间戳偶尔回退，保证单调。
  for (let index = 1; index < words.length; index++) {
    const previous = words[index - 1];
    if (words[index].start < previous.start) words[index].start = previous.start;
    if (words[index].end < words[index].start) words[index].end = words[index].start;
  }
  return words;
}

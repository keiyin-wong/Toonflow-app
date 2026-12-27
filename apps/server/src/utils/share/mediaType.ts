// 临时公网素材的类型识别：只看文件内容，识别不出就拒绝。SVG、HTML 等能当网页或脚本打开的格式不在表里。
export type MediaKind = "image" | "video" | "audio";

export const extensionMimeTypes: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", aac: "audio/aac", m4a: "audio/mp4", weba: "audio/webm",
};

/** 识别需要的文件开头字节数。 */
export const sniffLength = 64 * 1024;

const mpegBitrates = {
  v1: { 1: [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], 2: [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], 3: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] },
  v2: { 1: [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], 2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], 3: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] },
} as const;

/** MPEG 音频帧长度；不是有效帧头返回 0。 */
function mpegFrame(bytes: Buffer, at: number) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1]! & 0xe0) !== 0xe0) return 0;
  const version = (bytes[at + 1]! >> 3) & 3;
  const layer = 4 - ((bytes[at + 1]! >> 1) & 3);
  const bitrate = bytes[at + 2]! >> 4;
  const rate = (bytes[at + 2]! >> 2) & 3;
  if (version === 1 || layer === 4 || !bitrate || bitrate === 15 || rate === 3) return 0;
  const kbps = mpegBitrates[version === 3 ? "v1" : "v2"][layer as 1 | 2 | 3][bitrate - 1]!;
  const hz = [44100, 48000, 32000][rate]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const padding = (bytes[at + 2]! >> 1) & 1;
  if (layer === 1) return (Math.floor(12000 * kbps / hz) + padding) * 4;
  return Math.floor((layer === 3 && version !== 3 ? 72000 : 144000) * kbps / hz) + padding;
}

/** ADTS AAC 帧长度；不是有效帧头返回 0。 */
function adtsFrame(bytes: Buffer, at: number) {
  if (at + 7 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1]! & 0xf6) !== 0xf0 || ((bytes[at + 2]! >> 2) & 15) > 12) return 0;
  const length = ((bytes[at + 3]! & 3) << 11) | (bytes[at + 4]! << 3) | (bytes[at + 5]! >> 5);
  return length >= 7 ? length : 0;
}

/** 帧头只有两三个字节，普通文本也可能碰上；第一帧之后必须紧跟第二帧，或者正好到文件尾。 */
function framed(bytes: Buffer, total: number, frame: (bytes: Buffer, at: number) => number) {
  const first = frame(bytes, 0);
  return first > 0 && (first === total || frame(bytes, first) > 0);
}

/** 按内容判断类型；kind 只用于区分同一种容器装的是视频还是音频，不能让其他内容通过。 */
export function sniffMedia(bytes: Uint8Array, total: number, kind?: MediaKind): { ext: string; mimeType: string } | null {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (start: number, end: number) => head.toString("latin1", start, end);
  const audio = kind === "audio";
  let ext = "";
  if (total < 16) return null;
  if (head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && text(12, 16) === "IHDR") ext = "png";
  else if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) ext = "jpg";
  else if (/^GIF8[79]a/.test(text(0, 6))) ext = "gif";
  else if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") ext = "webp";
  else if (text(0, 4) === "RIFF" && text(8, 12) === "WAVE") ext = "wav";
  else if (text(0, 4) === "fLaC") ext = "flac";
  else if (text(0, 4) === "OggS" && head[4] === 0) ext = kind === "video" ? "ogv" : "ogg";
  else if (text(4, 8) === "ftyp") {
    const size = head.readUInt32BE(0);
    if (size < 16 || size > 4096 || size % 4) return null;
    const major = text(8, 12);
    const brands = [major, ...(text(16, Math.min(size, head.length)).match(/.{4}/gs) ?? [])];
    if (brands.some(brand => brand === "avif" || brand === "avis")) ext = "avif";
    // HEIC 等图片也用这种容器，不能当成视频发出去。
    else if (brands.some(brand => /^(?:hei[cxms]|hev[cxms]|mif1|msf1|crx )$/.test(brand))) return null;
    else ext = audio || /^M4[AB] $/.test(major) ? "m4a" : major === "qt  " ? "mov" : "mp4";
  } else if (head.readUInt32BE(0) === 0x1a45dfa3) {
    const documentType = text(4, 80);
    if (documentType.includes("webm")) ext = audio ? "weba" : "webm";
    else if (documentType.includes("matroska")) ext = "mkv";
  } else if (text(0, 3) === "ID3" && head[3]! >= 2 && head[3]! <= 4 && head[4] !== 0xff && head.subarray(6, 10).every(byte => byte < 0x80)) ext = "mp3";
  else if (framed(head, total, adtsFrame)) ext = "aac";
  else if (framed(head, total, mpegFrame)) ext = "mp3";
  return ext ? { ext, mimeType: extensionMimeTypes[ext]! } : null;
}

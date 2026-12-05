// 3D LUT 调色：内置短剧风格（按调色函数生成）与工作区里的 .cube 文件。预览用 WebGL2 三维纹理，导出用 FFmpeg lut3d，
// 两边读同一份按强度混合后的 LUT，所见即所得。

/** `size`³ 个 RGB 值（0–1），红色变化最快，与 .cube 文件顺序一致。 */
export interface Lut { size: number; data: Float32Array }

type Rgb = [number, number, number];
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const saturate = (rgb: Rgb, amount: number): Rgb => { const y = luma(rgb); return rgb.map(value => y + (value - y) * amount) as Rgb; };
/** 以 0.5 为中心的 S 曲线对比度。 */
const contrast = (rgb: Rgb, amount: number): Rgb => rgb.map(value => {
  const s = value < 0.5 ? 0.5 * Math.pow(2 * value, amount) : 1 - 0.5 * Math.pow(2 * (1 - value), amount);
  return s;
}) as Rgb;
const lift = (rgb: Rgb, black: number): Rgb => rgb.map(value => black + value * (1 - black)) as Rgb;
const gain = (rgb: Rgb, [r, g, b]: Rgb): Rgb => [rgb[0] * r, rgb[1] * g, rgb[2] * b];
/** 分离色调：暗部偏向 `shadow`，亮部偏向 `highlight`（各为加到 RGB 上的偏移）。 */
const splitTone = (rgb: Rgb, shadow: Rgb, highlight: Rgb): Rgb => {
  const y = luma(rgb);
  const low = Math.pow(1 - y, 2);
  const high = Math.pow(y, 2);
  return rgb.map((value, index) => value + shadow[index]! * low + highlight[index]! * high) as Rgb;
};

/** 内置风格：面向短剧常见题材。 */
export const builtinLuts: Record<string, { label: string; grade: (rgb: Rgb) => Rgb }> = {
  tealOrange: { label: "青橙电影", grade: rgb => saturate(contrast(splitTone(rgb, [-0.06, 0.04, 0.08], [0.08, 0.03, -0.06]), 1.15), 1.12) },
  suspense: { label: "冷峻悬疑", grade: rgb => contrast(gain(saturate(splitTone(rgb, [-0.03, 0.02, 0.07], [-0.02, 0.01, 0.04]), 0.7), [0.95, 1, 1.06]), 1.25) },
  sweet: { label: "暖阳甜宠", grade: rgb => saturate(lift(gain(splitTone(rgb, [0.03, 0.01, 0.02], [0.05, 0.02, 0.01]), [1.05, 1.01, 0.95]), 0.04), 1.08) },
  film: { label: "复古胶片", grade: rgb => saturate(lift(splitTone(contrast(rgb, 0.9), [-0.02, 0.04, 0.02], [0.06, 0.03, -0.04]), 0.07), 0.82) },
  neon: { label: "赛博霓虹", grade: rgb => saturate(contrast(splitTone(rgb, [-0.04, 0.05, 0.1], [0.1, -0.03, 0.08]), 1.2), 1.3) },
  palace: { label: "古装暖金", grade: rgb => saturate(contrast(splitTone(gain(rgb, [1.06, 1.02, 0.9]), [0.02, 0.01, -0.02], [0.06, 0.04, -0.03]), 1.08), 1.05) },
  night: { label: "夜景蓝调", grade: rgb => saturate(gain(contrast(rgb, 1.1), [0.86, 0.94, 1.08]), 0.88) },
  bleach: { label: "冷硬褪色", grade: rgb => { const y = luma(rgb); return contrast(rgb.map(value => mix(value, y, 0.45)) as Rgb, 1.35); } },
  mono: { label: "高反差黑白", grade: rgb => { const y = luma(contrast(rgb, 1.4)); return [y, y, y]; } },
  fresh: { label: "清新日系", grade: rgb => saturate(lift(gain(contrast(rgb, 0.88), [0.98, 1.02, 1.04]), 0.05), 0.9) },
};
export const builtinPrefix = "builtin:";

export function makeLut(grade: (rgb: Rgb) => Rgb, size = 33): Lut {
  const data = new Float32Array(size ** 3 * 3);
  let at = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const out = grade([r / (size - 1), g / (size - 1), b / (size - 1)]);
    data[at++] = clamp01(out[0]);
    data[at++] = clamp01(out[1]);
    data[at++] = clamp01(out[2]);
  }
  return { size, data };
}

/** 解析 .cube（Adobe/Resolve 3D LUT）。只支持 LUT_3D，域按 DOMAIN_MIN/MAX 归一化。 */
export function parseCube(text: string): Lut {
  let size = 0;
  let min: Rgb = [0, 0, 0];
  let max: Rgb = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("TITLE")) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === "LUT_3D_SIZE") size = Number(rest[0]);
    else if (key === "LUT_1D_SIZE") throw new Error("只支持 3D LUT（.cube 里是 LUT_1D_SIZE）");
    else if (key === "DOMAIN_MIN") min = rest.map(Number) as Rgb;
    else if (key === "DOMAIN_MAX") max = rest.map(Number) as Rgb;
    else if (/^[-+\d.]/.test(key!)) values.push(Number(key), Number(rest[0]), Number(rest[1]));
  }
  if (!(size >= 2 && size <= 129) || values.length !== size ** 3 * 3 || values.some(value => !Number.isFinite(value))) throw new Error("不是有效的 3D LUT（.cube）文件");
  const data = Float32Array.from(values, (value, index) => clamp01((value - min[index % 3]!) / Math.max(1e-6, max[index % 3]! - min[index % 3]!)));
  return { size, data };
}

/** 与原色按 `amount`（0–1）混合。 */
export function mixLut(lut: Lut, amount: number): Lut {
  if (amount >= 1) return lut;
  const { size } = lut;
  const data = new Float32Array(lut.data.length);
  for (let index = 0; index < data.length; index++) {
    const cell = Math.floor(index / 3);
    const channel = index % 3;
    const identity = (channel === 0 ? cell % size : channel === 1 ? Math.floor(cell / size) % size : Math.floor(cell / size / size)) / (size - 1);
    data[index] = mix(identity, lut.data[index]!, amount);
  }
  return { size, data };
}

export function cubeText(lut: Lut): string {
  const lines = [`LUT_3D_SIZE ${lut.size}`];
  for (let index = 0; index < lut.data.length; index += 3) lines.push(`${lut.data[index]!.toFixed(5)} ${lut.data[index + 1]!.toFixed(5)} ${lut.data[index + 2]!.toFixed(5)}`);
  return lines.join("\n");
}

export const lutLabel = (src: string) => src.startsWith(builtinPrefix) ? builtinLuts[src.slice(builtinPrefix.length)]?.label ?? src : src.slice(src.lastIndexOf("/") + 1);

const loaded = new Map<string, Promise<Lut>>();
/** 读出片段的 LUT（未混合）；内置风格即时生成，文件按路径缓存。 */
export function loadLut(src: string, readText: (path: string) => Promise<string>): Promise<Lut> {
  let job = loaded.get(src);
  if (!job) {
    const builtin = src.startsWith(builtinPrefix) ? builtinLuts[src.slice(builtinPrefix.length)] : undefined;
    job = builtin ? Promise.resolve(makeLut(builtin.grade)) : src.startsWith(builtinPrefix) ? Promise.reject(new Error(`没有内置调色 ${src}`)) : readText(src).then(parseCube);
    loaded.set(src, job);
    job.catch(() => loaded.delete(src));
  }
  return job;
}

// 导出质检：解码成片一次，FFmpeg 逐帧给出黑场、冻帧、静音、积分响度与真峰值，再按短视频平台的常见要求列出问题。

import type { Span } from "./audioAnalysis";

export interface QaIssue { level: "error" | "warning"; kind: "black" | "frozen" | "silence" | "loudness" | "peak" | "audio" | "length"; message: string; start?: number; end?: number }
export interface QaReport {
  duration: number;
  black: Span[];
  frozen: Span[];
  silence: Span[];
  /** 积分响度 LUFS（EBU R128），没有声音为 null。 */
  lufs: number | null;
  /** 真峰值 dBTP。 */
  peak: number | null;
  issues: QaIssue[];
}

/** 抽查帧率与阈值：黑场为 98% 像素亮度低于 32，冻帧为 1.5 秒内几乎不变。 */
export const qaVideoFilter = (report: string) => `fps=10,scale=160:-2:flags=fast_bilinear,blackframe=amount=98:threshold=32,freezedetect=n=0.003:d=1.5,metadata=print:file=${report}`;
export const qaAudioFilter = (report: string) => `aresample=48000,silencedetect=n=-50dB:d=1.5,ebur128=metadata=1:peak=true,ametadata=print:file=${report}`;

const round = (value: number) => Math.round(value * 100) / 100;
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;

/** 按 `frame: … pts_time:` 分组的逐帧元数据。 */
function frames(text: string): { time: number; values: Map<string, string> }[] {
  const result: { time: number; values: Map<string, string> }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const pts = /\bpts_time:([-+\d.eE]+)/.exec(line);
    if (pts) result.push({ time: Number(pts[1]) || 0, values: new Map() });
    else {
      const match = /^(lavfi\.[\w.]+)=(.*)$/.exec(line.trim());
      if (match && result.length) result.at(-1)!.values.set(match[1]!, match[2]!);
    }
  }
  return result;
}

/** 成对出现的 `<prefix>_start` / `<prefix>_end` 标记，未结束的到片尾为止。 */
function pairs(list: ReturnType<typeof frames>, start: string, end: string, duration: number): Span[] {
  const spans: Span[] = [];
  let open: number | null = null;
  for (const frame of list) {
    const from = frame.values.get(start);
    const to = frame.values.get(end);
    if (to !== undefined && open !== null) {
      spans.push({ start: round(open), end: round(Number(to)) });
      open = null;
    }
    if (from !== undefined) open = Number(from);
  }
  if (open !== null && duration - open > 0.05) spans.push({ start: round(open), end: round(duration) });
  return spans;
}

/** 连续的黑帧合并成段（抽查间隔 0.1 秒）。 */
function blackSpans(list: ReturnType<typeof frames>, duration: number): Span[] {
  const spans: Span[] = [];
  for (const frame of list) {
    if (!frame.values.has("lavfi.blackframe.pblack")) continue;
    const last = spans.at(-1);
    if (last && frame.time - last.end <= 0.15) last.end = round(Math.min(duration, frame.time + 0.1));
    else spans.push({ start: round(frame.time), end: round(Math.min(duration, frame.time + 0.1)) });
  }
  return spans;
}

/**
 * 汇总报告。`stills`：时间线上图片片段的范围，其中的冻帧是正常的，不报。
 * 片头片尾 0.6 秒内的短黑场多为淡入淡出，也不报。
 */
export function qaReport(videoText: string | null, audioText: string | null, duration: number, stills: Span[] = []): QaReport {
  const video = videoText === null ? [] : frames(videoText);
  const audio = audioText === null ? [] : frames(audioText);
  const issues: QaIssue[] = [];
  const black = blackSpans(video, duration);
  const frozen = pairs(video, "lavfi.freezedetect.freeze_start", "lavfi.freezedetect.freeze_end", duration);
  const silence = pairs(audio, "lavfi.silence_start", "lavfi.silence_end", duration);
  const lufsText = [...audio].reverse().find(frame => frame.values.has("lavfi.r128.I"))?.values.get("lavfi.r128.I");
  const lufs = lufsText !== undefined && Number(lufsText) > -70 ? round(Number(lufsText)) : null;
  const peakLinear = Math.max(0, ...audio.map(frame => Number(frame.values.get("lavfi.r128.true_peak") ?? 0)).filter(Number.isFinite));
  const peak = audio.length && peakLinear > 0 ? round(20 * Math.log10(peakLinear)) : null;

  for (const span of black) {
    const edge = (span.start <= 0.05 || span.end >= duration - 0.05) && span.end - span.start <= 0.6;
    if (span.end - span.start >= 0.3 && !edge) issues.push({ level: span.end - span.start >= 1 ? "error" : "warning", kind: "black", start: span.start, end: span.end, message: `黑场 ${clock(span.start)}–${clock(span.end)}（${round(span.end - span.start)} 秒），可能是片段之间有空隙` });
  }
  for (const span of frozen) {
    const covered = stills.reduce((sum, still) => sum + Math.max(0, Math.min(span.end, still.end) - Math.max(span.start, still.start)), 0);
    if (covered < (span.end - span.start) * 0.5) issues.push({ level: "warning", kind: "frozen", start: span.start, end: span.end, message: `画面静止 ${clock(span.start)}–${clock(span.end)}（${round(span.end - span.start)} 秒），可能是素材卡顿或生成视频定格` });
  }
  if (audioText === null) issues.push({ level: "warning", kind: "audio", message: "成片没有声音" });
  else {
    for (const span of silence) issues.push({ level: span.end - span.start >= 4 ? "error" : "warning", kind: "silence", start: span.start, end: span.end, message: `无声 ${clock(span.start)}–${clock(span.end)}（${round(span.end - span.start)} 秒）` });
    if (lufs === null) issues.push({ level: "error", kind: "audio", message: "音轨全程无声" });
    else if (lufs < -18 || lufs > -10) issues.push({ level: "warning", kind: "loudness", message: `整体响度 ${lufs} LUFS，短视频平台建议 −14 左右（−16 至 −12），可用「响度标准化」调整` });
    if (peak !== null && peak > -1) issues.push({ level: peak > 0 ? "error" : "warning", kind: "peak", message: `真峰值 ${peak} dBTP，超过 −1 可能在平台转码后削波爆音，请降低最响片段的音量` });
  }
  if (duration < 1) issues.push({ level: "error", kind: "length", message: `成片只有 ${round(duration)} 秒` });
  return { duration: round(duration), black, frozen, silence, lufs, peak, issues };
}

/** 报告的一段文字摘要，供 Agent 与提示使用。 */
export function describeQa(report: QaReport): string {
  const head = `时长 ${clock(report.duration)}，响度 ${report.lufs ?? "无声"}${report.lufs !== null ? " LUFS" : ""}，真峰值 ${report.peak ?? "—"}${report.peak !== null ? " dBTP" : ""}`;
  return report.issues.length ? `${head}\n${report.issues.map(issue => `${issue.level === "error" ? "✗" : "!"} ${issue.message}`).join("\n")}` : `${head}\n✓ 没有发现黑场、冻帧、长时间无声或响度问题`;
}

// FCPXML 1.9 导出：供 Final Cut Pro、DaVinci Resolve、Premiere（经转换）继续剪辑。
// V1 为主故事线；其他视频轨与音频轨为连接片段（视频轨在上为正 lane，音频轨在下为负 lane）。
// ACT: 文字、特效、转场、关键帧与调色不导出，只保留素材、入出点、时间位置、变速、音量与静音；需要时再逐项补充。

import type { VideoClip, VideoDoc } from "./types";
import { clipLength, docLength, fileName, isStill, magneticTrack, placeAll } from "./timeline";

const escapeXml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 工作区内相对路径转为 file:// 地址（Windows 盘符路径同样适用）。 */
function fileUrl(directory: string, path: string) {
  const full = `${directory.replace(/[\\/]+$/, "")}/${path}`.replace(/\\/g, "/");
  return `file://${full.startsWith("/") ? "" : "/"}${full.split("/").map(part => (/^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/")}`;
}

export function docToFcpxml(doc: VideoDoc, directory: string, name: string): string {
  const fps = doc.fps;
  const time = (seconds: number) => `${Math.max(0, Math.round(seconds * fps))}/${fps}s`;
  const places = placeAll(doc);
  const magneticId = magneticTrack(doc).id;
  const media = doc.clips.filter(clip => clip.kind !== "effect" && !clip.hidden);
  const videoTracks = doc.tracks.filter(track => track.kind === "video" && track.id !== magneticId);
  const audioTracks = doc.tracks.filter(track => track.kind === "audio");
  const laneOf = (clip: VideoClip) => {
    const audio = audioTracks.findIndex(track => track.id === clip.track);
    if (audio >= 0) return -(audio + 1);
    return videoTracks.length - videoTracks.findIndex(track => track.id === clip.track);
  };

  const assets = new Map<string, { id: string; duration: number; video: boolean; audio: boolean }>();
  for (const clip of media) {
    const found = assets.get(clip.src);
    const duration = isStill(clip) ? 3600 : Math.max(clip.srcDuration ?? clip.out, clip.out);
    if (found) found.duration = Math.max(found.duration, duration);
    else assets.set(clip.src, { id: `r${assets.size + 2}`, duration, video: clip.kind !== "audio", audio: clip.kind !== "image" });
  }

  const clipXml = (clip: VideoClip, offset: number, lane?: number, children = "") => {
    const asset = assets.get(clip.src)!;
    const speed = isStill(clip) ? 1 : clip.speed ?? 1;
    const length = clipLength(clip);
    const start = isStill(clip) ? 0 : clip.in / speed;
    const attributes = [
      `ref="${asset.id}"`, ...(lane !== undefined ? [`lane="${lane}"`] : []), `offset="${time(offset)}"`,
      `name="${escapeXml(clip.name || fileName(clip.src))}"`, `start="${time(start)}"`, `duration="${time(length)}"`,
      ...(asset.audio && clip.kind !== "audio" ? ['audioRole="dialogue"'] : []),
    ];
    const body = [
      ...(speed !== 1 ? [`<timeMap><timept time="0s" value="0s" interp="linear"/><timept time="${time(start + length)}" value="${time(clip.in + length * speed)}" interp="linear"/></timeMap>`] : []),
      ...(asset.audio && (clip.muted || (clip.volume !== undefined && clip.volume !== 1))
        ? [`<adjust-volume amount="${clip.muted ? "-96" : (20 * Math.log10(Math.max(clip.volume!, 1e-5))).toFixed(1)}dB"/>`] : []),
      children,
    ].filter(Boolean);
    return body.length ? `<asset-clip ${attributes.join(" ")}>${body.join("")}</asset-clip>` : `<asset-clip ${attributes.join(" ")}/>`;
  };

  // 主故事线：V1 首尾相接，后面不足总长时补空隙，让连接片段都有可挂靠的主线元素。
  const spine = media.filter(clip => clip.track === magneticId).map(clip => ({ clip, ...places.get(clip.id)! }));
  const total = docLength(doc, places);
  const spineEnd = spine.length ? spine[spine.length - 1]!.end : 0;
  const parents: { start: number; end: number; local: number; clip?: VideoClip; children: string[] }[] = spine.map(item => ({
    start: item.start, end: item.end, local: isStill(item.clip) ? 0 : item.clip.in / (item.clip.speed ?? 1), clip: item.clip, children: [],
  }));
  if (total > spineEnd + 1e-3 || !parents.length) parents.push({ start: spineEnd, end: Math.max(total, spineEnd + 1 / fps), local: 0, children: [] });

  for (const clip of media) {
    if (clip.track === magneticId) continue;
    const place = places.get(clip.id)!;
    const parent = parents.find(item => place.start >= item.start - 1e-6 && place.start < item.end) ?? parents[parents.length - 1]!;
    parent.children.push(clipXml(clip, parent.local + (place.start - parent.start), laneOf(clip)));
  }

  const spineXml = parents.map(item => item.clip
    ? clipXml(item.clip, item.start, undefined, item.children.join(""))
    : `<gap name="Gap" offset="${time(item.start)}" start="0s" duration="${time(item.end - item.start)}">${item.children.join("")}</gap>`).join("\n          ");

  const resources = [
    `<format id="r1" name="FFVideoFormat${doc.height}p${fps}" frameDuration="1/${fps}s" width="${doc.width}" height="${doc.height}"/>`,
    ...[...assets].map(([src, asset]) => `<asset id="${asset.id}" name="${escapeXml(fileName(src))}" start="0s" duration="${time(asset.duration)}" hasVideo="${asset.video ? 1 : 0}" hasAudio="${asset.audio ? 1 : 0}"${asset.video ? ' format="r1"' : ""}${asset.audio ? ' audioSources="1" audioChannels="2"' : ""}><media-rep kind="original-media" src="${escapeXml(fileUrl(directory, src))}"/></asset>`),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
    ${resources.join("\n    ")}
  </resources>
  <library>
    <event name="Toonflow">
      <project name="${escapeXml(name)}">
        <sequence format="r1" duration="${time(Math.max(total, 1 / fps))}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
          ${spineXml}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

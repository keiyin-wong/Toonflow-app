// 音画联动：`link` 相同的片段（画面与它分离出的声音、人声 / 伴奏、多机位与外录）一起移动、修剪、切开和删除。
// 不改各处编辑函数，而是在每次修改后比较前后两版时间线，把被改动片段的变化同步给同组里没动的片段。

import type { VideoClip, VideoDoc } from "./types";
import { isStill, magneticTrack, patchClips, placeAll, splitItems, syncDelete, uid, type Place } from "./timeline";

export { relinkCopies } from "./timeline";

const epsilon = 1e-4;
const speedOf = (clip: VideoClip) => (isStill(clip) ? 1 : clip.speed ?? 1);
/** 源文件 0 秒对应的时间线位置；同一素材的音画片段在同步时此值相同。 */
const anchorOf = (clip: VideoClip, place: Place) => place.start - clip.in / speedOf(clip);

/** 把片段编成一组（至少两个），原来所在的组拆开。 */
export function linkClips(doc: VideoDoc, ids: string[]): VideoDoc {
  const found = doc.clips.filter(clip => ids.includes(clip.id) && clip.kind !== "effect");
  if (found.length < 2) throw new Error("至少选两个视频或音频片段才能联动");
  return patchClips(doc, found.map(clip => clip.id), { link: uid() });
}

/** 解除联动：这些片段所在的整组都解开。 */
export function unlinkClips(doc: VideoDoc, ids: string[]): VideoDoc {
  const groups = new Set(doc.clips.filter(clip => ids.includes(clip.id) && clip.link).map(clip => clip.link!));
  if (!groups.size) return doc;
  return patchClips(doc, doc.clips.filter(clip => clip.link && groups.has(clip.link)).map(clip => clip.id), { link: undefined });
}

/** 与这些片段同组的所有片段 id（含自身）。 */
export function linkedIds(doc: VideoDoc, ids: string[]): string[] {
  const groups = new Set(doc.clips.filter(clip => ids.includes(clip.id) && clip.link).map(clip => clip.link!));
  return [...new Set([...ids, ...doc.clips.filter(clip => clip.link && groups.has(clip.link)).map(clip => clip.id)])];
}

/**
 * 修改后同步联动组：`before` 为修改前，`after` 为修改后。
 * 1. 组里有片段被删除（且没有同时被切开）→ 整组删除。
 * 2. 组里出现新片段：普通切开 → 同组其他片段在同样的时间点切开，按切点分成几组；
 *    按区间切除（去静音、删区间）且各轨切得一致 → 只按切点分组；只切了其中一轨 → 音画已不同步，解除整组联动。
 * 3. 组里一部分片段的起点、终点或入点变了（移动、修剪、V1 前面的片段增删导致位移）→ 没动的片段做同样的变化。
 *    V1 片段只当领头：拖动或修剪联动的音频不会带动 V1 画面，只改变两者的相对位置。
 */
export function syncLinks(before: VideoDoc, after: VideoDoc): VideoDoc {
  if (before === after || !before.clips.some(clip => clip.link) && !after.clips.some(clip => clip.link)) return after;
  let doc = after;
  const beforeIds = new Map(before.clips.map(clip => [clip.id, clip]));
  const groupsBefore = new Map<string, VideoClip[]>();
  for (const clip of before.clips) if (clip.link) groupsBefore.set(clip.link, [...groupsBefore.get(clip.link) ?? [], clip]);
  const freshOf = (group: string) => doc.clips.filter(clip => clip.link === group && !beforeIds.has(clip.id));

  // 1. 删除。
  const gone: string[] = [];
  const ids = new Set(doc.clips.map(clip => clip.id));
  for (const [group, members] of groupsBefore) {
    if (members.length < 2 || freshOf(group).length) continue;
    if (members.some(clip => !ids.has(clip.id))) gone.push(...doc.clips.filter(clip => clip.link === group).map(clip => clip.id));
  }
  if (gone.length) doc = syncDelete(doc, gone, false);

  // 2. 切开。
  for (const group of groupsBefore.keys()) {
    const fresh = freshOf(group);
    if (!fresh.length) continue;
    let places = placeAll(doc);
    const members = doc.clips.filter(clip => clip.link === group);
    const tracks = new Set(members.map(clip => clip.track));
    const at = (clip: VideoClip) => places.get(clip.id)!;
    const split = (piece: VideoClip) =>
      members.some(clip => clip !== piece && clip.track === piece.track && Math.abs(at(clip).end - at(piece).start) < 1e-3 && Math.abs(anchorOf(clip, at(clip)) - anchorOf(piece, at(piece))) < 1e-3);
    const even = (piece: VideoClip) => [...tracks].every(track => track === piece.track || members.some(clip => clip.track === track && Math.abs(at(clip).start - at(piece).start) < 1e-3));
    if (!fresh.every(piece => split(piece) || even(piece))) {
      doc = patchClips(doc, members.map(clip => clip.id), { link: undefined });
      continue;
    }
    const cuts = [...new Set(fresh.map(clip => Math.round(at(clip).start * 1000) / 1000))].sort((a, b) => a - b);
    for (const cut of cuts) {
      places = placeAll(doc);
      const across = doc.clips.filter(clip => clip.link === group && at(clip).start < cut - epsilon && at(clip).end > cut + epsilon).map(clip => clip.id);
      if (across.length) doc = splitItems(doc, across, cut).doc;
    }
    places = placeAll(doc);
    const names = new Map<number, string>([[0, group]]);
    doc = patchClips(doc, doc.clips.filter(clip => clip.link === group).map(clip => clip.id), clip => {
      const middle = (at(clip).start + at(clip).end) / 2;
      const slot = cuts.filter(cut => cut <= middle).length;
      if (!names.has(slot)) names.set(slot, uid());
      return { link: names.get(slot) };
    });
  }

  // 3. 移动与修剪。
  const was = placeAll(before);
  const now = placeAll(doc);
  const magneticId = magneticTrack(doc).id;
  const byGroup = new Map<string, VideoClip[]>();
  for (const clip of doc.clips) if (clip.link && beforeIds.has(clip.id)) byGroup.set(clip.link, [...byGroup.get(clip.link) ?? [], clip]);
  for (const members of byGroup.values()) {
    if (members.length < 2) continue;
    const change = (clip: VideoClip) => {
      const old = beforeIds.get(clip.id)!;
      const p = was.get(clip.id)!;
      const q = now.get(clip.id)!;
      return { start: q.start - p.start, end: q.end - p.end, anchor: anchorOf(clip, q) - anchorOf(old, p), speed: speedOf(clip) !== speedOf(old) };
    };
    const moved = members.filter(clip => {
      const d = change(clip);
      return d.speed || Math.abs(d.start) > epsilon || Math.abs(d.end) > epsilon || Math.abs(d.anchor) > epsilon;
    });
    const still = members.filter(clip => !moved.includes(clip));
    if (!moved.length || !still.length) continue;
    const leader = moved.find(clip => clip.track === magneticId) ?? moved[0]!;
    const d = change(leader);
    for (const member of still) {
      if (member.track === magneticId) continue;
      const place = now.get(member.id)!;
      const speed = d.speed ? speedOf(leader) : speedOf(member);
      let start = place.start + d.start;
      const end = place.end + d.end;
      const anchor = anchorOf(member, place) + d.anchor;
      let source = (start - anchor) * speed;
      if (source < 0) { start -= source / speed; source = 0; }
      const out = Math.min(member.srcDuration ?? Infinity, (end - anchor) * speed);
      if (out - source < 0.02) continue;
      doc = patchClips(doc, [member.id], {
        start: Math.max(0, Math.round(start * 1000) / 1000), in: Math.round(source * 1000) / 1000, out: Math.round(out * 1000) / 1000,
        ...(d.speed && !isStill(member) && { speed: leader.speed }),
      });
    }
  }
  return doc;
}

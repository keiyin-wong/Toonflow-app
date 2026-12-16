import { MathUtils, PerspectiveCamera, Vector3 } from "three";
import { getCameraFov, getProgramSegments, numberProgramSegments } from "./cameraDocument";
import { getPerformanceSegmentDuration } from "./performanceDocument";
import { getClipRouteSpeed } from "./performanceClips";
import type { SceneDocument } from "./sceneDocument";
import type { SceneViewport } from "./sceneViewport";
import { personBoneNames } from "./skeletalMotion";
import { stageLabels } from "./stageDirector";
import { yieldToMain } from "./worldLifeNavTiles";

/**
 * ACT: 数值查询（stage*工具）的时间线：在Agent观察视口里按成片时间逐步定位演绎（和stagePreview同一套seek），
 * 记下每个主体的根位置、朝向、包围盒、骨骼世界坐标，当时在拍的机位实际位姿、机位是否在实体里、人脸到机位的视线是否被挡。
 * 草稿不变就复用，查询都读这份数据，不再每查一次就重新载入场景。
 */
type Triple = [number, number, number];
export type StageSubject = { id: string; name: string; person: boolean; rigged: boolean; trackId?: string };
export type StageShot = { number: number; cameraId: string; camera: string; start: number; end: number };
export type StageRoute = {
  trackId: string; objectId: string; name: string; start?: number; blocked?: number; sites: Triple[];
  segments: { index: number; straight: number; route?: number; seconds?: number; setSpeed?: number; teleport?: boolean }[];
};
export type StageTimeline = {
  filmSeconds: number; step: number; aspect: number; times: number[];
  shots: StageShot[]; shotAt: number[];
  subjects: StageSubject[];
  samples: Record<string, { position: number[]; heading: number[]; box: number[]; joints: Record<string, number[]>; occluded: number[] }>;
  camera: { position: number[]; target: number[]; focal: number[]; roll: number[]; inside: number[] };
  objects: { id: string; name: string; box: number[] }[];
  routes: StageRoute[];
  partial?: string; wallMilliseconds: number;
};

const maxSamples = 1500;
const bakeBudgetMs = 25000;
const isPerson = (shape?: string) => /person/i.test(shape ?? "");
const round = (value: number, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const pathLength = (points: readonly (readonly number[])[]) => points.slice(1).reduce((sum, point, index) => sum + Math.hypot(point[0]! - points[index]![0]!, point[1]! - points[index]![1]!, point[2]! - points[index]![2]!), 0);

export async function bakeStageTimeline(viewport: SceneViewport, document: SceneDocument, signal: AbortSignal): Promise<StageTimeline> {
  const startedAt = performance.now();
  const range = viewport.getFilmRange();
  if (!range) throw new Error("场景里还没有演绎或镜头，先安排表演再查");
  const filmSeconds = Math.max(0.1, range.end - range.start);
  const step = Math.max(0.1, Math.ceil(filmSeconds / maxSamples * 10) / 10);
  const cameras = document.cameras ?? [];
  const segments = cameras.length ? getProgramSegments(cameras, filmSeconds) : [];
  const numbers = segments.length ? numberProgramSegments(cameras, segments) : [];
  const shots: StageShot[] = segments.map((segment, index) => ({ number: numbers[index]!, cameraId: segment.cameraId, camera: cameras.find(item => item.id === segment.cameraId)?.name ?? segment.cameraId, start: segment.start, end: segment.end }));
  const labels = stageLabels(document);
  const status = viewport.getLifeStatus();
  const stageRoutes = viewport.getStageRoutes().filter(item => item.track.enabled !== false);
  const trackOf = new Map(stageRoutes.map(item => [item.track.objectId, item.track.id]));
  const ids = new Set(stageRoutes.map(item => item.track.objectId));
  for (const object of document.objects) if (object.visible && isPerson(object.asset.shape)) ids.add(object.id);
  const subjects: StageSubject[] = [...ids].flatMap(id => {
    const object = document.objects.find(item => item.id === id);
    return object ? [{ id, name: labels.get(id) ?? object.name, person: isPerson(object.asset.shape), rigged: object.asset.shape === "riggedPerson", ...(trackOf.has(id) ? { trackId: trackOf.get(id)! } : {}) }] : [];
  });
  const routes: StageRoute[] = stageRoutes.filter(item => item.points.length >= 2).map(({ track, points, walk }) => {
    const clips = track.clips && track.controller !== "object" ? track.clips : undefined;
    const startTime = status.groups?.find(group => group.id === track.id)?.startTime;
    return {
      trackId: track.id, objectId: track.objectId, name: labels.get(track.objectId) ?? track.name ?? track.objectId,
      ...(startTime !== undefined && Number.isFinite(startTime) ? { start: startTime - range.start } : {}),
      ...(walk?.blocked !== undefined ? { blocked: walk.blocked } : {}),
      sites: points.map((point, index) => [...(walk?.sites[index] ?? point)] as Triple),
      segments: points.slice(1).map((to, index) => {
        const from = points[index]!;
        const straight = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
        const path = walk?.segments[index];
        const route = path ? pathLength(path) : undefined;
        if (!clips && track.teleports?.includes(index)) return { index, straight, teleport: true };
        const setSpeed = clips ? getClipRouteSpeed(clips, index + 1) : straight / Math.max(0.001, getPerformanceSegmentDuration(track, index));
        const seconds = setSpeed ? straight / setSpeed : undefined;
        return { index, straight, ...(route !== undefined ? { route } : {}), ...(seconds !== undefined ? { seconds, setSpeed } : {}) };
      }),
    };
  });
  const probe = viewport.createStageProbe();
  const objects = document.objects.filter(object => object.visible && !ids.has(object.id)).flatMap(object => {
    const bounds = probe.bounds(object.id);
    return bounds ? [{ id: object.id, name: labels.get(object.id) ?? object.name, box: [bounds.min.x, bounds.min.y, bounds.min.z, bounds.max.x, bounds.max.y, bounds.max.z] }] : [];
  });
  const timeline: StageTimeline = {
    filmSeconds, step, aspect: viewport.getFilmAspect(), times: [], shots, shotAt: [], subjects,
    samples: Object.fromEntries(subjects.map(subject => [subject.id, { position: [], heading: [], box: [], joints: {}, occluded: [] }])),
    camera: { position: [], target: [], focal: [], roll: [], inside: [] }, objects, routes, wallMilliseconds: 0,
  };
  const bones = new Set<string>(personBoneNames);
  const subjectIds = subjects.map(subject => subject.id);
  const count = Math.floor(filmSeconds / step + 1e-6) + 1;
  let slice = performance.now();
  for (let index = 0; index < count; index++) {
    signal.throwIfAborted();
    if (index && performance.now() - startedAt > bakeBudgetMs) { timeline.partial = `计算超过${bakeBudgetMs / 1000}秒，只算到第${round(timeline.times.at(-1)!, 1)}秒`; break; }
    const time = Math.min(filmSeconds, index * step);
    viewport.seekPerformance(range.start + time, "move");
    if (!index) { await viewport.whenReady(); signal.throwIfAborted(); }
    const shot = shots.findIndex(item => time >= item.start && time < item.end);
    const pose = shot >= 0 ? viewport.getCameraPose(shots[shot]!.cameraId) : undefined;
    timeline.times.push(time);
    timeline.shotAt.push(pose ? shot : -1);
    const camera = timeline.camera;
    if (pose) {
      camera.position.push(pose.position.x, pose.position.y, pose.position.z);
      camera.target.push(pose.target.x, pose.target.y, pose.target.z);
      camera.focal.push(pose.focalLength); camera.roll.push(pose.roll ?? 0);
      camera.inside.push(probe.inside(pose.position.x, pose.position.y, pose.position.z) ? 1 : 0);
    } else {
      camera.position.push(NaN, NaN, NaN); camera.target.push(NaN, NaN, NaN);
      camera.focal.push(NaN); camera.roll.push(NaN); camera.inside.push(-1);
    }
    const sampled = new Map(viewport.sampleStageSubjects(subjectIds, bones).map(item => [item.id, item]));
    for (const subject of subjects) {
      const record = timeline.samples[subject.id]!, item = sampled.get(subject.id);
      record.position.push(...(item?.position ?? [NaN, NaN, NaN]));
      record.heading.push(item?.heading ?? NaN);
      record.box.push(...(item?.box ?? [NaN, NaN, NaN, NaN, NaN, NaN]));
      for (const name of new Set([...Object.keys(record.joints), ...Object.keys(item?.joints ?? {})])) {
        const values = record.joints[name] ??= Array.from({ length: index * 3 }, () => NaN);
        values.push(...(item?.joints[name] ?? [NaN, NaN, NaN]));
      }
      const head = item && headPoint(item.joints.head, item.box);
      record.occluded.push(pose && head && subject.person ? (probe.sight({ x: head[0], y: head[1], z: head[2] }, pose.position) ? 1 : 0) : -1);
    }
    if (performance.now() - slice > 20) { await yieldToMain(); slice = performance.now(); }
  }
  timeline.wallMilliseconds = Math.round(performance.now() - startedAt);
  return timeline;
}

function headPoint(joint: readonly number[] | undefined, box: readonly number[] | undefined): Triple | undefined {
  if (joint && joint.every(Number.isFinite)) return [joint[0]!, joint[1]!, joint[2]!];
  return box && box.every(Number.isFinite) ? [(box[0]! + box[3]!) / 2, box[4]! - 0.1, (box[2]! + box[5]!) / 2] : undefined;
}

// ---- 读取 ----

function triple(values: readonly number[], index: number): Triple | undefined {
  const point: Triple = [values[index * 3]!, values[index * 3 + 1]!, values[index * 3 + 2]!];
  return point.every(Number.isFinite) ? point : undefined;
}
function boxAt(timeline: StageTimeline, id: string, index: number) {
  const box = timeline.samples[id]?.box.slice(index * 6, index * 6 + 6);
  return box?.length === 6 && box.every(Number.isFinite) ? box : undefined;
}
/** 人身上的一点：骨骼名，或 head/feet/center（没有骨骼的胶囊人按包围盒取）。 */
function subjectPoint(timeline: StageTimeline, id: string, index: number, joint = "center"): Triple | undefined {
  const record = timeline.samples[id];
  if (!record) return undefined;
  const named = record.joints[joint] ? triple(record.joints[joint]!, index) : undefined;
  if (named) return named;
  const box = boxAt(timeline, id, index);
  if (joint === "head") return headPoint(record.joints.head ? triple(record.joints.head, index) : undefined, box);
  if (!box) return triple(record.position, index);
  const center: Triple = [(box[0]! + box[3]!) / 2, (box[1]! + box[4]!) / 2, (box[2]! + box[5]!) / 2];
  if (joint === "feet") return [center[0], box[1]!, center[2]];
  return joint === "center" ? center : undefined;
}
function indexAt(timeline: StageTimeline, time: number) {
  return Math.max(0, Math.min(timeline.times.length - 1, Math.round(time / timeline.step)));
}
function windowIndices(timeline: StageTimeline, from?: number, to?: number) {
  const first = from === undefined ? 0 : indexAt(timeline, from), last = to === undefined ? timeline.times.length - 1 : indexAt(timeline, to);
  return { first, last: Math.max(first, last) };
}
function speedAt(timeline: StageTimeline, id: string, index: number) {
  const values = timeline.samples[id]?.position;
  if (!values) return NaN;
  const before = triple(values, Math.max(0, index - 1)), after = triple(values, Math.min(timeline.times.length - 1, index + 1));
  const span = timeline.times[Math.min(timeline.times.length - 1, index + 1)]! - timeline.times[Math.max(0, index - 1)]!;
  return before && after && span > 0 ? Math.hypot(after[0] - before[0], after[2] - before[2]) / span : NaN;
}
const point = (value: Triple | undefined) => value?.map(item => round(item)) ?? null;

export function stageInfo(timeline: StageTimeline) {
  const people = timeline.subjects.filter(subject => subject.person);
  return {
    filmSeconds: round(timeline.filmSeconds, 1), step: timeline.step, samples: timeline.times.length, ...(timeline.partial ? { partial: timeline.partial } : {}),
    shots: timeline.shots.map(shot => ({ number: shot.number, camera: shot.camera, start: round(shot.start, 1), end: round(shot.end, 1) })),
    people: people.map(subject => ({ name: subject.name, id: subject.id, rigged: subject.rigged, ...(subject.trackId ? { trackId: subject.trackId } : {}) })),
    props: timeline.subjects.filter(subject => !subject.person).map(subject => ({ name: subject.name, id: subject.id, trackId: subject.trackId })),
    joints: { rigged: [...personBoneNames], capsule: ["head", "center", "feet"], note: "骨骼人物用骨骼名；胶囊人和道具用 head/center/feet（按包围盒取）" },
    objects: timeline.objects.slice(0, 120).map(object => ({ name: object.name, id: object.id })),
    ...(timeline.objects.length > 120 ? { objectsOmitted: timeline.objects.length - 120 } : {}),
    routes: timeline.routes.map(route => ({ name: route.name, trackId: route.trackId, segments: route.segments.length, ...(route.start !== undefined ? { start: round(route.start, 1) } : {}) })),
    usage: "人和物体可以写名字或id；点写成“名字.骨骼”（如“小明.rightHand”）、物体名或[x,y,z]。时间都是成片秒数。",
  };
}

/** 每段：直线距离、导航后实际路线、设定速度、按路线播放的速度（世界演绎按路线长度÷设定用时走，上限30），以及从时间线实测的出发、到达和速度。 */
export function stageSegments(timeline: StageTimeline, options: { trackIds?: string[]; all?: boolean } = {}) {
  const near = 0.4;
  const result = timeline.routes.filter(route => !options.trackIds?.length || options.trackIds.includes(route.trackId) || options.trackIds.includes(route.objectId)).map(route => {
    const positions = timeline.samples[route.objectId]?.position ?? [];
    const distance = (index: number, site: Triple) => { const at = triple(positions, index); return at ? Math.hypot(at[0] - site[0], at[2] - site[2]) : Infinity; };
    let cursor = 0;
    while (cursor < timeline.times.length - 1 && distance(cursor, route.sites[0]!) > near) cursor++;
    if (distance(cursor, route.sites[0]!) > near) cursor = 0;
    const segments = route.segments.map(segment => {
      const site = route.sites[segment.index + 1]!, origin = route.sites[segment.index]!;
      let arrive = -1;
      for (let index = cursor; index < timeline.times.length; index++) if (distance(index, site) <= near) { arrive = index; break; }
      let depart = cursor;
      if (arrive >= 0) for (let index = cursor; index <= arrive; index++) if (distance(index, origin) <= near) depart = index;
      let walked = 0, peak = 0;
      if (arrive > depart) for (let index = depart + 1; index <= arrive; index++) {
        const from = triple(positions, index - 1), to = triple(positions, index);
        if (!from || !to) continue;
        const step = Math.hypot(to[0] - from[0], to[2] - from[2]);
        walked += step; peak = Math.max(peak, step / (timeline.times[index]! - timeline.times[index - 1]!));
      }
      const played = segment.seconds ? Math.min(30, (segment.route ?? segment.straight) / segment.seconds) : undefined;
      const measuredSeconds = arrive > depart ? timeline.times[arrive]! - timeline.times[depart]! : undefined;
      const measured = measuredSeconds ? walked / measuredSeconds : undefined;
      const problems: string[] = [];
      if (segment.route !== undefined && segment.route > segment.straight * 1.25 + 0.3) problems.push(`绕路：直线${round(segment.straight, 1)}米，实际路线${round(segment.route, 1)}米`);
      if (played !== undefined && segment.setSpeed && played > segment.setSpeed * 1.15) problems.push(`设定${round(segment.setSpeed)}米/秒，按路线播放是${round(played)}米/秒`);
      if (measured !== undefined && measured > 6) problems.push(`实测${round(measured)}米/秒，超过冲刺上限（约6）`);
      if (peak > 8) problems.push(`瞬时最快${round(peak, 1)}米/秒，可能瞬移或被推开`);
      if (route.blocked !== undefined && route.blocked === segment.index + 1) problems.push("这段走不到终点（导航不通）");
      else if (arrive < 0 && !segment.teleport && !timeline.partial) problems.push("时间线里没走到这段终点");
      if (arrive >= 0) cursor = arrive;
      return {
        segment: `${segment.index}→${segment.index + 1}`, straight: round(segment.straight), ...(segment.route !== undefined ? { route: round(segment.route) } : {}), ...(segment.teleport ? { teleport: true } : {}),
        ...(segment.setSpeed ? { setSpeed: round(segment.setSpeed), seconds: round(segment.seconds!, 1), playedSpeed: round(played!) } : {}),
        ...(measured !== undefined ? { measured: { depart: round(timeline.times[depart]!, 1), arrive: round(timeline.times[arrive]!, 1), speed: round(measured), peak: round(peak) } } : {}),
        ...(problems.length ? { problems } : {}),
      };
    });
    return { name: route.name, trackId: route.trackId, ...(route.start !== undefined ? { start: round(route.start, 1) } : {}), segments: options.all ? segments : segments.filter(segment => segment.problems), total: segments.length };
  });
  return {
    tracks: result.filter(track => options.all || track.segments.length),
    checkedTracks: result.length,
    ...(timeline.partial ? { partial: timeline.partial } : {}),
    note: "playedSpeed=按导航路线长度÷设定用时（演绎实际这样播）；measured 来自0.1秒时间线（出发=最后一次在起点0.4米内，到达=第一次到终点0.4米内）。没列出的段没有问题；all=true列出全部。",
  };
}

export type StageRef = { kind: "subject"; id: string; joint?: string; label: string } | { kind: "object"; id: string; label: string } | { kind: "point"; at: Triple; label: string };

export function stageActors(timeline: StageTimeline, ids: string[], options: { times?: number[]; from?: number; to?: number; every?: number; joints?: string[] }) {
  const indices = options.times?.length ? options.times.map(time => indexAt(timeline, time)) : (() => {
    const { first, last } = windowIndices(timeline, options.from, options.to);
    const every = Math.max(1, Math.round((options.every ?? Math.max(timeline.step, (timeline.times[last]! - timeline.times[first]!) / 20)) / timeline.step));
    const list: number[] = [];
    for (let index = first; index <= last && list.length < 40; index += every) list.push(index);
    return list;
  })();
  return {
    frames: [...new Set(indices)].map(index => ({
      time: round(timeline.times[index]!, 1),
      shot: timeline.shotAt[index]! >= 0 ? timeline.shots[timeline.shotAt[index]!]!.number : null,
      actors: ids.flatMap(id => {
        const subject = timeline.subjects.find(item => item.id === id);
        const record = timeline.samples[id];
        if (!subject || !record) return [];
        const names = options.joints?.length ? options.joints : subject.rigged ? ["head", "leftHand", "rightHand", "leftFoot", "rightFoot"] : ["head", "feet"];
        return [{
          name: subject.name, position: point(triple(record.position, index)), heading: round(record.heading[index]!, 0), speed: round(speedAt(timeline, id, index)),
          joints: Object.fromEntries(names.map(name => [name, point(subjectPoint(timeline, id, index, name))])),
        }];
      }),
    })),
    ...(timeline.partial ? { partial: timeline.partial } : {}),
    note: "position是根（脚下）世界坐标[x,y,z]米，heading是朝向角度（0=+Z），speed是水平速度米/秒。骨骼姿态来自按时刻定位的演绎，走路循环的相位不一定准，量手脚和物体距离时以几厘米为误差。",
  };
}

function refPoint(timeline: StageTimeline, ref: StageRef, index: number): Triple | undefined {
  if (ref.kind === "point") return ref.at;
  if (ref.kind === "subject") return subjectPoint(timeline, ref.id, index, ref.joint);
  const box = timeline.objects.find(object => object.id === ref.id)?.box;
  return box && [(box[0]! + box[3]!) / 2, (box[1]! + box[4]!) / 2, (box[2]! + box[5]!) / 2];
}
function refBox(timeline: StageTimeline, ref: StageRef, index: number) {
  if (ref.kind === "object") return timeline.objects.find(object => object.id === ref.id)?.box;
  return ref.kind === "subject" && !ref.joint ? boxAt(timeline, ref.id, index) : undefined;
}
/** 点到盒子：盒外是到最近表面的距离，盒内是负数（离最近表面多深）。 */
function pointBoxDistance(at: Triple, box: readonly number[]) {
  const dx = Math.max(box[0]! - at[0], 0, at[0] - box[3]!), dy = Math.max(box[1]! - at[1], 0, at[1] - box[4]!), dz = Math.max(box[2]! - at[2], 0, at[2] - box[5]!);
  const outside = Math.hypot(dx, dy, dz);
  return outside > 0 ? outside : -Math.min(at[0] - box[0]!, box[3]! - at[0], at[1] - box[1]!, box[4]! - at[1], at[2] - box[2]!, box[5]! - at[2]);
}

export function stageMeasure(timeline: StageTimeline, a: StageRef, b: StageRef, options: { from?: number; to?: number } = {}) {
  const { first, last } = windowIndices(timeline, options.from, options.to);
  const series: { time: number; distance: number }[] = [];
  for (let index = first; index <= last; index++) {
    const pa = refPoint(timeline, a, index), pb = refPoint(timeline, b, index);
    const boxA = refBox(timeline, a, index), boxB = refBox(timeline, b, index);
    let distance: number | undefined;
    if (pa && boxB) distance = pointBoxDistance(pa, boxB);
    else if (pb && boxA) distance = pointBoxDistance(pb, boxA);
    else if (pa && pb) distance = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
    if (distance !== undefined) series.push({ time: timeline.times[index]!, distance });
  }
  if (!series.length) throw new Error("这段时间里取不到这两个点（人不在场或名字不对），先用stageInfo确认名字和骨骼");
  const min = series.reduce((best, item) => item.distance < best.distance ? item : best), max = series.reduce((best, item) => item.distance > best.distance ? item : best);
  const stride = Math.max(1, Math.ceil(series.length / 20));
  return {
    a: a.label, b: b.label, from: round(series[0]!.time, 1), to: round(series.at(-1)!.time, 1),
    min: { distance: round(min.distance, 3), time: round(min.time, 1) }, max: { distance: round(max.distance, 3), time: round(max.time, 1) },
    start: round(series[0]!.distance, 3), end: round(series.at(-1)!.distance, 3),
    series: series.filter((_, index) => index % stride === 0).map(item => [round(item.time, 1), round(item.distance, 3)]),
    ...(timeline.partial ? { partial: timeline.partial } : {}),
    note: "距离单位米。一端是物体（或不带骨骼的人）时按包围盒算：负数表示点在盒子里面（穿进去多深）。包围盒比真实网格松，贴着桌面时可能有一两厘米出入。",
  };
}

// ---- 镜头 ----

const view = new PerspectiveCamera();
const projected = new Vector3();
function aimView(timeline: StageTimeline, index: number) {
  const position = triple(timeline.camera.position, index), target = triple(timeline.camera.target, index), focal = timeline.camera.focal[index]!;
  if (!position || !target || !Number.isFinite(focal)) return false;
  view.fov = getCameraFov(focal, timeline.aspect); view.aspect = timeline.aspect; view.near = 0.05; view.far = 5000;
  view.position.set(...position); view.up.set(0, 1, 0); view.lookAt(...target);
  const roll = timeline.camera.roll[index]!;
  if (roll) view.rotateZ(MathUtils.degToRad(roll));
  view.updateMatrixWorld(); view.updateProjectionMatrix();
  return true;
}
/** 画面坐标：x、y 在 -1～1 之内是画面里（x 向右、y 向上），behind=在机位身后。 */
function screen(at: Triple) {
  const behind = projected.set(...at).applyMatrix4(view.matrixWorldInverse).z > 0;
  projected.set(...at).project(view);
  return { x: projected.x, y: projected.y, behind };
}

function shotIndices(timeline: StageTimeline, shot: number) {
  const indices: number[] = [];
  timeline.shotAt.forEach((value, index) => { if (value === shot) indices.push(index); });
  return indices;
}
function viewDirection(timeline: StageTimeline, index: number) {
  const position = triple(timeline.camera.position, index), target = triple(timeline.camera.target, index);
  if (!position || !target) return undefined;
  const direction = new Vector3(target[0] - position[0], target[1] - position[1], target[2] - position[2]);
  return direction.lengthSq() > 1e-8 ? direction.normalize() : undefined;
}
function intervals(timeline: StageTimeline, indices: readonly number[], test: (index: number) => boolean, minimum = 0) {
  const list: [number, number][] = [];
  let start: number | undefined, previous: number | undefined;
  for (const index of [...indices, -1]) {
    const hit = index >= 0 && test(index);
    if (hit && start === undefined) start = index;
    if (!hit && start !== undefined) { list.push([timeline.times[start]!, Math.min(timeline.filmSeconds, timeline.times[previous!]! + timeline.step)]); start = undefined; }
    previous = index;
  }
  return list.filter(([from, to]) => to - from >= minimum).map(([from, to]) => [round(from, 1), round(to, 1)]);
}
function selectShots(timeline: StageTimeline, numbers?: number[]) {
  return timeline.shots.map((shot, index) => ({ shot, index })).filter(item => !numbers?.length || numbers.includes(item.shot.number));
}

export function stageCamera(timeline: StageTimeline, numbers?: number[]) {
  const people = timeline.subjects.filter(subject => subject.person);
  const shots = selectShots(timeline, numbers).map(({ shot, index }) => {
    const indices = shotIndices(timeline, index);
    if (!indices.length) return { number: shot.number, camera: shot.camera, start: round(shot.start, 1), end: round(shot.end, 1), problems: ["时间线里没有这一镜的采样"] };
    let move = 0, pan = 0, moveAt = 0, panAt = 0;
    for (let cursor = 1; cursor < indices.length; cursor++) {
      const current = indices[cursor]!, previous = indices[cursor - 1]!;
      if (current !== previous + 1) continue;
      const a = triple(timeline.camera.position, previous), b = triple(timeline.camera.position, current), da = viewDirection(timeline, previous), db = viewDirection(timeline, current);
      const span = timeline.times[current]! - timeline.times[previous]!;
      if (a && b) { const speed = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / span; if (speed > move) { move = speed; moveAt = timeline.times[current]!; } }
      if (da && db) { const speed = MathUtils.radToDeg(da.angleTo(db)) / span; if (speed > pan) { pan = speed; panAt = timeline.times[current]!; } }
    }
    const first = indices[0]!, last = indices.at(-1)!;
    const focals = indices.map(index => timeline.camera.focal[index]!).filter(Number.isFinite);
    const inside = intervals(timeline, indices, index => timeline.camera.inside[index] === 1);
    const problems: string[] = [];
    if (inside.length) problems.push(`机位在实体里（穿墙或穿家具）：${inside.map(([from, to]) => `${from}～${to}秒`).join("、")}`);
    if (pan > 90) problems.push(`摇镜最快${round(pan, 0)}°/秒（第${round(panAt, 1)}秒），超过约90°/秒会晃眼`);
    if (move > 6) problems.push(`机位移动最快${round(move, 1)}米/秒（第${round(moveAt, 1)}秒）`);
    return {
      number: shot.number, camera: shot.camera, start: round(shot.start, 1), end: round(shot.end, 1),
      focal: focals.length ? [round(Math.min(...focals), 0), round(Math.max(...focals), 0)] : null,
      from: { position: point(triple(timeline.camera.position, first)), target: point(triple(timeline.camera.target, first)) },
      to: { position: point(triple(timeline.camera.position, last)), target: point(triple(timeline.camera.target, last)) },
      maxMove: round(move), maxPan: round(pan, 0), ...(problems.length ? { problems } : {}),
    };
  });
  // 相邻两镜：机位方向和焦距都太接近=跳切；两人在画面里的左右顺序对调=越轴。
  const cuts: { from: number; to: number; problems: string[] }[] = [];
  for (let index = 1; index < timeline.shots.length; index++) {
    const before = shotIndices(timeline, index - 1).at(-1), after = shotIndices(timeline, index)[0];
    if (before === undefined || after === undefined) continue;
    const problems: string[] = [];
    const da = viewDirection(timeline, before), db = viewDirection(timeline, after);
    const fa = timeline.camera.focal[before]!, fb = timeline.camera.focal[after]!;
    const pa = triple(timeline.camera.position, before), pb = triple(timeline.camera.position, after);
    if (da && db && pa && pb && MathUtils.radToDeg(da.angleTo(db)) < 20 && Math.max(fa, fb) / Math.min(fa, fb) < 1.3 && Math.hypot(pa[0] - pb[0], pa[2] - pb[2]) < 1.5) problems.push("前后两镜角度和景别都太接近，像跳切");
    const order = (sample: number) => {
      if (!aimView(timeline, sample)) return new Map<string, number>();
      return new Map(people.flatMap(person => {
        const at = subjectPoint(timeline, person.id, sample, "head");
        if (!at) return [];
        const value = screen(at);
        return !value.behind && Math.abs(value.x) <= 1 && Math.abs(value.y) <= 1 ? [[person.name, value.x] as const] : [];
      }));
    };
    const left = order(before), right = order(after);
    const shared = [...left.keys()].filter(name => right.has(name));
    for (let a = 0; a < shared.length; a++) for (let b = a + 1; b < shared.length; b++) {
      const x = shared[a]!, y = shared[b]!;
      if (Math.sign(left.get(x)! - left.get(y)!) !== Math.sign(right.get(x)! - right.get(y)!) && Math.abs(left.get(x)! - left.get(y)!) > 0.1 && Math.abs(right.get(x)! - right.get(y)!) > 0.1) problems.push(`越轴：${x}和${y}在画面里左右对调`);
    }
    if (problems.length) cuts.push({ from: timeline.shots[index - 1]!.number, to: timeline.shots[index]!.number, problems });
  }
  return { shots, cuts, ...(timeline.partial ? { partial: timeline.partial } : {}), note: "位置和朝向是按成片时间取样的实际机位（含跟踪）；maxMove米/秒、maxPan度/秒。cuts只列有问题的切换。" };
}

export function stageFraming(timeline: StageTimeline, numbers?: number[], ids?: string[]) {
  const people = timeline.subjects.filter(subject => subject.person && (!ids?.length || ids.includes(subject.id)));
  const shots = selectShots(timeline, numbers).map(({ shot, index }) => {
    const indices = shotIndices(timeline, index);
    const rows = people.map(person => {
      const states = new Map<number, { inside: boolean; height: number; margin: number; exit: string }>();
      for (const sample of indices) {
        if (!aimView(timeline, sample)) continue;
        const head = subjectPoint(timeline, person.id, sample, "head"), feet = subjectPoint(timeline, person.id, sample, "feet");
        if (!head || !feet) continue;
        const top = screen(head), bottom = screen(feet);
        const center = { x: (top.x + bottom.x) / 2, y: (top.y + bottom.y) / 2 };
        const behind = top.behind && bottom.behind;
        const inside = !behind && Math.abs(center.x) <= 1 && Math.abs(top.y) <= 1.05 && bottom.y <= 1;
        const exit = behind ? "身后" : center.x > 1 ? "右" : center.x < -1 ? "左" : top.y < -1 ? "下" : bottom.y > 1 ? "上" : "";
        states.set(sample, { inside, height: behind ? 0 : Math.abs(top.y - bottom.y) / 2, margin: 1 - Math.max(Math.abs(center.x), Math.abs(top.y)), exit });
      }
      const seen = [...states.values()];
      const visible = seen.filter(state => state.inside);
      const problems: string[] = [];
      const firstIn = indices.findIndex(sample => states.get(sample)?.inside);
      if (visible.length && firstIn >= 0) {
        const after = indices.slice(firstIn);
        for (const [from, to] of intervals(timeline, after, sample => states.get(sample)?.inside === false, 0.3)) {
          const exit = states.get(indexAt(timeline, from!))?.exit;
          problems.push(`${from}～${to}秒出画${exit ? `（往${exit}）` : ""}`);
        }
      }
      const blocked = intervals(timeline, indices, sample => !!states.get(sample)?.inside && timeline.samples[person.id]?.occluded[sample] === 1, 0.5);
      if (blocked.length) problems.push(`脸被挡住：${blocked.map(([from, to]) => `${from}～${to}秒`).join("、")}`);
      const heights = visible.map(state => state.height);
      return {
        name: person.name, inFrame: seen.length ? round(visible.length / seen.length, 2) : 0,
        ...(heights.length ? { height: [round(Math.min(...heights), 2), round(Math.max(...heights), 2)], edge: round(Math.min(...visible.map(state => state.margin)), 2) } : {}),
        ...(problems.length ? { problems } : {}),
      };
    }).filter(row => (row.inFrame ?? 0) > 0 || row.problems);
    return { number: shot.number, camera: shot.camera, start: round(shot.start, 1), end: round(shot.end, 1), people: rows };
  });
  return { shots, ...(timeline.partial ? { partial: timeline.partial } : {}), note: "inFrame=这一镜里在画面中的时间比例；height=人从头到脚占画面高度的比例（1=顶天立地）；edge=离画面边缘最近还剩多少（0=压边）；出画只报进过画面后又出去的时段；脸被挡住按脸到机位的视线是否被场景物体挡（不算其他人）。" };
}

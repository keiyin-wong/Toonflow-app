import { createSceneViewport } from "./sceneViewport";
import type { SceneAsset, SceneDocument, Vector3Value } from "./sceneDocument";
import type { AgentToolResult } from "./singleAgent";
import { filmAspect, getCameraFov, getCameraShotAt, getProgramSegments, numberProgramSegments, type CameraFraming } from "./cameraDocument";
import { composeImageGrid } from "./exportBundle";
import { bakeStageTimeline } from "./stageTimeline";
const isPerson = (shape?: string) => /person/i.test(shape ?? "");

export type PerformancePreviewParams = { frames?: number; times?: number[]; view?: "camera" | "overview" };

export function createSceneObserver(loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal) {
  let canvas: HTMLCanvasElement | undefined;
  let viewport: ReturnType<typeof createSceneViewport> | undefined;
  let currentSignature = "";
  let viewportError = "";
  let disposed = false;
  let pending: Promise<unknown> = Promise.resolve();

  function releaseViewport() {
    viewport?.dispose();
    viewport = undefined;
    canvas?.remove();
    canvas = undefined;
    currentSignature = "";
    viewportError = "";
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    releaseViewport();
  }
  signal.addEventListener("abort", dispose, { once: true });

  function read<T>(document: SceneDocument, operationSignal: AbortSignal | undefined, consume: (value: ReturnType<typeof createSceneViewport>, operation: AbortSignal) => T | Promise<T>, release = false): Promise<T> {
    const operation = operationSignal ? AbortSignal.any([signal, operationSignal]) : signal;
    const result = pending.then(async () => {
      operation.throwIfAborted();
      if (disposed) throw new Error("场景观察会话已结束");
      let rejectAborted: (reason: unknown) => void = () => {};
      const aborted = new Promise<never>((_resolve, reject) => { rejectAborted = reject; });
      const abort = () => { rejectAborted(operation.reason); dispose(); };
      operation.addEventListener("abort", abort, { once: true });
      try {
        const signature = JSON.stringify(document);
        if (!viewport) {
          canvas = window.document.createElement("canvas");
          Object.assign(canvas.style, { position: "fixed", left: "-10000px", top: "0", width: "960px", height: "540px", pointerEvents: "none" });
          canvas.setAttribute("aria-hidden", "true");
          window.document.body.append(canvas);
          viewport = createSceneViewport(canvas, {
            document: { ...document, gridVisible: false }, loadModel, showHelpers: false, pixelRatio: 1, autoRender: false, globalFilmFormat: false,
            onSelect: () => {}, onTransform: () => {},
            onViewChange: () => {}, onError: message => { viewportError = message; },
          });
        } else if (signature !== currentSignature) viewport.sync({ ...document, gridVisible: false });
        await Promise.race([viewport.whenReady(), aborted]);
        operation.throwIfAborted();
        if (viewportError) throw new Error(viewportError);
        currentSignature = signature;
        const value = await Promise.race([Promise.resolve(consume(viewport, operation)), aborted]);
        if (viewportError) throw new Error(viewportError);
        // 拖过演绎时间的视口不再给worldObserve复用（它要看的是开场初态），下次重建。
        if (release) releaseViewport();
        return value;
      } catch (error) {
        releaseViewport();
        throw error;
      } finally { operation.removeEventListener("abort", abort); }
    });
    pending = result.catch(() => {});
    return result;
  }
  return {
    inspect: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, value => value.getLifePlanningContext()),
    observe: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, (value, operation) => captureObservation(value, document, operation)),
    preview: (document: SceneDocument, params: PerformancePreviewParams, operationSignal?: AbortSignal) => read(document, operationSignal, (value, operation) => capturePerformanceSheet(value, document, params, operation), true),
    // 烘焙会拖动演绎时间，和联系表一样用完释放视口。
    timeline: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, (value, operation) => bakeStageTimeline(value, document, operation), true),
    dispose,
  };
}

export async function inspectLifeScene(document: SceneDocument, loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal) {
  const observer = createSceneObserver(loadModel, signal);
  try { return await observer.inspect(document); } finally { observer.dispose(); }
}

export async function observeScene(document: SceneDocument, loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal): Promise<AgentToolResult> {
  const observer = createSceneObserver(loadModel, signal);
  try { return await observer.observe(document); } finally { observer.dispose(); }
}

async function captureObservation(viewport: ReturnType<typeof createSceneViewport>, document: SceneDocument, signal: AbortSignal): Promise<AgentToolResult> {
  const captured = await viewport.capture();
  const terrainQuality = viewport.getTerrainRenderQuality();
  // 载入并落地后的真实摆放：互相穿插的物体和被托在半空的物体，Agent据此平移修正。
  const placement = viewport.getPlacementReport();
  // 导航后走不到的动线路径点（比如点落在楼下地面、屋顶上，或楼梯门洞不通）。
  const routes = viewport.getRouteReport();
  const terrainNotice = terrainQuality === "basic" ? "当前设备使用轻量地貌材质，本图可核对布局与颜色，不能作为精细凹凸和反光效果的验收。" : undefined;
  const bitmap = await createImageBitmap(captured);
  try {
    signal.throwIfAborted();
    const output = window.document.createElement("canvas");
    const ratio = Math.min(1, 960 / bitmap.width, 720 / bitmap.height);
    output.width = Math.round(bitmap.width * ratio);
    output.height = Math.round(bitmap.height * ratio);
    const context = output.getContext("2d");
    if (!context) throw new Error("无法创建 Agent 场景观察画布");
    context.drawImage(bitmap, 0, 0, output.width, output.height);
    const data = output.toDataURL("image/jpeg", 0.85).split(",")[1];
    if (!data || data.length > 2 * 1024 * 1024) throw new Error("场景观察图片超过大小限制");
    signal.throwIfAborted();
    return {
      content: [
        { type: "text", text: JSON.stringify({ loaded: true, source: "browserWebGl", terrainQuality, terrainNotice, width: output.width, height: output.height, visibleObjects: document.objects.filter(object => object.visible).length, placement, routes, lifeStatus: viewport.getLifeStatus() }) },
        { type: "image", data, mimeType: "image/jpeg" },
      ],
      details: { loaded: true, source: "browserWebGl", terrainQuality, terrainNotice, placement, routes, lifeStatus: viewport.getLifeStatus() },
    };
  } finally { bitmap.close(); }
}

/**
 * ACT: 表演联系表：Agent排完表演后看不到动起来的样子（worldObserve只拍开场初态，worldRehearse只给数字）。
 * 在成片时间上取几个时刻定位演绎，每个时刻用当时在拍的机位（没有镜头或view=overview时从人群斜上方俯瞰）拍一帧，
 * 拼成一张标了秒数和镜号的网格图，同时给出每个人当时的位置。
 */
async function capturePerformanceSheet(viewport: ReturnType<typeof createSceneViewport>, document: SceneDocument, params: PerformancePreviewParams, signal: AbortSignal): Promise<AgentToolResult> {
  const range = viewport.getFilmRange();
  if (!range) throw new Error("场景里还没有演绎或镜头，先安排表演再看效果");
  const duration = Math.max(0.1, range.end - range.start);
  const count = Math.min(12, Math.max(1, params.times?.length || params.frames || 9));
  const times = (params.times?.length ? params.times.slice(0, 12) : Array.from({ length: count }, (_, index) => (index + 0.5) * duration / count))
    .map(time => Math.round(Math.min(Math.max(0, time), duration - 0.05) * 10) / 10);
  const cameras = document.cameras ?? [];
  const segments = cameras.length && params.view !== "overview" ? getProgramSegments(cameras, duration) : [];
  const numbers = segments.length ? numberProgramSegments(cameras, segments) : [];
  const people = document.objects.filter(object => object.visible && isPerson(object.asset.shape));
  const width = times.length > 9 ? 400 : times.length > 4 ? 480 : 640;
  const images: { blob: Blob; label: string }[] = [];
  const frames: { time: number; shot: number | null; people: { name: string; at: [number, number] }[] }[] = [];
  for (const time of times) {
    signal.throwIfAborted();
    viewport.seekPerformance(range.start + time, "end");
    await viewport.whenReady();
    const positions = people.map(object => ({ name: object.name, at: viewport.getSubjectPosition({ objectId: object.id, mode: "aim" }) ?? object.position }));
    const index = segments.findIndex(segment => time >= segment.start && time < segment.end);
    const camera = index >= 0 ? cameras.find(item => item.id === segments[index]!.cameraId) : undefined;
    const framing = camera ? viewport.getCameraPose(camera.id) ?? getCameraShotAt(camera, time)?.frame ?? camera.frame : overviewFraming(positions.map(item => item.at), cameras[0]?.frame);
    images.push({ blob: await viewport.capture(framing, width, "image/jpeg"), label: `${time.toFixed(1)}秒 · ${camera ? `第${numbers[index]}镜` : "俯瞰"}` });
    frames.push({ time, shot: camera ? numbers[index]! : null, people: positions.map(item => ({ name: item.name, at: [Math.round(item.at.x * 10) / 10, Math.round(item.at.z * 10) / 10] })) });
  }
  signal.throwIfAborted();
  const sheet = await composeImageGrid(images, times.length <= 4 ? 2 : times.length <= 9 ? 3 : 4);
  const bytes = new Uint8Array(await sheet.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  const data = btoa(binary);
  if (data.length > 3 * 1024 * 1024) throw new Error("表演联系表图片超过大小限制，减少frames再试");
  const details = { filmSeconds: Math.round(duration * 10) / 10, frames, note: "每格左上角是成片秒数和镜号（俯瞰=没有镜头在拍或要求了俯瞰）；people.at是[x,z]米。只是几个时刻的静帧，动作之间的过程要靠多取时刻判断；不是视觉批准。" };
  return { content: [{ type: "text", text: JSON.stringify(details) }, { type: "image", data, mimeType: "image/jpeg" }], details };
}

/** 没有镜头时的取景：从人群斜上方40°、35mm俯拍，框住所有人外扩3米；方向沿用第一台机位那一侧。 */
function overviewFraming(points: Vector3Value[], reference?: CameraFraming): CameraFraming {
  const center = points.length ? { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length + 0.9, z: points.reduce((sum, p) => sum + p.z, 0) / points.length } : { x: 0, y: 1, z: 0 };
  const radius = Math.max(5, ...points.map(p => Math.hypot(p.x - center.x, p.z - center.z) + 3));
  const azimuth = reference ? Math.atan2(reference.position.x - reference.target.x, reference.position.z - reference.target.z) : Math.PI / 4;
  const elevation = 40 * Math.PI / 180, focalLength = 35;
  const vertical = getCameraFov(focalLength) * Math.PI / 180, horizontal = 2 * Math.atan(Math.tan(vertical / 2) * filmAspect);
  const distance = radius / Math.sin(Math.min(vertical, horizontal) / 2);
  return { position: { x: center.x + Math.sin(azimuth) * Math.cos(elevation) * distance, y: center.y + Math.sin(elevation) * distance, z: center.z + Math.cos(azimuth) * Math.cos(elevation) * distance }, target: center, focalLength };
}

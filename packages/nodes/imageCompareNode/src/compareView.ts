/** 位移以画面宽高为单位，节点改变大小、在滑动与并排之间切换后仍对准同一位置。 */
export type CompareView = { scale: number; x: number; y: number };
export type CompareSize = { width: number; height: number };
type Axis = "x" | "y";

const maxScale = 32;
export const fitView: Readonly<CompareView> = { scale: 1, x: 0, y: 0 };

export function isFitView({ scale, x, y }: CompareView) {
  return scale < 1.0005 && Math.abs(x) < 0.0005 && Math.abs(y) < 0.0005;
}

export function limitView({ scale, x, y }: CompareView): CompareView {
  const limit = (scale - 1) / 2;
  return { scale, x: Math.min(limit, Math.max(-limit, x)), y: Math.min(limit, Math.max(-limit, y)) };
}

/** pointX、pointY 是指针相对画面中心的位置，缩放前后指针下的内容不动。 */
export function zoomView(view: CompareView, factor: number, pointX: number, pointY: number): CompareView {
  const scale = Math.min(maxScale, Math.max(1, view.scale * factor));
  const ratio = scale / view.scale;
  return limitView({ scale, x: pointX - (pointX - view.x) * ratio, y: pointY - (pointY - view.y) * ratio });
}

export function panView(view: CompareView, x: number, y: number): CompareView {
  return limitView({ scale: view.scale, x: view.x + x, y: view.y + y });
}

/** 图片按原比例放进画面后，占画面宽高的比例；尺寸未知时按占满计算。 */
export function getContentSize(pane: CompareSize, image?: CompareSize): CompareSize {
  if (!image?.width || !image.height) return { width: 1, height: 1 };
  const ratio = image.width * pane.height / (image.height * pane.width);
  return { width: Math.min(1, ratio), height: Math.min(1, 1 / ratio) };
}

/** 并排时每侧各有一份视图，views 只传一侧就是单独移动。图片上任意一点都能移到画面中心，再远就停住。 */
export function panViews(views: CompareView[], contents: CompareSize[], x: number, y: number): CompareView[] {
  return shiftViews(views, views.map((view, index) => getReach(view.scale, contents[index]!)), { x, y }, true);
}

/** 所有视图用同一倍数、同一指针位置缩放；其中一张到达倍数上下限时一起停住，差距保持不变。 */
export function zoomViews(views: CompareView[], contents: CompareSize[], factor: number, pointX: number, pointY: number): CompareView[] {
  const scales = views.map(view => view.scale);
  const ratio = Math.min(maxScale / Math.max(...scales), Math.max(1 / Math.min(...scales), factor));
  if (ratio === 1) return views;
  const next = views.map(view => ({
    scale: Math.min(maxScale, Math.max(1, view.scale * ratio)),
    x: pointX - (pointX - view.x) * ratio,
    y: pointY - (pointY - view.y) * ratio,
  }));
  const limits = next.map(({ scale }, index) => {
    const reach = getReach(scale, contents[index]!);
    if (ratio > 1) return reach;
    // 缩小时逐渐回到中间，缩到适应大小时正好居中。
    const { scale: before, ...offset } = views[index]!;
    const getLimit = (axis: Axis) => Math.min(reach[axis], (scale - 1) * Math.max(0.5, Math.abs(offset[axis]) / (before - 1)));
    return { x: getLimit("x"), y: getLimit("y") };
  });
  return shiftViews(next, limits, { x: 0, y: 0 }, false);
}

function getReach(scale: number, content: CompareSize) {
  return { x: scale * content.width / 2, y: scale * content.height / 2 };
}

/** 各视图移动同样的距离。至少一张仍在范围内即可，否则同步时两张会互相卡住；allowStay 表示允许停在原处。 */
function shiftViews(views: CompareView[], limits: Record<Axis, number>[], shift: Record<Axis, number>, allowStay: boolean): CompareView[] {
  const getShift = (axis: Axis) => {
    const low = Math.min(...views.map((view, index) => -limits[index]![axis] - view[axis]), ...(allowStay ? [0] : []));
    const high = Math.max(...views.map((view, index) => limits[index]![axis] - view[axis]), ...(allowStay ? [0] : []));
    return Math.min(high, Math.max(low, shift[axis]));
  };
  const x = getShift("x"), y = getShift("y");
  return views.map(view => ({ scale: view.scale, x: view.x + x, y: view.y + y }));
}

/** 节点画面的宽高比取较宽的一张，过扁或过高时限制，避免节点尺寸失控。 */
export function getStageRatio(sizes: CompareSize[]) {
  const ratios = sizes.filter(size => size.width > 0 && size.height > 0).map(size => size.width / size.height);
  return ratios.length ? Math.min(1.8, Math.max(0.8, ...ratios)) : 1.6;
}

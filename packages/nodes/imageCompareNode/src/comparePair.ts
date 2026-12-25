import type { NodeInputValue, NodeMediaValue } from "@toonflow/nodes-scaffold/values";
import { getPreviousVersion, getVersionFile, normalizeUrl, type ImageVersion } from "./imageVersions";

export type CompareSide = "a" | "b";
/** version 是固定的版本文件；省略时为“当前”，跟随来源节点的输出。 */
export type CompareChoice = { key: string; version?: string };
export type ComparePair = { a?: CompareChoice; b?: CompareChoice };
export type CompareVersions = { a?: string; b?: string };
export type CompareItem = {
  key: string;
  source: string;
  sourceHandle: string;
  label: string;
  /** 来源节点的当前图片。 */
  file?: NodeMediaValue;
  /** 来源节点保存历史版本。 */
  versioned: boolean;
  versions: ImageVersion[];
  /** 版本还没读完，或读取失败时的说明。 */
  versionStatus?: string;
};
/** 某一侧实际显示的内容。 */
export type CompareShown = { item: CompareItem; file?: NodeMediaValue; version?: string };
type SourceNode = { data?: { label?: string; handles?: { id: string; type: string; label?: string }[] } };

/** 与宿主 referenceOrder 使用同一种标识，复制节点时由宿主改写其中的来源 ID。 */
export function getCompareKey(item: { source: string; sourceHandle: string }) {
  return encodeURIComponent(JSON.stringify([item.source, item.sourceHandle]));
}

export function getCompareItems(values: NodeInputValue[], findNode: (id: string) => SourceNode | undefined, getHistory: (source: string, key: string) => Pick<CompareItem, "versioned" | "versions" | "versionStatus">): CompareItem[] {
  const unique = [...new Map(values.map(item => [getCompareKey(item), item])).entries()];
  return unique.map(([key, item]) => {
    const data = findNode(item.source)?.data;
    const label = data?.label?.trim() || item.source;
    // 同一个节点的多个输出同时连入时，用端口名区分。
    const shared = unique.filter(([, other]) => other.source === item.source).length > 1;
    const handle = data?.handles?.find(handle => handle.type === "source" && handle.id === item.sourceHandle);
    return {
      key,
      source: item.source,
      sourceHandle: item.sourceHandle,
      label: shared ? `${label} · ${handle?.label ?? item.sourceHandle}` : label,
      file: item.dataType === "IMAGE" ? item.value as NodeMediaValue : undefined,
      ...getHistory(item.source, key),
    };
  });
}

export function isSameChoice(left?: CompareChoice, right?: CompareChoice) {
  return left?.key === right?.key && left?.version === right?.version;
}

export function getCompareShown(items: CompareItem[], choice?: CompareChoice): CompareShown | undefined {
  const item = items.find(item => item.key === choice?.key);
  if (!item) return;
  return { item, version: choice!.version, file: choice!.version ? getVersionFile(choice!.version) : item.file };
}

/** 先保留仍连着的选择，空出的一侧按连线顺序补上；断开一侧不会让另一侧换边。 */
export function resolvePair(items: CompareItem[], order: (string | undefined)[], versions: CompareVersions): ComparePair {
  const getChoice = (side: CompareSide, key?: string): CompareChoice | undefined => items.some(item => item.key === key) ? { key: key!, version: versions[side] } : undefined;
  let a = getChoice("a", order[0]);
  let b = getChoice("b", order[1]);
  // 两侧都是同一张当前图片没有意义，一侧改为它的上一个版本。
  if (a && !a.version && isSameChoice(a, b)) b = undefined;
  const rest = items.filter(item => item.key !== a?.key && item.key !== b?.key);
  const getRest = () => { const item = rest.shift(); return item && { key: item.key }; };
  a ??= getRest();
  b ??= getRest();
  // 只有一张图片时，空出的一侧显示它的上一个版本；没有其他版本时留空并提示。
  const getPrevious = (choice: CompareChoice) => {
    const item = items.find(item => item.key === choice.key)!;
    const version = getPreviousVersion(item.versions, choice.version ?? item.file?.url);
    return version && { key: item.key, version: version.url };
  };
  if (a && !b) b = getPrevious(a);
  else if (b && !a) a = getPrevious(b);
  return { a, b };
}

/** 选中的内容已在另一侧时，两侧对调。 */
export function pickSide(pair: ComparePair, side: CompareSide, choice: CompareChoice): ComparePair {
  return isSameChoice(pair[side === "a" ? "b" : "a"], choice) ? { a: pair.b, b: pair.a } : { ...pair, [side]: choice };
}

/** 换掉当前图片后两侧画面不变：原来跟随当前的一侧固定为旧图片，显示新当前图片的一侧改为跟随当前。 */
export function keepShown(pair: ComparePair, key: string, former: string | undefined, next: string): ComparePair {
  const keep = (choice?: CompareChoice) => {
    if (choice?.key !== key) return choice;
    if (!choice.version) return former ? { key, version: normalizeUrl(former) } : choice;
    return choice.version === next ? { key } : choice;
  };
  return { a: keep(pair.a), b: keep(pair.b) };
}

import { reactive, watch } from "vue";
import { getMediaMimeType } from "@toonflow/node-shared/mediaTypes";
import { useNodeFiles } from "@toonflow/nodes-scaffold/workspaceFiles";
import type { NodeMediaValue } from "@toonflow/nodes-scaffold/values";

/** time 取自生成文件名中的时间；替换上传的图片和旧版本的文件名没有时间。 */
export type ImageVersion = { url: string; time?: string };
type VersionSource = { id: string; current?: string };

export function normalizeUrl(url: string) { return url.replaceAll("\\", "/"); }

export function getVersionFile(url: string): NodeMediaValue {
  return { url, mimeType: getMediaMimeType({ name: url, type: "" }) ?? "image/png" };
}

export function getImageVersion(url: string): ImageVersion {
  const match = /(?:^|\/)image_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_[^/]*$/.exec(url);
  return { url, time: match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}` : undefined };
}

/** 界面上的短时间，今年的省略年份；没有时间的可看图片或悬停查看文件名。 */
export function getVersionLabel({ time }: ImageVersion) {
  if (!time) return "无时间";
  return time.startsWith(`${new Date().getFullYear()}-`) ? time.slice(5, 16) : time.slice(0, 16);
}

export function getVersionTitle({ url, time }: ImageVersion) {
  const name = url.split("/").at(-1)!;
  return time ? `${time}\n${name}` : `没有生成时间\n${name}`;
}

/** 从旧到新。没有时间的排在最前，因为无法判断先后。 */
export function sortVersions(urls: Iterable<string>): ImageVersion[] {
  return [...urls].map(getImageVersion).sort((left, right) =>
    Number(!!left.time) - Number(!!right.time) || left.url.split("/").at(-1)!.localeCompare(right.url.split("/").at(-1)!, "zh-CN", { numeric: true }));
}

/** url 的上一个版本；已是最早的则取下一个，没有时间可比时取最新的一个。 */
export function getPreviousVersion(versions: ImageVersion[], url?: string): ImageVersion | undefined {
  if (!url) return;
  const index = versions.findIndex(version => version.url === normalizeUrl(url));
  if (index < 0 || !versions[index]!.time) return versions.filter((_version, other) => other !== index).at(-1);
  return versions[index - 1] ?? versions[index + 1];
}

/** 版本就是来源节点“历史记录”列出的文件：assets/<节点 ID> 下的图片，再加上当前结果。 */
export function useImageVersions(getSources: () => VersionSource[]) {
  const files = useNodeFiles();
  const listed = reactive<Record<string, string[]>>({});
  // 副本节点的当前图片可能在原节点目录中，换成别的版本后仍要能选回来。
  const former = reactive<Record<string, string[]>>({});
  const errors = reactive<Record<string, string>>({});
  const requests = new Map<string, number>();

  async function load(id: string) {
    const request = (requests.get(id) ?? 0) + 1;
    requests.set(id, request);
    try {
      const { entries } = await files.getWorkspaceFiles().list(`assets/${id}`).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
        if (error.response?.data?.data?.code !== "ENOENT") throw error;
        return { entries: [] };
      });
      if (requests.get(id) !== request) return;
      listed[id] = entries.filter(entry => entry.type === "file" && getMediaMimeType({ name: entry.name, type: "" })?.startsWith("image/")).map(entry => normalizeUrl(entry.path));
      delete errors[id];
    } catch (error) {
      if (requests.get(id) !== request) return;
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
      errors[id] = message || (error instanceof Error && error.message) || "历史版本读取失败";
    }
  }

  watch(() => JSON.stringify(getSources()), () => {
    for (const { id, current } of getSources()) {
      const url = current && normalizeUrl(current);
      if (url && !url.startsWith(`assets/${id}/`) && !former[id]?.includes(url)) former[id] = [...former[id] ?? [], url];
      void load(id);
    }
  }, { immediate: true });

  return {
    /** pinned 是已固定的版本，即使不在目录中也列出，便于选回或看到失效提示。 */
    getVersions(id: string, pinned: string[] = []): ImageVersion[] {
      const source = getSources().find(source => source.id === id);
      if (!source || !listed[id]) return [];
      return sortVersions(new Set([...listed[id], ...former[id] ?? [], ...pinned, ...source.current ? [normalizeUrl(source.current)] : []]));
    },
    getError: (id: string) => errors[id],
    isLoaded: (id: string) => !!listed[id] || !!errors[id],
    refresh() { for (const { id } of getSources()) void load(id); },
  };
}

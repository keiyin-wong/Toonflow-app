// 嵌套剪辑工程：`src` 为另一个剪辑工程（.json）的视频片段。预览与导出前先把被嵌套工程渲染成缓存 MP4（见 media.ts 的 nest），
// 之后按普通视频片段处理；文件里只记工程路径，被嵌套工程改了，缓存随内容哈希换新。

import type { VideoClip, VideoDoc } from "./types";

export const isNestedPath = (path: string) => /\.json$/i.test(path);
export const isNested = (clip: Pick<VideoClip, "kind" | "src">) => clip.kind === "video" && isNestedPath(clip.src);
export const nestedPaths = (doc: VideoDoc) => [...new Set(doc.clips.filter(isNested).map(clip => clip.src))];

/**
 * 把 `path` 嵌进 `from` 是否成环：沿被嵌套工程逐层往下找 `from`，找到时返回经过的工程（含首尾），否则 null。
 * `read` 读不到的工程跳过；与 `from` 无关的旧环不报，只防止死循环。
 */
export async function nestChain(read: (path: string) => Promise<VideoDoc | null>, from: string, path: string, chain = [from]): Promise<string[] | null> {
  if (path === from) return [...chain, path];
  if (chain.includes(path)) return null;
  const doc = await read(path);
  for (const child of doc ? nestedPaths(doc) : []) {
    const found = await nestChain(read, from, child, [...chain, path]);
    if (found) return found;
  }
  return null;
}

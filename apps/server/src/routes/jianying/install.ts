import { Router } from "express";
import { z } from "zod";
import { cp, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

/** 剪映专业版与 CapCut 桌面版的默认草稿目录（Windows）。 */
function draftRoots() {
  const local = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !local) return [];
  return [
    join(local, "JianyingPro", "User Data", "Projects", "com.lveditor.draft"),
    join(local, "CapCut", "User Data", "Projects", "com.lveditor.draft"),
  ];
}

/** 把草稿加进草稿目录的 root_meta_info.json（剪映首页的草稿列表）；剪映运行中会以它自己的为准，重启后可见。 */
async function register(root: string, target: string, meta: Record<string, unknown>) {
  const listPath = join(root, "root_meta_info.json");
  const list = JSON.parse(await readFile(listPath, "utf8"));
  if (!Array.isArray(list.all_draft_store)) return;
  await writeFile(`${listPath}.toonflow.bak`, JSON.stringify(list));
  const sample = list.all_draft_store[0] ?? {};
  const fold = target.replace(/\\/g, "/");
  list.all_draft_store.unshift({
    ...sample,
    draft_id: meta.draft_id, draft_name: basename(target), draft_fold_path: fold, draft_root_path: root.replace(/\\/g, "/"),
    draft_json_file: `${fold}/draft_content.json`, draft_cover: "", tm_draft_create: meta.tm_draft_create, tm_draft_modified: meta.tm_draft_modified,
    tm_duration: meta.tm_duration, draft_timeline_materials_size: 0, draft_is_invisible: false,
  });
  if (typeof list.draft_ids === "number") list.draft_ids = list.all_draft_store.length;
  await writeFile(listPath, JSON.stringify(list));
}

const fields = { directory: z.string().min(1).max(4096), path: z.string().min(1).max(4096) };

// 把工作区里导出的剪映草稿文件夹复制到本机剪映（和 CapCut）的草稿目录；同名草稿加序号，不覆盖。
export default Router().post("/", validateFields(fields), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { path: source } = await u.workspaceFile.resolveWorkspaceFile(req, req.body.directory, req.body.path);
  if (!(await stat(join(source, "draft_content.json")).catch(() => null))) throw Object.assign(new Error("不是剪映草稿文件夹"), { status: 400 });
  const installed: string[] = [];
  for (const root of draftRoots()) {
    if (!(await stat(root).catch(() => null))?.isDirectory()) continue;
    let target = join(root, basename(source));
    for (let index = 2; await stat(target).catch(() => null); index++) target = join(root, `${basename(source)} (${index})`);
    await cp(source, target, { recursive: true, errorOnExist: true });
    // 草稿元数据记录自身所在位置，剪映据此列出草稿。
    const metaPath = join(target, "draft_meta_info.json");
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    await writeFile(metaPath, JSON.stringify({ ...meta, draft_fold_path: target.replace(/\\/g, "/"), draft_root_path: root.replace(/\\/g, "/"), draft_name: basename(target) }));
    await register(root, target, meta).catch(() => {});
    installed.push(target);
  }
  res.json(success({ installed, roots: draftRoots() }));
});

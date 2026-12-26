import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import express from "express";
import type { Request, Response, NextFunction } from "express";
import {
  appendTrashLog, moveUnusedFilesToTrash, sweepProjectTrash,
  trashRetentionMs, type ShareClock, type TrashProject,
} from "../src/utils/share/trash";

// 在导入 conf 与 host.ts 之前锁定独立临时数据目录，确保全程使用真实 host.ts 且绝不触碰用户 data/ 目录。
const hostDataDir = join(tmpdir(), `tf-share-real-host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
mkdirSync(hostDataDir, { recursive: true });
process.env.TOONFLOW_DATA_DIR = hostDataDir;

const sharePassword = "test-share-password-123";
const tempDirs: string[] = [];

function makeTempDir(prefix: string) {
  const dir = join(tmpdir(), `tf-trash-test-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

function sha256(content: string | Buffer) {
  return createHash("sha256").update(content).digest("hex");
}

function makeCanvasDoc(nodes: { id: string; data?: Record<string, unknown> }[]) {
  const entries: Record<string, string> = {
    toonflowCanvas: "true",
    "nodes#": JSON.stringify(nodes.map(n => n.id)),
    "edges#": "[]",
  };
  for (const node of nodes) {
    entries[`nodes/${node.id}`] = JSON.stringify({ id: node.id, type: "remote-imageNode", position: { x: 0, y: 0 }, data: node.data ?? {} });
  }
  return entries;
}

function makeVideoDoc(clips: { id: string; src: string; lut?: { src: string; amount: number } }[]) {
  const entries: Record<string, string> = {
    toonflowVideo: "true",
    "clips#": JSON.stringify(clips.map(c => c.id)),
  };
  for (const clip of clips) entries[`clips/${clip.id}`] = JSON.stringify(clip);
  return entries;
}

function makeFakeBlend(paths: string[], compression: "none" | "gzip" | "zstd" = "none") {
  const parts: Buffer[] = [Buffer.from("BLENDER-v402\0\0\0\0IM\0\0", "binary")];
  for (const p of paths) {
    parts.push(Buffer.from(`\0\0\0\0${p}\0\0\0\0`, "utf8"));
  }
  const raw = Buffer.concat(parts);
  if (compression === "gzip") return gzipSync(raw);
  if (compression === "zstd") return zstdCompressSync(raw);
  return raw;
}

function createFakeClock(startWall = 1_700_000_000_000, startMono = 10_000) {
  let wall = startWall;
  let mono = startMono;
  const clock: ShareClock = { now: () => wall, monotonic: () => mono };
  return {
    clock,
    advance(ms: number) { wall += ms; mono += ms; },
    jumpWall(ms: number) { wall += ms; },
  };
}

const [{ default: conf }, host, client, { errorFromCause }] = await Promise.all([
  import("../src/utils/conf"),
  import("../src/utils/share/host"),
  import("../src/utils/share/client"),
  import("../src/lib/responseFormat"),
]);
const [
  createRoute, joinRoute, opsRoute, removeDocRoute, renameDocRoute,
  manifestRoute, getFileRoute, putFileRoute, trashFileRoute,
  listTrashRoute, restoreTrashRoute,
] = await Promise.all([
  import("../src/routes/share/projects/create"),
  import("../src/routes/share/join"),
  import("../src/routes/share/ops"),
  import("../src/routes/share/docs/remove"),
  import("../src/routes/share/docs/rename"),
  import("../src/routes/share/files/manifest"),
  import("../src/routes/share/files/get"),
  import("../src/routes/share/files/put"),
  import("../src/routes/share/files/trash"),
  import("../src/routes/share/trash/list"),
  import("../src/routes/share/trash/restore"),
]);

let serverUrl = "";
let closeServer: () => Promise<void> = async () => {};

const authHeaders = { "x-toonflow-share-key": encodeURIComponent(sharePassword) };

async function uploadToRealHost(projectId: string, relPath: string, content: string | Buffer, options?: { hash?: string; omitHash?: boolean }) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  const params = new URLSearchParams({ projectId, path: relPath });
  if (!options?.omitHash) params.set("hash", options?.hash ?? sha256(buf));
  const res = await fetch(`${serverUrl}/api/share/files/put?${params}`, {
    method: "PUT",
    headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
    body: buf,
  });
  const body = await res.json() as { code: number; data: unknown; message?: string };
  return { status: res.status, body };
}

beforeAll(async () => {
  conf.set("settings", {
    share: {
      hostEnabled: true,
      hostPassword: sharePassword,
      password: sharePassword,
    },
  });
  const app = express();
  app.use(express.json({ limit: "50mb" }));
  app.use("/api/share/projects/create", createRoute.default);
  app.use("/api/share/join", joinRoute.default);
  app.use("/api/share/ops", opsRoute.default);
  app.use("/api/share/docs/remove", removeDocRoute.default);
  app.use("/api/share/docs/rename", renameDocRoute.default);
  app.use("/api/share/files/manifest", manifestRoute.default);
  app.use("/api/share/files/get", getFileRoute.default);
  app.use("/api/share/files/put", putFileRoute.default);
  app.use("/api/share/files/trash", trashFileRoute.default);
  app.use("/api/share/trash/list", listTrashRoute.default);
  app.use("/api/share/trash/restore", restoreTrashRoute.default);
  app.use((err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const body = errorFromCause(err);
    res.status(body.code).json(body);
  });

  const srv = await new Promise<ReturnType<typeof app.listen>>(resolveListen => {
    const instance = app.listen(0, "127.0.0.1", () => resolveListen(instance));
  });
  const addr = srv.address() as { port: number };
  serverUrl = `http://127.0.0.1:${addr.port}`;
  closeServer = () => new Promise<void>(done => srv.close(() => done()));
});

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

afterAll(async () => {
  await closeServer();
  try { rmSync(hostDataDir, { recursive: true, force: true }); } catch {}
});

describe("真实 host.ts 评审问题 1–6 与 .blend 外部链接保护", () => {
  test("(1) 删除 ref.png 后新增未引用的同名新 ref.png 不会丢失，旧版相同哈希重传仍被忽略", async () => {
    const { id } = await host.createProject("fix1", { "画布1.json": makeCanvasDoc([]) });
    const oldContent = "old-ref-v1";
    const newContent = "brand-new-ref-v2";
    const oldHash = sha256(oldContent);
    const newHash = sha256(newContent);

    await uploadToRealHost(id, "ref.png", oldContent);
    const trashed = await host.trashFiles(id, { paths: ["ref.png"], reason: "fileDelete", actor: "阿明" });
    expect(trashed.trashed).toEqual(["ref.png"]);

    // 1a. 旧版客户端重传已删除且无引用的相同哈希旧版本 -> 静默吸收，不带回活跃区
    const staleUpload = await uploadToRealHost(id, "ref.png", oldContent);
    expect(staleUpload.status).toBe(200);
    expect((await host.fileManifest(id))["ref.png"]).toBeUndefined();

    // 1b. 新增一个全新内容（不同哈希）且尚未被引用的 ref.png -> 服务器正常接收保存！
    const clientDir = makeTempDir("fix1-client");
    writeFileSync(join(clientDir, "toonflowShare.json"), JSON.stringify({ id, name: "fix1", server: serverUrl }));
    writeFileSync(join(clientDir, "画布1.json"), JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [] }));
    writeFileSync(join(clientDir, "ref.png"), newContent);

    // 即使客户端先 pushFiles 再多次 startSync，唯一副本绝不被删且成功同步到服务器
    await client.pushFiles(clientDir, ["ref.png"]);
    expect((await host.fileManifest(id))["ref.png"]?.hash).toBe(newHash);
    expect(readFileSync(join(hostDataDir, "share", id, "files/ref.png"), "utf8")).toBe(newContent);

    client.startSync(clientDir);
    expect((await client.waitSync(clientDir))?.error).toBe("");
    client.startSync(clientDir);
    expect((await client.waitSync(clientDir))?.error).toBe("");
    expect(existsSync(join(clientDir, "ref.png"))).toBe(true);
    expect(readFileSync(join(clientDir, "ref.png"), "utf8")).toBe(newContent);

    // 1c. 即使先离线新增同名不同内容文件、直接走 startSync（未先 push），也绝不删除，而是直接上传！
    const { id: id2 } = await host.createProject("fix1-sync-direct", { "画布1.json": makeCanvasDoc([]) });
    await uploadToRealHost(id2, "ref.png", oldContent);
    await host.trashFiles(id2, { paths: ["ref.png"], reason: "fileDelete" });
    const clientDir2 = makeTempDir("fix1-client2");
    writeFileSync(join(clientDir2, "toonflowShare.json"), JSON.stringify({ id: id2, name: "fix1-sync-direct", server: serverUrl }));
    writeFileSync(join(clientDir2, "画布1.json"), JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [] }));
    writeFileSync(join(clientDir2, "ref.png"), newContent);

    // 收到旧哈希的 fileTrashed 清理事件时，本地内容不同绝不删除！
    const cleanupRes = await client.cleanupTrashedLocalFiles(clientDir2, [{ path: "ref.png", hash: oldHash }]);
    expect(cleanupRes.removed).toEqual([]);
    expect(cleanupRes.kept).toEqual(["ref.png"]);
    expect(existsSync(join(clientDir2, "ref.png"))).toBe(true);

    client.startSync(clientDir2);
    expect((await client.waitSync(clientDir2))?.error).toBe("");
    expect(existsSync(join(clientDir2, "ref.png"))).toBe(true);
    expect(readFileSync(join(clientDir2, "ref.png"), "utf8")).toBe(newContent);
    expect((await host.fileManifest(id2))["ref.png"]?.hash).toBe(newHash);
  });

  test("(2) 40 次并发双删同一文件不破坏回收站副本；缺失源文件绝不替换已有回收站条目", async () => {
    const { id } = await host.createProject("fix2", { "画布1.json": makeCanvasDoc([]) });
    const projectDir = join(hostDataDir, "share", id);

    for (let i = 0; i < 40; i++) {
      const rel = `assets/dup/file-${i}.png`;
      const content = `payload-${i}`;
      await uploadToRealHost(id, rel, content);

      const [r1, r2] = await Promise.all([
        host.trashFiles(id, { paths: [rel], reason: "nodeDelete" }),
        host.trashFiles(id, { paths: [rel], reason: "nodeDelete" }),
      ]);
      expect(r1.trashed.length + r2.trashed.length).toBe(1);

      const list = await host.listTrash(id);
      const entry = list.items.find(item => item.path === rel);
      expect(entry).toBeDefined();
      const physical = join(projectDir, "trash", entry!.trashId);
      expect(existsSync(physical)).toBe(true);
      expect(readFileSync(physical, "utf8")).toBe(content);
    }

    // 缺失源文件绝不替换或删掉已有回收站条目：
    const rel = "assets/missing/target.png";
    await uploadToRealHost(id, rel, "saved-v1");
    await host.trashFiles(id, { paths: [rel], reason: "nodeDelete" });
    const beforeTrash = (await host.listTrash(id)).items.find(item => item.path === rel)!;
    // 上传 v2 后模拟磁盘上 files/target.png 意外缺失，再尝试删除 -> 跳过且绝不碰 v1 的回收站物理文件！
    await uploadToRealHost(id, rel, "v2-missing-on-disk");
    rmSync(join(projectDir, "files", ...rel.split("/")), { force: true });
    const missingRes = await host.trashFiles(id, { paths: [rel], reason: "nodeDelete" });
    expect(missingRes.trashed).toEqual([]);
    expect(existsSync(join(projectDir, "trash", beforeTrash.trashId))).toBe(true);
    expect(readFileSync(join(projectDir, "trash", beforeTrash.trashId), "utf8")).toBe("saved-v1");
  });

  test("(3) 识别紧邻中文、@、空格、圆括号、方括号与自定义目录路径；不确定时保留", async () => {
    const { id } = await host.createProject("fix3", {
      "画布1.json": makeCanvasDoc([
        {
          id: "promptNode",
          data: {
            prompt: [
              "请看assets/gone/chinese-adj.png作为主图，",
              "参考@assets/gone/at-mention.png和@custom/无前缀 (1).png，",
              "还有assets/gone/my file (1).png与assets/gone/shot [02] (final).jpg，",
              "以及请参考自定义目录/角色 (1) [终版].png，效果更好。",
            ].join(""),
          },
        },
      ]),
    });

    await uploadToRealHost(id, "notes.md", "说明图见 ![镜头](assets/gone/md pic (1).png)");
    const protectedFiles = [
      "assets/gone/chinese-adj.png",
      "assets/gone/at-mention.png",
      "custom/无前缀 (1).png",
      "assets/gone/my file (1).png",
      "assets/gone/shot [02] (final).jpg",
      "自定义目录/角色 (1) [终版].png",
      "assets/gone/md pic (1).png",
    ];
    for (const file of protectedFiles) await uploadToRealHost(id, file, `data:${file}`);
    await uploadToRealHost(id, "assets/gone/really-unused.png", "unused");

    const res = await host.trashFiles(id, {
      paths: [...protectedFiles, "assets/gone/really-unused.png"],
      reason: "nodeDelete",
    });
    expect(res.blocked).toBeUndefined();
    expect(res.trashed).toEqual(["assets/gone/really-unused.png"]);
    expect(res.kept.sort()).toEqual([...protectedFiles].sort());
  });

  test("(4) 先持久化移动意图再移动，重启时自动修复崩溃中断的移动与恢复", async () => {
    const { id } = await host.createProject("fix4-crash", { "画布1.json": makeCanvasDoc([]) });
    await uploadToRealHost(id, "assets/c1/moved.png", "moved-bytes");
    await uploadToRealHost(id, "assets/c1/notMoved.png", "still-active-bytes");
    await uploadToRealHost(id, "assets/c1/restoring.png", "restore-bytes");
    await host.trashFiles(id, { paths: ["assets/c1/restoring.png"], reason: "nodeDelete" });

    const projectDir = join(hostDataDir, "share", id);
    const projectJsonPath = join(projectDir, "project.json");
    const raw = JSON.parse(readFileSync(projectJsonPath, "utf8")) as TrashProject;

    // 构造 3 种崩溃瞬间状态写入磁盘，再启动全新子进程加载真实 host.ts 验证自动修复：
    const movedTrashId = "crash-trash-after-rename";
    const notMovedTrashId = "crash-trash-before-rename";
    const restoringEntry = Object.values(raw.trash).find(item => item.path === "assets/c1/restoring.png")!;

    // (a) rename 已完成但最终 save 未落盘：物理文件在 trash/，project.json 仍在 files/
    mkdirSync(join(projectDir, "trash"), { recursive: true });
    writeFileSync(join(projectDir, "trash", movedTrashId), readFileSync(join(projectDir, "files/assets/c1/moved.png")));
    rmSync(join(projectDir, "files/assets/c1/moved.png"));

    // (b) rename 尚未发生就崩溃：物理文件仍在 files/
    // (c) restore 的 rename 尚未发生就崩溃：物理文件仍在 trash/
    raw.pendingMoves = [
      {
        kind: "trash",
        path: "assets/c1/moved.png",
        trashId: movedTrashId,
        entry: {
          path: "assets/c1/moved.png", trashId: movedTrashId, ...raw.files["assets/c1/moved.png"]!,
          trashedAt: Date.now() - 1000, elapsedMs: 0, lastTickAt: Date.now() - 1000, actionId: "crash-act-1", reason: "nodeDelete",
        },
      },
      {
        kind: "trash",
        path: "assets/c1/notMoved.png",
        trashId: notMovedTrashId,
        entry: {
          path: "assets/c1/notMoved.png", trashId: notMovedTrashId, ...raw.files["assets/c1/notMoved.png"]!,
          trashedAt: Date.now() - 1000, elapsedMs: 0, lastTickAt: Date.now() - 1000, actionId: "crash-act-2", reason: "nodeDelete",
        },
      },
      {
        kind: "restore",
        path: "assets/c1/restoring.png",
        trashId: restoringEntry.trashId,
        entry: restoringEntry,
        nextInfo: { size: restoringEntry.size, hash: restoringEntry.hash, version: restoringEntry.version + 1, updatedAt: Date.now() },
        reason: "manualRestore",
      },
    ];
    writeFileSync(projectJsonPath, JSON.stringify(raw));

    // 启动全新进程导入真实 host.ts（模拟服务器重启后首次加载），验证自动修复 + 可恢复！
    const hostModuleUrl = resolve(import.meta.dirname, "../src/utils/share/host.ts");
    const script = `
      const host = await import(${JSON.stringify(hostModuleUrl)});
      const manifest = await host.fileManifestWithTrash(${JSON.stringify(id)});
      const filesBeforeRestore = Object.keys(manifest.files).sort();
      const trash = await host.listTrash(${JSON.stringify(id)});
      const restored = await host.restoreTrash(${JSON.stringify(id)}, { paths: ["assets/c1/moved.png"] });
      console.log(JSON.stringify({
        files: filesBeforeRestore,
        trashPaths: trash.items.map(i => i.path),
        restored: restored.restored,
      }));
    `;
    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: resolve(import.meta.dirname, ".."),
      env: { ...process.env, TOONFLOW_DATA_DIR: hostDataDir },
    });
    expect(proc.exitCode).toBe(0);
    const out = JSON.parse(proc.stdout.toString().trim()) as { files: string[]; trashPaths: string[]; restored: string[] };
    expect(out.files).toEqual(["assets/c1/notMoved.png", "assets/c1/restoring.png"]);
    expect(out.trashPaths).toEqual(["assets/c1/moved.png"]);
    expect(out.restored).toEqual(["assets/c1/moved.png"]);
    expect(readFileSync(join(projectDir, "files/assets/c1/moved.png"), "utf8")).toBe("moved-bytes");
    expect(readFileSync(join(projectDir, "files/assets/c1/notMoved.png"), "utf8")).toBe("still-active-bytes");
    expect(readFileSync(join(projectDir, "files/assets/c1/restoring.png"), "utf8")).toBe("restore-bytes");
    const repairedJson = JSON.parse(readFileSync(projectJsonPath, "utf8")) as TrashProject;
    expect(repairedJson.pendingMoves).toBeUndefined();
  });

  test("(5) 30 次并发删除检查与启用文件（applyOps）不会把刚用上的文件留在回收站", async () => {
    const { id } = await host.createProject("fix5", { "画布1.json": makeCanvasDoc([]) });
    const member = await host.join(id, "阿明", "#409eff");

    // 放一个较大文本文件拉长引用扫描耗时，专门放大竞态窗口
    await uploadToRealHost(id, "big-notes.txt", "普通说明文字\n".repeat(4000));

    for (let i = 0; i < 30; i++) {
      const nodeId = `raceNode${i}`;
      const rel = `assets/${nodeId}/img.png`;
      await uploadToRealHost(id, rel, `race-img-${i}`);

      const nodeJson = JSON.stringify({
        id: nodeId,
        type: "remote-imageNode",
        position: { x: 0, y: 0 },
        data: { outputs: { image: { dataType: "IMAGE", value: { url: rel } } } },
      });

      // 并发发起：一边试图删除该未引用文件，一边通过 applyOps 把节点与该文件加入画布
      await Promise.all([
        host.trashFiles(id, { paths: [rel], reason: "nodeDelete" }),
        host.applyOps(member.token, "画布1.json", [{ k: `nodes/${nodeId}`, v: nodeJson }], i + 1),
      ]);

      // 无论先后顺序，最终文件必须处于活跃区且物理可读！
      const files = await host.fileManifest(id);
      expect(files[rel]).toBeDefined();
      expect(readFileSync(join(hostDataDir, "share", id, "files", ...rel.split("/")), "utf8")).toBe(`race-img-${i}`);
    }
    host.leave(member.token);
  });

  test("(6a) 迟到局部编辑不重建已删除画布且不阻塞后续删除；(6b) 同名新上传保留旧回收站版本满 14 天", async () => {
    const { id } = await host.createProject("fix6", {
      "画布1.json": makeCanvasDoc([{ id: "n1", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n1/a.png" } } } } }]),
      "画布2.json": makeCanvasDoc([]),
    });
    const memberA = await host.join(id, "阿明", "#409eff");
    const memberB = await host.join(id, "小美", "#67c23a");
    await uploadToRealHost(id, "assets/n1/a.png", "v1-data");
    await uploadToRealHost(id, "assets/n2/unused.png", "unused-data");

    // 6a: A 删除画布1，B 随后发来迟到的局部节点移动 ops -> 不得重建画布1，也不得阻塞后续文件删除！
    await host.removeDoc(memberA.token, "画布1.json");
    await host.applyOps(memberB.token, "画布1.json", [
      { k: "nodes/n1", v: JSON.stringify({ id: "n1", position: { x: 99, y: 88 }, data: {} }) },
    ], 1);

    // 再次删除其他未引用文件必须成功（绝不能报「无法识别文档类型标记：画布1.json」）
    const afterLateEdit = await host.trashFiles(id, { paths: ["assets/n2/unused.png"], reason: "nodeDelete" });
    expect(afterLateEdit.blocked).toBeUndefined();
    expect(afterLateEdit.trashed).toEqual(["assets/n2/unused.png"]);

    // 正常新建画布（带 toonflowCanvas: "true"）仍可创建
    await host.applyOps(memberB.token, "新画布.json", [
      { k: "toonflowCanvas", v: "true" },
      { k: "nodes#", v: "[]" },
      { k: "edges#", v: "[]" },
    ], 2);
    const joinedCheck = await host.join(id, "检查员", "#e6a23c");
    expect(joinedCheck.docs["画布1.json"]).toBeUndefined();
    expect(joinedCheck.docs["新画布.json"]).toBeDefined();
    host.leave(joinedCheck.token);

    // 6b: 删除同名文件 v1 -> 上传在用的同名新文件 v2 -> v1 仍留在回收站并保持物理文件完好！
    const trashV1 = await host.trashFiles(id, { paths: ["assets/n1/a.png"], reason: "nodeDelete" });
    expect(trashV1.trashed).toEqual(["assets/n1/a.png"]);
    const v1Entry = (await host.listTrash(id)).items.find(item => item.path === "assets/n1/a.png")!;
    expect(v1Entry).toBeDefined();

    // 把 assets/n1/a.png 重新挂到画布2，上传全新的 v2 内容
    await host.applyOps(memberA.token, "画布2.json", [
      { k: "nodes/keepV2", v: JSON.stringify({ id: "keepV2", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n1/a.png" } } } } }) },
    ], 1);
    await uploadToRealHost(id, "assets/n1/a.png", "v2-data");

    // 关键断言：v1 在回收站里依然存在且物理文件未被抹掉！
    const trashAfterV2Upload = await host.listTrash(id);
    const keptV1 = trashAfterV2Upload.items.find(item => item.trashId === v1Entry.trashId);
    expect(keptV1).toBeDefined();
    expect(readFileSync(join(hostDataDir, "share", id, "trash", v1Entry.trashId), "utf8")).toBe("v1-data");
    expect(readFileSync(join(hostDataDir, "share", id, "files/assets/n1/a.png"), "utf8")).toBe("v2-data");

    // 删掉画布2对它的引用再删 v2 -> 回收站里同时保留 v1 和 v2 两个版本！
    await host.applyOps(memberA.token, "画布2.json", [{ k: "nodes/keepV2", v: null }], 2);
    await host.trashFiles(id, { paths: ["assets/n1/a.png"], reason: "nodeDelete" });
    const bothVersions = (await host.listTrash(id)).items.filter(item => item.path === "assets/n1/a.png");
    expect(bothVersions.length).toBe(2);
    expect(bothVersions.map(item => item.hash).sort()).toEqual([sha256("v1-data"), sha256("v2-data")].sort());

    // 模拟时钟测试两版各自独立保留满 14 天：先推进 13 天（都保留），再推进 2 天（到期才删）
    const projectDir = makeTempDir("multiVersion14d");
    const fc = createFakeClock();
    const proj: TrashProject = { id: "mv-14d", docs: { "画布1.json": makeCanvasDoc([]) }, files: {}, trash: {}, tombstones: {}, trashLog: [] };
    const putLocal = (rel: string, data: string) => {
      const full = join(projectDir, "files", ...rel.split("/"));
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, data);
      proj.files[rel] = { size: data.length, hash: sha256(data), version: 1, updatedAt: fc.clock.now() };
    };
    putLocal("same.png", "ver-1");
    await moveUnusedFilesToTrash(proj, projectDir, { paths: ["same.png"], reason: "delete1" }, fc.clock);
    const runtime = new Map<string, { wall: number; mono: number }>();
    await sweepProjectTrash(proj, projectDir, runtime, { clock: fc.clock });

    fc.advance(5 * 24 * 60 * 60 * 1000); // Day 5 删除 ver-2
    putLocal("same.png", "ver-2");
    await moveUnusedFilesToTrash(proj, projectDir, { paths: ["same.png"], reason: "delete2" }, fc.clock);
    await sweepProjectTrash(proj, projectDir, runtime, { clock: fc.clock });
    expect(Object.keys(proj.trash).length).toBe(2);

    fc.advance(9 * 24 * 60 * 60 * 1000); // Day 14：ver-1 满 14 天被清理，ver-2 才 9 天必须保留！
    const day14 = await sweepProjectTrash(proj, projectDir, runtime, { clock: fc.clock });
    expect(day14.purged).toEqual(["same.png"]);
    expect(Object.values(proj.trash).map(e => e.hash)).toEqual([sha256("ver-2")]);

    fc.advance(5 * 24 * 60 * 60 * 1000); // Day 19：ver-2 满 14 天后才清理
    const day19 = await sweepProjectTrash(proj, projectDir, runtime, { clock: fc.clock });
    expect(day19.purged).toEqual(["same.png"]);
    expect(Object.keys(proj.trash).length).toBe(0);

    host.leave(memberA.token);
    host.leave(memberB.token);
  });

  test("(.blend 保护) 活跃 .blend（未压缩/gzip/zstd）外部链接的图片被保护；损坏 .blend 中止删除", async () => {
    const { id } = await host.createProject("fix-blend", {
      "画布1.json": makeCanvasDoc([
        { id: "blendA", data: { blender: { path: "assets/blendA/scene.blend" } } },
        { id: "blendB", data: { blender: { path: "assets/blendB/scene-gz.blend" } } },
        { id: "blendC", data: { blender: { path: "assets/blendC/scene-zstd.blend" } } },
      ]),
    });

    await uploadToRealHost(id, "assets/blendA/scene.blend", makeFakeBlend(["//../gone/relTex (1).png"], "none"));
    await uploadToRealHost(id, "assets/blendB/scene-gz.blend", makeFakeBlend(["assets/gone/projTex.jpg"], "gzip"));
    await uploadToRealHost(id, "assets/blendC/scene-zstd.blend", makeFakeBlend(["C:\\Users\\artist\\myProj\\assets\\gone\\absTex [v2].exr"], "zstd"));

    await uploadToRealHost(id, "assets/gone/relTex (1).png", "rel-tex");
    await uploadToRealHost(id, "assets/gone/projTex.jpg", "proj-tex");
    await uploadToRealHost(id, "assets/gone/absTex [v2].exr", "abs-tex");
    await uploadToRealHost(id, "assets/gone/orphan.png", "orphan-tex");

    const res = await host.trashFiles(id, { prefixes: ["assets/gone"], reason: "nodeDelete" });
    expect(res.blocked).toBeUndefined();
    expect(res.trashed).toEqual(["assets/gone/orphan.png"]);
    expect(res.kept.sort()).toEqual([
      "assets/gone/absTex [v2].exr",
      "assets/gone/projTex.jpg",
      "assets/gone/relTex (1).png",
    ]);

    // 损坏的活跃 .blend 必须阻止该项目全部删除并记录 blocked 日志
    await uploadToRealHost(id, "assets/blendA/scene.blend", Buffer.from("CORRUPTED-NOT-BLENDER"));
    await uploadToRealHost(id, "assets/gone/another.png", "another");
    const blocked = await host.trashFiles(id, { paths: ["assets/gone/another.png"], reason: "nodeDelete" });
    expect(blocked.blocked).toContain("无法识别 .blend");
    expect(blocked.trashed).toEqual([]);
    expect((await host.fileManifest(id))["assets/gone/another.png"]).toBeDefined();
  });
});

describe("真实 host.ts 全场景回归：引用保护、撤销、离线重连、批量恢复、14天时钟与非共享隔离", () => {
  test("被另一节点/画布/剪辑/历史版本目录引用保留；损坏文档中止删除；批量按 actionId 与 since 恢复", async () => {
    const { id } = await host.createProject("reg-refs", {
      "画布1.json": makeCanvasDoc([
        { id: "activeNode", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/activeNode/v2.png" } } } } },
        { id: "pastedNode", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/deletedNode/shared.png" } } } } },
      ]),
      "画布2.json": makeCanvasDoc([
        { id: "otherCanvasNode", data: { blender: { path: "assets/deletedNode/scene.blend" } } },
      ]),
      "剪辑1.json": makeVideoDoc([
        { id: "clip1", src: "assets/deletedNode/clip.mp4", lut: { src: "assets/deletedNode/look.cube", amount: 1 } },
      ]),
    });

    await uploadToRealHost(id, "assets/activeNode/v1.png", "history-v1");
    await uploadToRealHost(id, "assets/activeNode/v2.png", "current-v2");
    await uploadToRealHost(id, "assets/deletedNode/shared.png", "shared");
    await uploadToRealHost(id, "assets/deletedNode/scene.blend", makeFakeBlend([]));
    await uploadToRealHost(id, "assets/deletedNode/clip.mp4", "mp4");
    await uploadToRealHost(id, "assets/deletedNode/look.cube", "lut");
    await uploadToRealHost(id, "assets/deletedNode/unused1.png", "u1");
    await uploadToRealHost(id, "assets/deletedNode/unused2.png", "u2");

    const res = await host.trashFiles(id, {
      paths: ["assets/activeNode/v1.png"],
      prefixes: ["assets/deletedNode"],
      reason: "nodeDelete",
      actionId: "batch-ai-1",
    });
    expect(res.trashed.sort()).toEqual(["assets/deletedNode/unused1.png", "assets/deletedNode/unused2.png"]);
    expect(res.kept.sort()).toEqual([
      "assets/activeNode/v1.png",
      "assets/deletedNode/clip.mp4",
      "assets/deletedNode/look.cube",
      "assets/deletedNode/scene.blend",
      "assets/deletedNode/shared.png",
    ]);

    // 批量按 actionId 恢复
    const restored = await host.restoreTrash(id, { actionId: "batch-ai-1" });
    expect(restored.restored.sort()).toEqual(["assets/deletedNode/unused1.png", "assets/deletedNode/unused2.png"]);

    // 损坏 JSON 文档中止该项目一切删除
    const member = await host.join(id, "阿明", "#409eff");
    await host.applyOps(member.token, "画布1.json", [{ k: "nodes/corrupt", v: "{bad-json" }], 1);
    const blocked = await host.trashFiles(id, { paths: ["assets/deletedNode/unused1.png"], reason: "nodeDelete" });
    expect(blocked.blocked).toContain("JSON 损坏");
    expect(blocked.trashed).toEqual([]);
    host.leave(member.token);
  });

  test("真实 host.ts + client.ts：撤销自动恢复、离线未使用不回流、14天内/14天后离线恢复与拒绝删除在用文件", async () => {
    const { id } = await host.createProject("reg-sync", {
      "画布1.json": makeCanvasDoc([
        { id: "n1", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n1/a.png" } } } } },
        { id: "n2", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n2/b.png" } } } } },
      ]),
    });
    const member = await host.join(id, "阿明", "#409eff");
    await uploadToRealHost(id, "assets/n1/a.png", "img-n1");
    await uploadToRealHost(id, "assets/n2/b.png", "img-n2");

    const clientB = makeTempDir("reg-clientB");
    writeFileSync(join(clientB, "toonflowShare.json"), JSON.stringify({ id, name: "reg-sync", server: serverUrl }));
    writeFileSync(join(clientB, "画布1.json"), JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [] }));
    // 成员 B 先完成正常初始同步（本机记录 synced === hash）
    client.startSync(clientB);
    expect((await client.waitSync(clientB))?.error).toBe("");
    expect(existsSync(join(clientB, "assets/n1/a.png"))).toBe(true);
    expect(existsSync(join(clientB, "assets/n2/b.png"))).toBe(true);

    // 1. 删除节点 n1 -> 进回收站
    await host.applyOps(member.token, "画布1.json", [{ k: "nodes/n1", v: null }, { k: "nodes#", v: JSON.stringify(["n2"]) }], 1);
    await host.trashFiles(id, { prefixes: ["assets/n1"], reason: "nodeDelete" });
    expect((await host.fileManifest(id))["assets/n1/a.png"]).toBeUndefined();

    // 2. Ctrl+Z 撤销（applyOps 恢复 n1）-> 服务器自动从回收站恢复文件！
    await host.applyOps(member.token, "画布1.json", [
      { k: "nodes/n1", v: JSON.stringify({ id: "n1", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n1/a.png" } } } } }) },
      { k: "nodes#", v: JSON.stringify(["n1", "n2"]) },
    ], 2);
    expect((await host.fileManifest(id))["assets/n1/a.png"]).toBeDefined();
    expect(readFileSync(join(hostDataDir, "share", id, "files/assets/n1/a.png"), "utf8")).toBe("img-n1");

    // 3. removeSharedWorkspaceFile 删除仍在使用的文件被真实服务器拒绝
    await expect(client.removeSharedWorkspaceFile(clientB, join(clientB, "assets/n1/a.png"), false, "mcpDelete")).rejects.toThrow("仍被共享项目使用");
    expect(existsSync(join(clientB, "assets/n1/a.png"))).toBe(true);

    // 4. 删掉 n1 和 n2 -> 进回收站，离线成员 B 画布未引用 -> 连续 2 轮同步既不回流也安全清理本地冗余副本
    await host.applyOps(member.token, "画布1.json", [{ k: "nodes/n1", v: null }, { k: "nodes/n2", v: null }, { k: "nodes#", v: "[]" }], 3);
    await host.trashFiles(id, { prefixes: ["assets/n1", "assets/n2"], reason: "nodeDelete" });

    client.startSync(clientB);
    expect((await client.waitSync(clientB))?.error).toBe("");
    client.startSync(clientB);
    expect((await client.waitSync(clientB))?.error).toBe("");
    expect((await host.fileManifest(id))["assets/n1/a.png"]).toBeUndefined();
    expect(existsSync(join(clientB, "assets/n1/a.png"))).toBe(false);

    // 5. 推进真实 host.ts 的 sweepAllTrash 超过 14 天 -> 永久清理并留墓碑；随后离线成员 C 仍引用 n2 -> 文档落地后 startSync 自动重传恢复！
    const fc = createFakeClock(Date.now());
    await host.sweepAllTrash(fc.clock);
    fc.advance(trashRetentionMs + 60_000);
    await host.sweepAllTrash(fc.clock);
    expect((await host.listTrash(id)).items).toEqual([]);

    const clientC = makeTempDir("reg-clientC");
    writeFileSync(join(clientC, "toonflowShare.json"), JSON.stringify({ id, name: "reg-sync", server: serverUrl }));
    writeFileSync(join(clientC, "画布1.json"), JSON.stringify({
      toonflowCanvas: true,
      nodes: [{ id: "n2", type: "remote-imageNode", position: { x: 0, y: 0 }, data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n2/b.png" } } } } }],
      edges: [],
    }));
    mkdirSync(join(clientC, "assets/n2"), { recursive: true });
    writeFileSync(join(clientC, "assets/n2/b.png"), "img-n2");
    // 模拟 C 重连先同步文档 ops，再 startSync
    await host.applyOps(member.token, "画布1.json", [
      { k: "nodes/n2", v: JSON.stringify({ id: "n2", data: { outputs: { image: { dataType: "IMAGE", value: { url: "assets/n2/b.png" } } } } }) },
      { k: "nodes#", v: JSON.stringify(["n2"]) },
    ], 4);
    client.startSync(clientC);
    expect((await client.waitSync(clientC))?.error).toBe("");
    expect((await host.fileManifest(id))["assets/n2/b.png"]).toBeDefined();
    expect(readFileSync(join(hostDataDir, "share", id, "files/assets/n2/b.png"), "utf8")).toBe("img-n2");

    host.leave(member.token);
  });

  test("时钟跳变保护、14 天边界与关机重启清理、非共享项目不变、日志上限", async () => {
    // 运行期时钟跳快 30 天不提前删 + 正常 14 天清理 + 关机 15 天重启清理
    const dir = makeTempDir("clock-jump");
    const fc = createFakeClock();
    const project: TrashProject = { id: "p-clock", docs: { "画布1.json": makeCanvasDoc([]) }, files: {}, trash: {}, tombstones: {}, trashLog: [] };
    mkdirSync(join(dir, "files/assets/old"), { recursive: true });
    writeFileSync(join(dir, "files/assets/old/a.png"), "old");
    project.files["assets/old/a.png"] = { size: 3, hash: sha256("old"), version: 1, updatedAt: fc.clock.now() };
    await moveUnusedFilesToTrash(project, dir, { paths: ["assets/old/a.png"], reason: "nodeDelete" }, fc.clock);
    const runtime = new Map<string, { wall: number; mono: number }>();
    await sweepProjectTrash(project, dir, runtime, { clock: fc.clock });

    fc.jumpWall(30 * 24 * 60 * 60 * 1000);
    expect((await sweepProjectTrash(project, dir, runtime, { clock: fc.clock })).purged).toEqual([]);
    expect(Object.keys(project.trash).length).toBe(1);
    expect(project.trashLog.some(item => item.reason === "clockJump")).toBe(true);

    // 关机 15 天重启（runtime 为空）后正常清理
    const dir2 = makeTempDir("clock-reboot");
    const fc2 = createFakeClock();
    const project2: TrashProject = { id: "p-reboot", docs: { "画布1.json": makeCanvasDoc([]) }, files: {}, trash: {}, tombstones: {}, trashLog: [] };
    mkdirSync(join(dir2, "files/assets/old"), { recursive: true });
    writeFileSync(join(dir2, "files/assets/old/c.png"), "old-c");
    project2.files["assets/old/c.png"] = { size: 5, hash: sha256("old-c"), version: 1, updatedAt: fc2.clock.now() };
    await moveUnusedFilesToTrash(project2, dir2, { paths: ["assets/old/c.png"], reason: "nodeDelete" }, fc2.clock);
    fc2.advance(15 * 24 * 60 * 60 * 1000);
    const afterReboot = await sweepProjectTrash(project2, dir2, new Map(), { clock: fc2.clock });
    expect(afterReboot.purged).toEqual(["assets/old/c.png"]);

    // 非共享项目行为不变
    const localDir = makeTempDir("non-shared");
    const file = join(localDir, "assets/a.png");
    mkdirSync(join(localDir, "assets"), { recursive: true });
    writeFileSync(file, "local-only");
    await client.removeSharedWorkspaceFile(localDir, file, false, "fileDelete");
    expect(existsSync(file)).toBe(false);

    // 审计日志有上限
    for (let i = 0; i < 600; i++) appendTrashLog(project2, { at: i, event: "trashed", path: `assets/n/${i}.png`, reason: "nodeDelete" });
    expect(project2.trashLog.length).toBe(500);
  });
});

describe("复审 1–6 专项回归（真实 host.ts + client.ts + 真实 Blender 场景）", () => {
  const blenderExe = "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe";

  test("(复审1) 拒绝编辑不发 docRemoved；重命名后的并发编辑自动落到新画布名", async () => {
    const { id } = await host.createProject("r2-fix1", { "画布1.json": makeCanvasDoc([]) });
    const memberA = await host.join(id, "阿明", "#409eff");
    const memberB = await host.join(id, "小美", "#67c23a");

    // 1a. 对不存在的新画布发局部编辑 -> 返回 rejected: "missing"，不重建残缺画布
    const missingReply = await host.applyOps(memberB.token, "未建好画布.json", [
      { k: "nodes/n1", v: JSON.stringify({ id: "n1", data: {} }) },
    ], 1);
    expect(missingReply.rejected).toBe("missing");

    // 1b. A 重命名画布1 -> 改名画布，B 并发往旧名发局部编辑 -> 自动重定向并应用到改名画布！
    await host.renameDoc(memberA.token, "画布1.json", "改名画布.json");
    const nodeVal = JSON.stringify({ id: "nRename", data: { label: "并发编辑保留" } });
    const renameReply = await host.applyOps(memberB.token, "画布1.json", [
      { k: "nodes/nRename", v: nodeVal },
    ], 2);
    expect(renameReply.rejected).toBeUndefined();
    expect(renameReply.doc).toBe("改名画布.json");

    const checkJoin = await host.join(id, "检查员", "#e6a23c");
    expect(checkJoin.docs["画布1.json"]).toBeUndefined();
    expect(checkJoin.docs["改名画布.json"]?.["nodes/nRename"]).toBe(nodeVal);
    host.leave(checkJoin.token);

    // 1c. A 真正删除画布后，B 发迟到编辑 -> 返回 rejected: "removed"，不重建残缺文档
    await host.removeDoc(memberA.token, "改名画布.json");
    const removedReply = await host.applyOps(memberB.token, "改名画布.json", [
      { k: "nodes/nLate", v: JSON.stringify({ id: "nLate", data: {} }) },
    ], 3);
    expect(removedReply.rejected).toBe("removed");

    host.leave(memberA.token);
    host.leave(memberB.token);
  });

  test("(复审2) 真实 Blender 5.3 保存的场景保护 VSE 条带（视频/图片/序列）、<UDIM> 分块与图片序列", async () => {
    expect(existsSync(blenderExe)).toBe(true);
    const work = makeTempDir("real-blender");
    const mediaDir = join(work, "assets", "gone");
    const sceneDir = join(work, "assets", "blendReal");
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(sceneDir, { recursive: true });

    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    for (const name of [
      "tex.png", "strip.png", "seq_0001.png", "seq_0002.png", "seq_0003.png",
      "udim.1001.png", "udim.1002.png", "imgseq_0001.png", "imgseq_0002.png", "orphan.png",
    ]) {
      writeFileSync(join(mediaDir, name), png1x1);
    }

    const scenePath = join(sceneDir, "scene.blend");
    const clipPath = join(mediaDir, "clip.mp4");
    const pyPath = join(work, "buildScene.py");
    writeFileSync(pyPath, [
      "import bpy, os",
      `media = ${JSON.stringify(mediaDir)}`,
      `clip_path = ${JSON.stringify(clipPath)}`,
      `scene_path = ${JSON.stringify(scenePath)}`,
      // 先用 Blender 渲染一个 2 帧极小真实 MP4，用于 VSE movie strip
      "s = bpy.context.scene",
      "s.render.resolution_x = 32",
      "s.render.resolution_y = 32",
      "s.frame_start = 1",
      "s.frame_end = 2",
      "s.render.image_settings.media_type = 'VIDEO' if hasattr(s.render.image_settings, 'media_type') else s.render.image_settings.file_format",
      "try:",
      "    s.render.image_settings.file_format = 'FFMPEG'",
      "except Exception:",
      "    pass",
      "s.render.ffmpeg.format = 'MPEG4'",
      "s.render.ffmpeg.codec = 'H264'",
      "s.render.filepath = clip_path",
      "bpy.ops.render.render(animation=True)",
      // 重置空白场景并加载普通贴图、UDIM、图片序列与 VSE 条带
      "bpy.ops.wm.read_factory_settings(use_empty=True)",
      "img1 = bpy.data.images.load(os.path.join(media, 'tex.png'))",
      "img1.use_fake_user = True",
      "udim = bpy.data.images.load(os.path.join(media, 'udim.1001.png'))",
      "udim.source = 'TILED'",
      "udim.filepath = os.path.join(media, 'udim.<UDIM>.png')",
      "udim.tiles.new(1002)",
      "udim.use_fake_user = True",
      "seq_img = bpy.data.images.load(os.path.join(media, 'imgseq_0001.png'))",
      "seq_img.source = 'SEQUENCE'",
      "seq_img.use_fake_user = True",
      "sc = bpy.context.scene",
      "sc.sequence_editor_create()",
      "strips = sc.sequence_editor.strips",
      "strips.new_image('img_strip', os.path.join(media, 'strip.png'), 1, 1)",
      "st_seq = strips.new_image('seq_strip', os.path.join(media, 'seq_0001.png'), 2, 1)",
      "st_seq.elements.append('seq_0002.png')",
      "st_seq.elements.append('seq_0003.png')",
      "if os.path.exists(clip_path):",
      "    strips.new_movie('movie_strip', clip_path, 3, 1)",
      "bpy.ops.wm.save_as_mainfile(filepath=scene_path, compress=True)",
    ].join("\n"));

    const proc = Bun.spawnSync([blenderExe, "--background", "--factory-startup", "--python", pyPath]);
    expect(proc.exitCode).toBe(0);
    expect(existsSync(scenePath)).toBe(true);
    expect(existsSync(clipPath)).toBe(true);

    const { id } = await host.createProject("r2-real-blend", {
      "画布1.json": makeCanvasDoc([
        { id: "blendReal", data: { blender: { path: "assets/blendReal/scene.blend" } } },
      ]),
    });
    await uploadToRealHost(id, "assets/blendReal/scene.blend", readFileSync(scenePath));
    const expectedKept = [
      "assets/gone/tex.png",
      "assets/gone/strip.png",
      "assets/gone/clip.mp4",
      "assets/gone/seq_0001.png",
      "assets/gone/seq_0002.png",
      "assets/gone/seq_0003.png",
      "assets/gone/udim.1001.png",
      "assets/gone/udim.1002.png",
      "assets/gone/imgseq_0001.png",
      "assets/gone/imgseq_0002.png",
    ];
    for (const rel of expectedKept) {
      await uploadToRealHost(id, rel, readFileSync(join(work, ...rel.split("/"))));
    }
    await uploadToRealHost(id, "assets/gone/orphan.png", png1x1);

    const res = await host.trashFiles(id, { prefixes: ["assets/gone"], reason: "nodeDelete" });
    expect(res.blocked).toBeUndefined();
    expect(res.trashed).toEqual(["assets/gone/orphan.png"]);
    expect(res.kept.sort()).toEqual([...expectedKept].sort());
  }, 30_000);

  test("(复审3) 文本与 .blend 间接引用定点迭代扫描，与上传顺序无关（服务端 trash.ts + 客户端 client.ts）", async () => {
    for (const order of ["childFirst", "parentFirst"] as const) {
      const { id } = await host.createProject(`r2-fix3-${order}`, {
        "画布1.json": makeCanvasDoc([
          { id: "rootBlend", data: { blender: { path: "assets/rootBlend/scene.blend" } } },
          { id: "rootText", data: { textPath: "assets/rootText/parent.md" } },
        ]),
      });
      const libBlend = makeFakeBlend(["//../deepTex/libTex.png"], "zstd");
      const sceneBlend = makeFakeBlend(["//../libDir/lib.blend"], "zstd");
      const childMd = "二级文本引用 assets/deepTex/mdTex.png";
      const parentMd = "一级文本引用 assets/midText/child.md";

      if (order === "childFirst") {
        // 先上传被间接引用的子文件，再上传入口父文件（旧单遍扫描会漏掉！）
        await uploadToRealHost(id, "assets/libDir/lib.blend", libBlend);
        await uploadToRealHost(id, "assets/rootBlend/scene.blend", sceneBlend);
        await uploadToRealHost(id, "assets/midText/child.md", childMd);
        await uploadToRealHost(id, "assets/rootText/parent.md", parentMd);
      } else {
        await uploadToRealHost(id, "assets/rootBlend/scene.blend", sceneBlend);
        await uploadToRealHost(id, "assets/libDir/lib.blend", libBlend);
        await uploadToRealHost(id, "assets/rootText/parent.md", parentMd);
        await uploadToRealHost(id, "assets/midText/child.md", childMd);
      }
      await uploadToRealHost(id, "assets/deepTex/libTex.png", "lib-tex");
      await uploadToRealHost(id, "assets/deepTex/mdTex.png", "md-tex");
      await uploadToRealHost(id, "assets/deepTex/unused.png", "unused");

      // 服务端扫描
      const res = await host.trashFiles(id, { prefixes: ["assets/deepTex"], reason: "nodeDelete" });
      expect(res.blocked).toBeUndefined();
      expect(res.trashed).toEqual(["assets/deepTex/unused.png"]);
      expect(res.kept.sort()).toEqual(["assets/deepTex/libTex.png", "assets/deepTex/mdTex.png"]);

      // 客户端本地扫描（cleanupTrashedLocalFiles）：即使收到对 libTex/mdTex 的清理通知，定点扫描发现间接引用后必须保留！
      const clientDir = makeTempDir(`r2-fix3-client-${order}`);
      writeFileSync(join(clientDir, "toonflowShare.json"), JSON.stringify({ id, name: "fix3", server: serverUrl }));
      writeFileSync(join(clientDir, "画布1.json"), JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          { id: "rootBlend", data: { blender: { path: "assets/rootBlend/scene.blend" } } },
          { id: "rootText", data: { textPath: "assets/rootText/parent.md" } },
        ],
        edges: [],
      }));
      client.startSync(clientDir);
      expect((await client.waitSync(clientDir))?.error).toBe("");
      const localClean = await client.cleanupTrashedLocalFiles(clientDir, [
        { path: "assets/deepTex/libTex.png", hash: sha256("lib-tex") },
        { path: "assets/deepTex/mdTex.png", hash: sha256("md-tex") },
      ]);
      expect(localClean.removed).toEqual([]);
      expect(localClean.kept.sort()).toEqual(["assets/deepTex/libTex.png", "assets/deepTex/mdTex.png"]);
      expect(existsSync(join(clientDir, "assets/deepTex/libTex.png"))).toBe(true);
      expect(existsSync(join(clientDir, "assets/deepTex/mdTex.png"))).toBe(true);
    }
  });

  test("(复审4) 仅删除本机同步过的旧副本（synced === hash）；14天清理后重新添加相同内容未引用文件正常保存", async () => {
    const { id } = await host.createProject("r2-fix4", { "画布1.json": makeCanvasDoc([]) });
    const content = "identical-readded-bytes";
    const hash = sha256(content);

    await uploadToRealHost(id, "readd.png", content);
    const clientDir = makeTempDir("r2-fix4-client");
    writeFileSync(join(clientDir, "toonflowShare.json"), JSON.stringify({ id, name: "r2-fix4", server: serverUrl }));
    writeFileSync(join(clientDir, "画布1.json"), JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [] }));

    // 1. 首次同步拉取，本机记录 synced === hash
    client.startSync(clientDir);
    expect((await client.waitSync(clientDir))?.error).toBe("");
    expect(existsSync(join(clientDir, "readd.png"))).toBe(true);

    // 2. 删除并超过 14 天永久清理（只剩墓碑）
    await host.trashFiles(id, { paths: ["readd.png"], reason: "fileDelete" });
    const fc = createFakeClock(Date.now());
    await host.sweepAllTrash(fc.clock);
    fc.advance(trashRetentionMs + 60_000);
    await host.sweepAllTrash(fc.clock);
    expect((await host.fileManifest(id))["readd.png"]).toBeUndefined();

    // 3. 客户端同步：因本机 synced === hash，安全清理旧本地副本并删除 state.files["readd.png"]
    client.startSync(clientDir);
    expect((await client.waitSync(clientDir))?.error).toBe("");
    expect(existsSync(join(clientDir, "readd.png"))).toBe(false);

    // 4. 成员之后重新添加完全相同内容的 readd.png（尚未被画布引用）-> push + 多次 sync 后服务器与本机均完整保留！
    writeFileSync(join(clientDir, "readd.png"), content);
    await client.pushFiles(clientDir, ["readd.png"]);
    expect((await host.fileManifest(id))["readd.png"]?.hash).toBe(hash);
    client.startSync(clientDir);
    expect((await client.waitSync(clientDir))?.error).toBe("");
    client.startSync(clientDir);
    expect((await client.waitSync(clientDir))?.error).toBe("");
    expect(existsSync(join(clientDir, "readd.png"))).toBe(true);
    expect(readFileSync(join(clientDir, "readd.png"), "utf8")).toBe(content);
    expect((await host.fileManifest(id))["readd.png"]?.hash).toBe(hash);

    // 5. 未曾同步过的本机文件（synced 为空）收到 fileTrashed 清理事件也绝不删除！
    const { id: id2 } = await host.createProject("r2-fix4-unsynced", { "画布1.json": makeCanvasDoc([]) });
    await uploadToRealHost(id2, "solo.png", content);
    await host.trashFiles(id2, { paths: ["solo.png"], reason: "fileDelete" });
    const clientDir2 = makeTempDir("r2-fix4-client2");
    writeFileSync(join(clientDir2, "toonflowShare.json"), JSON.stringify({ id: id2, name: "r2-fix4-unsynced", server: serverUrl }));
    writeFileSync(join(clientDir2, "画布1.json"), JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [] }));
    writeFileSync(join(clientDir2, "solo.png"), content);

    const cleanUnsynced = await client.cleanupTrashedLocalFiles(clientDir2, [{ path: "solo.png", hash }]);
    expect(cleanUnsynced.removed).toEqual([]);
    expect(existsSync(join(clientDir2, "solo.png"))).toBe(true);
  });

  test("(复审5) 项目存在不可读文档导致引用扫描失败时，重传已删文件必须保存而不是丢弃", async () => {
    const { id } = await host.createProject("r2-fix5", { "画布1.json": makeCanvasDoc([]) });
    const member = await host.join(id, "阿明", "#409eff");
    const content = "must-not-drop-on-scan-fail";
    await uploadToRealHost(id, "used.png", content);
    await host.trashFiles(id, { paths: ["used.png"], reason: "fileDelete" });
    const fc = createFakeClock(Date.now());
    await host.sweepAllTrash(fc.clock);
    fc.advance(trashRetentionMs + 60_000);
    await host.sweepAllTrash(fc.clock);
    expect((await host.fileManifest(id))["used.png"]).toBeUndefined();

    // 让项目存在无法解析的文档条目，触发 scan.ok === false
    await host.applyOps(member.token, "画布1.json", [{ k: "nodes/bad", v: "{corrupt-json" }], 1);

    // 即使是不带新协议头的旧版客户端重传，因扫描失败不能确认是否未使用，服务器必须保存文件！
    const uploadRes = await uploadToRealHost(id, "used.png", content);
    expect(uploadRes.status).toBe(200);
    expect((await host.fileManifest(id))["used.png"]?.hash).toBe(sha256(content));
    expect(readFileSync(join(hostDataDir, "share", id, "files/used.png"), "utf8")).toBe(content);
    host.leave(member.token);
  });

  test("(复审6) 超过 12 层嵌套的路径被识别保留；超过安全上限（128层）时中止清理而非静默误删", async () => {
    // 20 层嵌套 -> 正常识别并保护
    let nested20: unknown = "assets/deep/nested20.png";
    for (let i = 0; i < 20; i++) nested20 = { wrap: nested20 };
    const { id } = await host.createProject("r2-fix6-20", {
      "画布1.json": makeCanvasDoc([{ id: "nDeep", data: { payload: nested20 } }]),
    });
    await uploadToRealHost(id, "assets/deep/nested20.png", "deep-20");
    await uploadToRealHost(id, "assets/deep/unused.png", "unused");

    const res20 = await host.trashFiles(id, { prefixes: ["assets/deep"], reason: "nodeDelete" });
    expect(res20.blocked).toBeUndefined();
    expect(res20.kept).toEqual(["assets/deep/nested20.png"]);
    expect(res20.trashed).toEqual(["assets/deep/unused.png"]);

    // 140 层超深嵌套 -> 中止清理并记录 blocked 日志，绝不静默误删！
    let nested140: unknown = "assets/deep/nested140.png";
    for (let i = 0; i < 140; i++) nested140 = { wrap: nested140 };
    const { id: id2 } = await host.createProject("r2-fix6-140", {
      "画布1.json": makeCanvasDoc([{ id: "nUltra", data: { payload: nested140 } }]),
    });
    await uploadToRealHost(id2, "assets/deep/nested140.png", "deep-140");
    const res140 = await host.trashFiles(id2, { prefixes: ["assets/deep"], reason: "nodeDelete" });
    expect(res140.blocked).toContain("嵌套层级过深");
    expect(res140.trashed).toEqual([]);
    expect((await host.fileManifest(id2))["assets/deep/nested140.png"]).toBeDefined();
  });

  test("(复审3-1) 服务端 renamedDocs 在同名新画布重建后失效（含大小写变体），不会把后续编辑串到旧改名画布", async () => {
    const { id } = await host.createProject("r3-fix1-host", {
      "Canvas1.json": makeCanvasDoc([{ id: "nOld", data: { label: "旧内容" } }]),
    });
    const memberA = await host.join(id, "阿明", "#409eff");
    const memberB = await host.join(id, "小美", "#67c23a");

    await host.renameDoc(memberA.token, "Canvas1.json", "Ep1.json");
    // 重建一个大小写变体的新画布 canvas1.json -> 应清除旧的 Canvas1.json -> Ep1.json 映射
    await host.applyOps(memberA.token, "canvas1.json", [
      { k: "toonflowCanvas", v: "true" },
      { k: "nodes#", v: JSON.stringify(["nNew"]) },
      { k: "nodes/nNew", v: JSON.stringify({ id: "nNew", data: { label: "新内容" } }) },
    ], 1);
    // 再删除新画布后，对旧写法的迟到局部编辑绝不能被重定向回 Ep1.json！
    await host.removeDoc(memberA.token, "canvas1.json");
    const lateReply = await host.applyOps(memberB.token, "Canvas1.json", [
      { k: "nodes/nLate", v: JSON.stringify({ id: "nLate", data: { label: "绝不能串进Ep1" } }) },
    ], 1);
    expect(lateReply.doc).toBeUndefined();
    expect(lateReply.rejected).toBeDefined();

    const checker = await host.join(id, "检查员", "#e6a23c");
    expect(checker.docs["Ep1.json"]?.["nodes/nLate"]).toBeUndefined();
    expect(checker.docs["Ep1.json"]?.["nodes/nOld"]).toContain("旧内容");
    host.leave(checker.token);
    host.leave(memberA.token);
    host.leave(memberB.token);
  });

  test("(复审3-3) 真实 Blender 5.3 场景保护纯数字帧序列、单位数帧序列与 OpenVDB .vdb 序列", async () => {
    expect(existsSync(blenderExe)).toBe(true);
    const work = makeTempDir("real-blender-seq-vdb");
    const mediaDir = join(work, "assets", "gone");
    const sceneDir = join(work, "assets", "blendSeq");
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(sceneDir, { recursive: true });

    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    for (const name of ["0001.png", "1000.png", "1200.png", "f_1.png", "f_2.png", "f_10.png", "orphan.png"]) {
      writeFileSync(join(mediaDir, name), png1x1);
    }
    writeFileSync(join(mediaDir, "smoke_0001.vdb"), Buffer.from("VDB-FRAME-1"));
    writeFileSync(join(mediaDir, "smoke_0002.vdb"), Buffer.from("VDB-FRAME-2"));
    writeFileSync(join(mediaDir, "other_0002.vdb"), Buffer.from("OTHER-VDB"));

    const scenePath = join(sceneDir, "seqScene.blend");
    const pyPath = join(work, "buildSeqScene.py");
    writeFileSync(pyPath, [
      "import bpy, os",
      `media = ${JSON.stringify(mediaDir)}`,
      `scene_path = ${JSON.stringify(scenePath)}`,
      "bpy.ops.wm.read_factory_settings(use_empty=True)",
      // 1. 纯数字帧名序列（Blender 默认渲染/序列帧命名：0001.png -> 1000.png, 1200.png）
      "num_seq = bpy.data.images.load(os.path.join(media, '0001.png'))",
      "num_seq.source = 'SEQUENCE'",
      "num_seq.use_fake_user = True",
      // 2. 单位数帧名序列（f_1.png -> f_2.png, f_10.png）
      "short_seq = bpy.data.images.load(os.path.join(media, 'f_1.png'))",
      "short_seq.source = 'SEQUENCE'",
      "short_seq.use_fake_user = True",
      // 3. OpenVDB 体积序列（smoke_0001.vdb -> smoke_0002.vdb）
      "vol = bpy.data.volumes.new('SmokeVolume')",
      "vol.filepath = os.path.join(media, 'smoke_0001.vdb')",
      "vol.is_sequence = True",
      "vol.use_fake_user = True",
      "obj = bpy.data.objects.new('SmokeObj', vol)",
      "bpy.context.collection.objects.link(obj)",
      "bpy.ops.wm.save_as_mainfile(filepath=scene_path, compress=True)",
    ].join("\n"));

    const proc = Bun.spawnSync([blenderExe, "--background", "--factory-startup", "--python", pyPath]);
    expect(proc.exitCode).toBe(0);
    expect(existsSync(scenePath)).toBe(true);

    const { id } = await host.createProject("r3-real-blend-seq-vdb", {
      "画布1.json": makeCanvasDoc([
        { id: "blendSeq", data: { blender: { path: "assets/blendSeq/seqScene.blend" } } },
      ]),
    });
    await uploadToRealHost(id, "assets/blendSeq/seqScene.blend", readFileSync(scenePath));
    const expectedKept = [
      "assets/gone/0001.png",
      "assets/gone/1000.png",
      "assets/gone/1200.png",
      "assets/gone/f_1.png",
      "assets/gone/f_2.png",
      "assets/gone/f_10.png",
      "assets/gone/smoke_0001.vdb",
      "assets/gone/smoke_0002.vdb",
    ];
    for (const rel of expectedKept) {
      await uploadToRealHost(id, rel, readFileSync(join(work, ...rel.split("/"))));
    }
    await uploadToRealHost(id, "assets/gone/orphan.png", png1x1);
    await uploadToRealHost(id, "assets/gone/other_0002.vdb", readFileSync(join(mediaDir, "other_0002.vdb")));

    const res = await host.trashFiles(id, { prefixes: ["assets/gone"], reason: "nodeDelete" });
    expect(res.blocked).toBeUndefined();
    expect(res.trashed.sort()).toEqual(["assets/gone/orphan.png", "assets/gone/other_0002.vdb"]);
    expect(res.kept.sort()).toEqual([...expectedKept].sort());
  }, 30_000);

  test("(复审4) 真实 Blender 5.3 场景保护数字后带文字的帧序列、单个及编号 .abc 与其他外部资产（未引用文件仍进回收站）", async () => {
    expect(existsSync(blenderExe)).toBe(true);
    const work = makeTempDir("real-blender-seq-abc-ext");
    const mediaDir = join(work, "assets", "gone");
    const sceneDir = join(work, "assets", "blendComplex");
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(sceneDir, { recursive: true });

    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    for (const name of [
      "v1_001_L.png", "v1_002_L.png", "v1_1000_L.png",
      "001_L.png", "002_L.png", "1200_L.png",
      "orphan.png", "other_002_L.png", "v2_002_L.png",
    ]) {
      writeFileSync(join(mediaDir, name), png1x1);
    }
    writeFileSync(join(mediaDir, "rig_ui.py"), "x = 1\n");
    writeFileSync(join(mediaDir, "unused.py"), "y = 2\n");
    writeFileSync(join(mediaDir, "toon_shader.osl"), "shader toon() {}\n");

    const scenePath = join(sceneDir, "complexScene.blend");
    const pyPath = join(work, "buildComplexScene.py");
    writeFileSync(pyPath, [
      "import bpy, os, shutil",
      `media = ${JSON.stringify(mediaDir)}`,
      `scene_path = ${JSON.stringify(scenePath)}`,
      // 用 Blender 导出真实最小 .abc 与 .usda 文件作为外部缓存
      "bpy.ops.wm.read_factory_settings(use_empty=False)",
      "abc_single = os.path.join(media, 'prop.abc')",
      "bpy.ops.wm.alembic_export(filepath=abc_single, start=1, end=1, selected=False)",
      "for name in ['anim_0001.abc', 'anim_0002.abc', 'anim_100.abc', 'cloth_v1_001_sim.abc', 'cloth_v1_002_sim.abc', 'unused.abc', 'other_0002.abc']:",
      "    shutil.copyfile(abc_single, os.path.join(media, name))",
      "usda_1 = os.path.join(media, 'env_0001.usda')",
      "bpy.ops.wm.usd_export(filepath=usda_1)",
      "shutil.copyfile(usda_1, os.path.join(media, 'env_0002.usda'))",
      "shutil.copyfile(usda_1, os.path.join(media, 'other_0002.usda'))",
      // 建干净场景并挂接全部外部资产
      "bpy.ops.wm.read_factory_settings(use_empty=True)",
      "img_multi = bpy.data.images.load(os.path.join(media, 'v1_001_L.png'))",
      "img_multi.source = 'SEQUENCE'",
      "img_multi.use_fake_user = True",
      "img_lead = bpy.data.images.load(os.path.join(media, '001_L.png'))",
      "img_lead.source = 'SEQUENCE'",
      "img_lead.use_fake_user = True",
      "bpy.ops.cachefile.open(filepath=abc_single)",
      "bpy.data.cache_files['prop.abc'].use_fake_user = True",
      "bpy.ops.cachefile.open(filepath=os.path.join(media, 'anim_0001.abc'))",
      "cf_anim = bpy.data.cache_files['anim_0001.abc']",
      "cf_anim.is_sequence = True",
      "cf_anim.use_fake_user = True",
      "bpy.ops.cachefile.open(filepath=os.path.join(media, 'cloth_v1_001_sim.abc'))",
      "cf_cloth = bpy.data.cache_files['cloth_v1_001_sim.abc']",
      "cf_cloth.is_sequence = True",
      "cf_cloth.use_fake_user = True",
      "bpy.ops.cachefile.open(filepath=usda_1)",
      "cf_usd = bpy.data.cache_files['env_0001.usda']",
      "cf_usd.is_sequence = True",
      "cf_usd.use_fake_user = True",
      "t_py = bpy.data.texts.load(os.path.join(media, 'rig_ui.py'))",
      "t_py.use_fake_user = True",
      "t_osl = bpy.data.texts.load(os.path.join(media, 'toon_shader.osl'))",
      "t_osl.use_fake_user = True",
      "bpy.ops.wm.save_as_mainfile(filepath=scene_path, compress=True)",
    ].join("\n"));

    const proc = Bun.spawnSync([blenderExe, "--background", "--factory-startup", "--python", pyPath]);
    expect(proc.exitCode).toBe(0);
    expect(existsSync(scenePath)).toBe(true);

    const { id } = await host.createProject("r4-real-blend-complex", {
      "画布1.json": makeCanvasDoc([
        { id: "blendComplex", data: { blender: { path: "assets/blendComplex/complexScene.blend" } } },
      ]),
    });
    await uploadToRealHost(id, "assets/blendComplex/complexScene.blend", readFileSync(scenePath));

    const expectedKept = [
      "assets/gone/v1_001_L.png",
      "assets/gone/v1_002_L.png",
      "assets/gone/v1_1000_L.png",
      "assets/gone/001_L.png",
      "assets/gone/002_L.png",
      "assets/gone/1200_L.png",
      "assets/gone/prop.abc",
      "assets/gone/anim_0001.abc",
      "assets/gone/anim_0002.abc",
      "assets/gone/anim_100.abc",
      "assets/gone/cloth_v1_001_sim.abc",
      "assets/gone/cloth_v1_002_sim.abc",
      "assets/gone/env_0001.usda",
      "assets/gone/env_0002.usda",
      "assets/gone/rig_ui.py",
      "assets/gone/toon_shader.osl",
    ];
    const expectedTrashed = [
      "assets/gone/orphan.png",
      "assets/gone/other_002_L.png",
      "assets/gone/v2_002_L.png",
      "assets/gone/unused.abc",
      "assets/gone/other_0002.abc",
      "assets/gone/other_0002.usda",
      "assets/gone/unused.py",
    ];
    for (const rel of [...expectedKept, ...expectedTrashed]) {
      await uploadToRealHost(id, rel, readFileSync(join(work, ...rel.split("/"))));
    }

    const res = await host.trashFiles(id, { prefixes: ["assets/gone"], reason: "nodeDelete" });
    expect(res.blocked).toBeUndefined();
    expect(res.trashed.sort()).toEqual([...expectedTrashed].sort());
    expect(res.kept.sort()).toEqual([...expectedKept].sort());
  }, 30_000);

  test("(复审5-##) 含 ## 真实文件名的 Blender 外部资源被保护，真实 #### 帧模板继续生效，未引用文件仍进回收站", async () => {
    expect(existsSync(blenderExe)).toBe(true);
    const work = makeTempDir("real-blender-literal-hash");
    const mediaDir = join(work, "assets", "gone");
    const sceneDir = join(work, "assets", "blendHash");
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(sceneDir, { recursive: true });

    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    for (const name of [
      "take##2_01.png",
      "hero##ref.png",
      "seq##v1_001.png",
      "seq##v1_002.png",
      "rel##1_01.png",
      "proj##a.png",
      "frame_0001.png",
      "frame_0002.png",
      "orphan.png",
      "unused##2_01.png",
      "other_0001.png",
    ]) {
      writeFileSync(join(mediaDir, name), png1x1);
    }

    const scenePath = join(sceneDir, "hashScene.blend");
    const pyPath = join(work, "buildHashScene.py");
    writeFileSync(pyPath, [
      "import bpy, os",
      `media = ${JSON.stringify(mediaDir)}`,
      `scene_path = ${JSON.stringify(scenePath)}`,
      "bpy.ops.wm.read_factory_settings(use_empty=True)",
      "img_take = bpy.data.images.load(os.path.join(media, 'take##2_01.png'))",
      "img_take.use_fake_user = True",
      "img_hero = bpy.data.images.load(os.path.join(media, 'hero##ref.png'))",
      "img_hero.use_fake_user = True",
      "img_seq = bpy.data.images.load(os.path.join(media, 'seq##v1_001.png'))",
      "img_seq.source = 'SEQUENCE'",
      "img_seq.use_fake_user = True",
      "bpy.ops.wm.save_as_mainfile(filepath=scene_path, compress=True)",
    ].join("\n"));

    const proc = Bun.spawnSync([blenderExe, "--background", "--factory-startup", "--python", pyPath]);
    expect(proc.exitCode).toBe(0);
    expect(existsSync(scenePath)).toBe(true);

    const { id } = await host.createProject("r5-blend-literal-hash", {
      "画布1.json": makeCanvasDoc([
        { id: "blendHash", data: { blender: { path: "assets/blendHash/hashScene.blend" } } },
        { id: "blendTpl", data: { blender: { path: "assets/blendHash/tplScene.blend" } } },
      ]),
    });
    await uploadToRealHost(id, "assets/blendHash/hashScene.blend", readFileSync(scenePath));
    await uploadToRealHost(
      id,
      "assets/blendHash/tplScene.blend",
      makeFakeBlend(["//../gone/rel##1_01.png", "assets/gone/proj##a.png", "//../gone/frame_####.png"], "zstd"),
    );

    const expectedKept = [
      "assets/gone/take##2_01.png",
      "assets/gone/hero##ref.png",
      "assets/gone/seq##v1_001.png",
      "assets/gone/seq##v1_002.png",
      "assets/gone/rel##1_01.png",
      "assets/gone/proj##a.png",
      "assets/gone/frame_0001.png",
      "assets/gone/frame_0002.png",
    ];
    const expectedTrashed = [
      "assets/gone/orphan.png",
      "assets/gone/unused##2_01.png",
      "assets/gone/other_0001.png",
    ];
    for (const rel of [...expectedKept, ...expectedTrashed]) {
      await uploadToRealHost(id, rel, png1x1);
    }

    const res = await host.trashFiles(id, { prefixes: ["assets/gone"], reason: "nodeDelete" });
    expect(res.blocked).toBeUndefined();
    expect(res.trashed.sort()).toEqual([...expectedTrashed].sort());
    expect(res.kept.sort()).toEqual([...expectedKept].sort());
  }, 30_000);
});

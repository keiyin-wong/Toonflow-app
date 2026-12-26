import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";

// 独立临时数据目录，用于调用真实 host.ts，供 ShareSession 端到端测试。
const hostDataDir = join(tmpdir(), `tf-session-real-host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
mkdirSync(hostDataDir, { recursive: true });
process.env.TOONFLOW_DATA_DIR = hostDataDir;

const sharePassword = "session-test-password";
const tempDirs: string[] = [];

function makeTempDir(prefix: string) {
  const dir = join(tmpdir(), `tf-session-ws-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

// 为浏览器端 ShareSession 提供最小宿主全局对象（window / document / EventSource）。
const listeners = new Map<string, Set<(event: Event) => void>>();
const fakeWindow = {
  location: { search: "", origin: "http://127.0.0.1", href: "http://127.0.0.1/" },
  navigator: { userAgent: "" },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  addEventListener(type: string, fn: (event: Event) => void) {
    let set = listeners.get(type);
    if (!set) { set = new Set(); listeners.set(type, set); }
    set.add(fn);
  },
  removeEventListener(type: string, fn: (event: Event) => void) {
    listeners.get(type)?.delete(fn);
  },
  dispatchEvent(event: Event) {
    for (const fn of listeners.get(event.type) ?? []) fn(event);
    return true;
  },
};

let eventStreamDelayMs = 0;

class RealSseEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = RealSseEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  private abort = new AbortController();
  private closed = false;

  constructor(readonly url: string) {
    void this.pump();
  }

  private async pump() {
    try {
      const response = await globalThis.fetch(this.url, {
        headers: { Accept: "text/event-stream" },
        signal: this.abort.signal,
      });
      if (this.closed) return;
      if (!response.ok || !response.body) {
        this.readyState = RealSseEventSource.CLOSED;
        this.onerror?.();
        return;
      }
      this.readyState = RealSseEventSource.OPEN;
      this.onopen?.();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!this.closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx = buffer.indexOf("\n\n");
        while (sepIdx >= 0) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const dataLines = frame
            .split(/\r?\n/)
            .filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).replace(/^ /, ""));
          if (dataLines.length) {
            if (eventStreamDelayMs > 0) await new Promise(resolve => setTimeout(resolve, eventStreamDelayMs));
            if (!this.closed) this.onmessage?.({ data: dataLines.join("\n") });
          }
          sepIdx = buffer.indexOf("\n\n");
        }
      }
      if (!this.closed) {
        this.readyState = RealSseEventSource.CLOSED;
        this.onerror?.();
      }
    } catch {
      if (!this.closed) {
        this.readyState = RealSseEventSource.CLOSED;
        this.onerror?.();
      }
    }
  }

  close() {
    this.closed = true;
    this.readyState = RealSseEventSource.CLOSED;
    this.abort.abort();
  }
}

(globalThis as unknown as { window: unknown; document: unknown; EventSource: unknown }).window = fakeWindow;
(globalThis as unknown as { document: unknown }).document = {
  cookie: "",
  createElement: () => ({ style: {} }),
  addEventListener() {},
  removeEventListener() {},
};
(globalThis as unknown as { EventSource: unknown }).EventSource = RealSseEventSource;

let serverUrl = "";
let stopServer: () => void = () => {};
const realFetch = globalThis.fetch;
const RealRequest = globalThis.Request;
const wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  if (typeof input === "string" && input.startsWith("/") && serverUrl) {
    return realFetch(`${serverUrl}${input}`, init);
  }
  return realFetch(input, init);
}) as typeof fetch;
globalThis.fetch = wrappedFetch;
globalThis.Request = class extends RealRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === "string" && input.startsWith("/") && serverUrl ? `${serverUrl}${input}` : input, init);
  }
} as typeof Request;

const [{ default: conf }, host, { default: axios }, { settings }] = await Promise.all([
  import("../../../apps/server/src/utils/conf"),
  import("../../../apps/server/src/utils/share/host"),
  import("axios"),
  import("../src/stores/settings"),
]);
axios.defaults.adapter = "fetch";
const [{ ShareSession }, { default: useWorkspaceFiles }] = await Promise.all([
  import("../src/lib/share/session"),
  import("../src/lib/workspaceFiles"),
]);

async function waitFor(check: () => boolean, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("等待条件超时");
}

function makeCanvasDoc(nodes: { id: string; position?: { x: number; y: number }; data?: Record<string, unknown> }[]) {
  const entries: Record<string, string> = {
    toonflowCanvas: "true",
    "nodes#": JSON.stringify(nodes.map(n => n.id)),
    "edges#": "[]",
  };
  for (const node of nodes) {
    entries[`nodes/${node.id}`] = JSON.stringify({ id: node.id, type: "remote-imageNode", position: node.position ?? { x: 0, y: 0 }, data: node.data ?? {} });
  }
  return entries;
}

const okJson = (data: unknown) => Response.json({ code: 200, data, message: "success" });

beforeAll(() => {
  conf.set("settings", {
    share: { hostEnabled: true, hostPassword: sharePassword, password: sharePassword },
  });

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      try {
        if (path === "/api/share/events") {
          const token = url.searchParams.get("token") ?? "";
          const encoder = new TextEncoder();
          const socket = new EventEmitter();
          const resEmitter = new EventEmitter();
          let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
          let destroyed = false;

          const closeStream = () => {
            if (destroyed) return;
            destroyed = true;
            resEmitter.emit("close");
            socket.emit("close");
            try { streamController?.close(); } catch {}
          };

          const fakeReq = { query: { token }, socket } as unknown as ExpressRequest;
          const fakeRes = Object.assign(resEmitter, {
            get destroyed() { return destroyed; },
            set() { return fakeRes; },
            flushHeaders() {},
            write(chunk: string) {
              if (destroyed || !streamController) return false;
              try {
                streamController.enqueue(encoder.encode(chunk));
                return true;
              } catch {
                closeStream();
                return false;
              }
            },
            end() {
              closeStream();
              return fakeRes;
            },
          }) as unknown as ExpressResponse;

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              host.attachEvents(fakeReq, fakeRes);
            },
            cancel() {
              closeStream();
            },
          });
          req.signal.addEventListener("abort", closeStream, { once: true });
          return new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" },
          });
        }
        if (path === "/api/share/join") {
          const body = await req.json() as { projectId: string; name: string; color: string };
          return okJson(await host.join(body.projectId, body.name, body.color));
        }
        if (path === "/api/share/leave") {
          const body = await req.json() as { token: string };
          host.leave(body.token);
          return okJson(null);
        }
        if (path === "/api/share/presence") {
          const body = await req.json() as { token: string; state: unknown };
          host.setPresence(body.token, body.state);
          return okJson(null);
        }
        if (path === "/api/share/ops") {
          const body = await req.json() as { token: string; doc: string; ops: { k: string; v: string | null }[]; seq: number };
          return okJson(await host.applyOps(body.token, body.doc, body.ops, body.seq));
        }
        if (path === "/api/share/docs/remove") {
          const body = await req.json() as { token: string; doc: string };
          await host.removeDoc(body.token, body.doc);
          return okJson(null);
        }
        if (path === "/api/share/docs/rename") {
          const body = await req.json() as { token: string; from: string; to: string };
          await host.renameDoc(body.token, body.from, body.to);
          return okJson(null);
        }
        if (path === "/api/share/files/trash") {
          const body = await req.json() as { projectId?: string; token?: string; paths?: string[]; prefixes?: string[]; reason?: string; actionId?: string };
          return okJson(await host.trashFiles(body.projectId, {
            token: body.token, paths: body.paths, prefixes: body.prefixes, reason: body.reason ?? "delete", actionId: body.actionId,
          }));
        }
        if (path === "/api/workspaces/files/list") {
          const dir = url.searchParams.get("directory") ?? "";
          const rel = url.searchParams.get("path") ?? "";
          const target = rel ? join(dir, ...rel.split("/")) : dir;
          const entries = existsSync(target)
            ? readdirSync(target, { withFileTypes: true }).map(entry => ({
              name: entry.name,
              path: rel ? `${rel}/${entry.name}` : entry.name,
              type: entry.isDirectory() ? "directory" : "file",
            }))
            : [];
          return okJson({ directory: dir, entries });
        }
        if (path === "/api/workspaces/files/read") {
          const dir = url.searchParams.get("directory") ?? "";
          const rel = url.searchParams.get("path") ?? "";
          const full = join(dir, ...rel.split("/"));
          if (!existsSync(full)) return Response.json({ code: 404, message: "not found" }, { status: 404 });
          return new Response(readFileSync(full));
        }
        if (path === "/api/workspaces/files/write") {
          const dir = url.searchParams.get("directory") ?? "";
          const rel = url.searchParams.get("path") ?? "";
          const full = join(dir, ...rel.split("/"));
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, Buffer.from(await req.arrayBuffer()));
          return new Response(null, { status: 204 });
        }
        if (path === "/api/workspaces/files/mkdir") {
          const body = await req.json() as { directory: string; path: string };
          mkdirSync(join(body.directory, ...body.path.split("/")), { recursive: true });
          return new Response(null, { status: 204 });
        }
        if (path === "/api/workspaces/files/rename") {
          const body = await req.json() as { directory: string; path: string; target: string };
          const from = join(body.directory, ...body.path.split("/"));
          const to = join(body.directory, ...body.target.split("/"));
          mkdirSync(dirname(to), { recursive: true });
          writeFileSync(to, readFileSync(from));
          rmSync(from, { force: true });
          return new Response(null, { status: 204 });
        }
        if (path === "/api/workspaces/files/remove") {
          const body = await req.json() as { directory: string; path: string; recursive?: boolean };
          rmSync(join(body.directory, ...body.path.split("/")), { recursive: Boolean(body.recursive), force: true });
          return new Response(null, { status: 204 });
        }
        if (path === "/api/shareClient/sync") {
          return okJson({ running: false, phase: "完成", total: 0, done: 0, bytes: 0, pushed: 0, pulled: 0, conflicts: [], error: "", finishedAt: Date.now() });
        }
        if (path === "/api/shareClient/push") return okJson({ pushed: [] });
        if (path === "/api/shareClient/cleanup") return okJson({ removed: [], kept: [] });
        return Response.json({ code: 404, message: "unknown route" }, { status: 404 });
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        const message = error instanceof Error ? error.message : String(error);
        return Response.json({ code: status, message }, { status });
      }
    },
  });

  serverUrl = `http://127.0.0.1:${server.port}`;
  fakeWindow.location.origin = serverUrl;
  fakeWindow.location.href = `${serverUrl}/`;
  settings.value = { share: { server: serverUrl, password: sharePassword, name: "作者甲" } };
  stopServer = () => server.stop(true);
});

afterEach(() => {
  globalThis.fetch = wrappedFetch;
  eventStreamDelayMs = 0;
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

afterAll(() => {
  stopServer();
  try { rmSync(hostDataDir, { recursive: true, force: true }); } catch {}
});

describe("ShareSession (session.ts) 拒绝编辑与重命名保护", () => {
  test("新建画布的首次 ops 发送失败后，后续小编辑不会删除作者本地画布并自动补发整份文档", async () => {
    const { id } = await host.createProject("session-fail-ops", { "已有画布.json": makeCanvasDoc([]) });
    const wsDir = makeTempDir("author");
    const newCanvasPath = join(wsDir, "新画布.json");
    const initialDoc = {
      toonflowCanvas: true,
      nodes: [{ id: "n1", type: "remote-imageNode", position: { x: 10, y: 20 }, data: { label: "初稿" } }],
      edges: [],
    };
    const editedDoc = {
      toonflowCanvas: true,
      nodes: [{ id: "n1", type: "remote-imageNode", position: { x: 100, y: 200 }, data: { label: "修改后" } }],
      edges: [],
    };
    writeFileSync(newCanvasPath, JSON.stringify(initialDoc));

    let failedFirstCreateOps = false;
    let opsCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/share/ops")) {
        opsCalls++;
        const body = JSON.parse(String(init?.body ?? "{}")) as { doc?: string };
        if (body.doc === "新画布.json" && !failedFirstCreateOps) {
          failedFirstCreateOps = true;
          throw new Error("simulated network drop on first ops");
        }
      }
      return wrappedFetch(input, init);
    }) as typeof fetch;

    const session = new ShareSession(wsDir, { id, name: "session-fail-ops", server: serverUrl });
    try {
      await waitFor(() => session.online);
      // 模拟作者新建画布后，第一次 ops 发送失败（网络闪断）
      session.local("新画布.json", "canvas", initialDoc);
      await waitFor(() => failedFirstCreateOps);
      await new Promise(resolve => setTimeout(resolve, 40));

      // 作者接着做一次小编辑（diff 仅含节点位置与标签变化，不含 toonflowCanvas 标记）
      session.local("新画布.json", "canvas", editedDoc);
      await waitFor(() => opsCalls >= 2);
      await new Promise(resolve => setTimeout(resolve, 80));

      // 关键断言 1：作者磁盘上的唯一画布绝对没有被删！
      expect(existsSync(newCanvasPath)).toBe(true);
      // 关键断言 2：服务器已经收到补发的整份完整画布（含 toonflowCanvas 标记和第二次编辑）！
      const checker = await host.join(id, "检查员", "#67c23a");
      expect(checker.docs["新画布.json"]?.toonflowCanvas).toBe("true");
      expect(checker.docs["新画布.json"]?.["nodes/n1"]).toContain("修改后");
      host.leave(checker.token);
    } finally {
      session.close();
    }
  });

  test("他人真删已同步画布后的迟到编辑，挪入 .toonflowShare/removed 留底而非永久删除", async () => {
    const { id } = await host.createProject("session-removed-discard", {
      "共享画布.json": makeCanvasDoc([{ id: "n1", data: { label: "原内容" } }]),
    });
    const wsDir = makeTempDir("discard");
    const canvasFile = join(wsDir, "共享画布.json");
    writeFileSync(canvasFile, JSON.stringify({ toonflowCanvas: true, nodes: [{ id: "n1", data: { label: "原内容" } }], edges: [] }));

    const peer = await host.join(id, "成员B", "#67c23a");
    const session = new ShareSession(wsDir, { id, name: "session-removed-discard", server: serverUrl });
    try {
      await waitFor(() => session.online);
      // 模拟 SSE 尚未把 docRemoved 送到前，本机就发出迟到编辑
      eventStreamDelayMs = 200;
      await host.removeDoc(peer.token, "共享画布.json");

      session.local("共享画布.json", "canvas", {
        toonflowCanvas: true,
        nodes: [{ id: "n1", data: { label: "迟到改动" } }],
        edges: [],
      });
      await waitFor(() => !existsSync(canvasFile));

      const removedDir = join(wsDir, ".toonflowShare", "removed");
      expect(existsSync(removedDir)).toBe(true);
      const backups = readdirSync(removedDir).filter(name => name.endsWith(".removed"));
      expect(backups.length).toBeGreaterThanOrEqual(1);
    } finally {
      session.close();
      host.leave(peer.token);
    }
  });

  test("他人重命名画布时的并发编辑自动落到新画布名，不误删也不丢失", async () => {
    const { id } = await host.createProject("session-rename-race", {
      "旧名画布.json": makeCanvasDoc([{ id: "n1", data: { label: "初始" } }]),
    });
    const wsDir = makeTempDir("rename");
    const oldFile = join(wsDir, "旧名画布.json");
    const newFile = join(wsDir, "新名画布.json");
    writeFileSync(oldFile, JSON.stringify({ toonflowCanvas: true, nodes: [{ id: "n1", data: { label: "初始" } }], edges: [] }));

    const peer = await host.join(id, "成员B", "#67c23a");
    const session = new ShareSession(wsDir, { id, name: "session-rename-race", server: serverUrl });
    try {
      await waitFor(() => session.online);
      eventStreamDelayMs = 120;
      await host.renameDoc(peer.token, "旧名画布.json", "新名画布.json");

      session.local("旧名画布.json", "canvas", {
        toonflowCanvas: true,
        nodes: [{ id: "n1", data: { label: "并发编辑成功到达" } }],
        edges: [],
      });
      await waitFor(() => existsSync(newFile));
      await new Promise(resolve => setTimeout(resolve, 120));

      expect(session.error.value).toBe("");
      const checker = await host.join(id, "检查员", "#e6a23c");
      expect(checker.docs["新名画布.json"]?.["nodes/n1"]).toContain("并发编辑成功到达");
      expect(checker.docs["旧名画布.json"]).toBeUndefined();
      host.leave(checker.token);
    } finally {
      session.close();
      host.leave(peer.token);
    }
  });

  test("自己重命名画布后再新建同名画布，两份画布在服务端保持独立且完整", async () => {
    const { id } = await host.createProject("session-self-rename-recreate", {
      "画布1.json": makeCanvasDoc([{ id: "nOld", data: { label: "原画布1内容" } }]),
    });
    const wsDir = makeTempDir("self-rename");
    const oldDoc = {
      toonflowCanvas: true,
      nodes: [{ id: "nOld", type: "remote-imageNode", position: { x: 0, y: 0 }, data: { label: "原画布1内容" } }],
      edges: [],
    };
    const newDoc = {
      toonflowCanvas: true,
      nodes: [{ id: "nNew", type: "remote-imageNode", position: { x: 20, y: 30 }, data: { label: "全新画布1内容" } }],
      edges: [],
    };
    writeFileSync(join(wsDir, "画布1.json"), JSON.stringify(oldDoc));

    const session = new ShareSession(wsDir, { id, name: "session-self-rename-recreate", server: serverUrl });
    try {
      await waitFor(() => session.online);
      const files = useWorkspaceFiles(wsDir);
      // 自己在同一会话把 画布1.json 改名为 第1集.json
      await files.rename("画布1.json", "第1集.json");
      await new Promise(resolve => setTimeout(resolve, 80));

      // 紧接着在同一会话新建同名 画布1.json 并同步
      await files.writeJson("画布1.json", newDoc);
      await waitFor(() => session.hasDoc("画布1.json") && session.hasDoc("第1集.json"));
      await new Promise(resolve => setTimeout(resolve, 150));

      const checker = await host.join(id, "检查员", "#e6a23c");
      // 第1集.json 必须保持原样（只有 nOld，绝不能被新画布1的 nNew 污染）
      expect(checker.docs["第1集.json"]?.toonflowCanvas).toBe("true");
      expect(checker.docs["第1集.json"]?.["nodes#"]).toBe(JSON.stringify(["nOld"]));
      expect(checker.docs["第1集.json"]?.["nodes/nOld"]).toContain("原画布1内容");
      expect(checker.docs["第1集.json"]?.["nodes/nNew"]).toBeUndefined();
      // 新画布1.json 必须独立完整地到达服务器（只有 nNew）
      expect(checker.docs["画布1.json"]?.toonflowCanvas).toBe("true");
      expect(checker.docs["画布1.json"]?.["nodes#"]).toBe(JSON.stringify(["nNew"]));
      expect(checker.docs["画布1.json"]?.["nodes/nNew"]).toContain("全新画布1内容");
      expect(checker.docs["画布1.json"]?.["nodes/nOld"]).toBeUndefined();
      host.leave(checker.token);
    } finally {
      session.close();
    }
  });

  test("他人重命名画布后再新建同名画布，两份画布在服务端保持独立且完整", async () => {
    const { id } = await host.createProject("session-peer-rename-recreate", {
      "画布1.json": makeCanvasDoc([{ id: "nOld", data: { label: "原画布1内容" } }]),
    });
    const wsDir = makeTempDir("peer-rename");
    const oldDoc = {
      toonflowCanvas: true,
      nodes: [{ id: "nOld", type: "remote-imageNode", position: { x: 0, y: 0 }, data: { label: "原画布1内容" } }],
      edges: [],
    };
    const newDoc = {
      toonflowCanvas: true,
      nodes: [{ id: "nNew", type: "remote-imageNode", position: { x: 40, y: 50 }, data: { label: "新建画布1内容" } }],
      edges: [],
    };
    writeFileSync(join(wsDir, "画布1.json"), JSON.stringify(oldDoc));

    const peer = await host.join(id, "成员B", "#67c23a");
    const session = new ShareSession(wsDir, { id, name: "session-peer-rename-recreate", server: serverUrl });
    try {
      await waitFor(() => session.online);
      // 成员 B 把 画布1.json 改名为 第1集.json，真实 SSE 事件流把 docRenamed 送达本会话
      await host.renameDoc(peer.token, "画布1.json", "第1集.json");
      await waitFor(() => session.hasDoc("第1集.json") && !session.hasDoc("画布1.json"));

      // 本会话紧接着新建同名 画布1.json
      const files = useWorkspaceFiles(wsDir);
      await files.writeJson("画布1.json", newDoc);
      await waitFor(() => session.hasDoc("画布1.json"));
      await new Promise(resolve => setTimeout(resolve, 150));

      const checker = await host.join(id, "检查员", "#e6a23c");
      expect(checker.docs["第1集.json"]?.toonflowCanvas).toBe("true");
      expect(checker.docs["第1集.json"]?.["nodes#"]).toBe(JSON.stringify(["nOld"]));
      expect(checker.docs["第1集.json"]?.["nodes/nOld"]).toContain("原画布1内容");
      expect(checker.docs["第1集.json"]?.["nodes/nNew"]).toBeUndefined();

      expect(checker.docs["画布1.json"]?.toonflowCanvas).toBe("true");
      expect(checker.docs["画布1.json"]?.["nodes#"]).toBe(JSON.stringify(["nNew"]));
      expect(checker.docs["画布1.json"]?.["nodes/nNew"]).toContain("新建画布1内容");
      expect(checker.docs["画布1.json"]?.["nodes/nOld"]).toBeUndefined();
      host.leave(checker.token);
    } finally {
      session.close();
      host.leave(peer.token);
    }
  });

  test("断网编辑失败期间他人删除画布，重连后打开的画布不缩成残片、服务端无残片且完整本地版留在 removed", async () => {
    const initialNodes = [
      { id: "n1", type: "remote-imageNode", position: { x: 0, y: 0 }, data: { label: "节点1" } },
      { id: "n2", type: "remote-imageNode", position: { x: 100, y: 0 }, data: { label: "节点2" } },
      { id: "n3", type: "remote-imageNode", position: { x: 200, y: 0 }, data: { label: "节点3" } },
    ];
    const { id } = await host.createProject("session-reconnect-deleted", {
      "画布1.json": makeCanvasDoc(initialNodes),
    });
    const wsDir = makeTempDir("reconnect-del");
    const canvasFile = join(wsDir, "画布1.json");
    const localDoc = { toonflowCanvas: true, nodes: initialNodes.map(n => ({ ...n, data: { ...n.data } })), edges: [] };
    writeFileSync(canvasFile, JSON.stringify(localDoc));

    let dropNetwork = false;
    let failedOps = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (dropNetwork && url.includes("/api/share/ops")) {
        failedOps = true;
        throw new Error("simulated offline on ops");
      }
      return wrappedFetch(input, init);
    }) as typeof fetch;

    const peer = await host.join(id, "成员B", "#67c23a");
    const session = new ShareSession(wsDir, { id, name: "session-reconnect-deleted", server: serverUrl });
    try {
      await waitFor(() => session.online);
      let currentDoc: Record<string, unknown> = structuredClone(localDoc);
      const appliedNodeCounts: number[] = [];
      let removedCalled = false;
      session.bind("画布1.json", "canvas", {
        apply(doc) {
          currentDoc = doc;
          const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
          appliedNodeCounts.push(nodes.length);
        },
        removed() { removedCalled = true; },
        snapshot: () => structuredClone(currentDoc),
      });

      // 模拟断网，用户在打开的画布里修改 n1，ops 发送失败
      dropNetwork = true;
      const editedDoc = {
        toonflowCanvas: true,
        nodes: [
          { ...initialNodes[0]!, data: { label: "节点1-断网编辑" } },
          initialNodes[1]!,
          initialNodes[2]!,
        ],
        edges: [],
      };
      currentDoc = structuredClone(editedDoc);
      session.local("画布1.json", "canvas", editedDoc);
      await waitFor(() => failedOps);

      // 断网期间服务器连接失效，且成员 B 删除了 画布1.json
      const oldToken = (session as unknown as { token: string }).token;
      host.leave(oldToken);
      await host.removeDoc(peer.token, "画布1.json");

      // 恢复网络并触发重连
      dropNetwork = false;
      await (session as unknown as { connect(): Promise<void> }).connect();
      await new Promise(resolve => setTimeout(resolve, 150));

      // 1. 打开的画布绝不能缩成只有 1 个节点的残片！
      expect(appliedNodeCounts.every(count => count === 3)).toBe(true);
      expect(removedCalled).toBe(true);
      // 2. 服务器上绝不能出现旧名残片！
      const checker = await host.join(id, "检查员", "#e6a23c");
      expect(checker.docs["画布1.json"]).toBeUndefined();
      host.leave(checker.token);
      // 3. 完整的 3 节点本地版本（含断网编辑）必须保存在 .toonflowShare/removed！
      const removedDir = join(wsDir, ".toonflowShare", "removed");
      expect(existsSync(removedDir)).toBe(true);
      const backups = readdirSync(removedDir).filter(name => name.endsWith(".removed"));
      expect(backups.length).toBeGreaterThanOrEqual(1);
      const saved = JSON.parse(readFileSync(join(removedDir, backups[0]!), "utf8")) as { nodes?: { id: string; data?: { label?: string } }[] };
      expect(saved.nodes?.map(n => n.id)).toEqual(["n1", "n2", "n3"]);
      expect(saved.nodes?.[0]?.data?.label).toBe("节点1-断网编辑");
    } finally {
      session.close();
      host.leave(peer.token);
    }
  });

  test("断网编辑失败期间他人重命名画布，重连后编辑应用到新画布名且打开的画布不缩成残片", async () => {
    const initialNodes = [
      { id: "n1", type: "remote-imageNode", position: { x: 0, y: 0 }, data: { label: "节点1" } },
      { id: "n2", type: "remote-imageNode", position: { x: 100, y: 0 }, data: { label: "节点2" } },
      { id: "n3", type: "remote-imageNode", position: { x: 200, y: 0 }, data: { label: "节点3" } },
    ];
    const { id } = await host.createProject("session-reconnect-renamed", {
      "画布1.json": makeCanvasDoc(initialNodes),
    });
    const wsDir = makeTempDir("reconnect-rename");
    const canvasFile = join(wsDir, "画布1.json");
    const localDoc = { toonflowCanvas: true, nodes: initialNodes.map(n => ({ ...n, data: { ...n.data } })), edges: [] };
    writeFileSync(canvasFile, JSON.stringify(localDoc));

    let dropNetwork = false;
    let failedOps = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (dropNetwork && url.includes("/api/share/ops")) {
        failedOps = true;
        throw new Error("simulated offline on ops");
      }
      return wrappedFetch(input, init);
    }) as typeof fetch;

    const peer = await host.join(id, "成员B", "#67c23a");
    const session = new ShareSession(wsDir, { id, name: "session-reconnect-renamed", server: serverUrl });
    try {
      await waitFor(() => session.online);
      let currentDoc: Record<string, unknown> = structuredClone(localDoc);
      const appliedNodeCounts: number[] = [];
      session.bind("画布1.json", "canvas", {
        apply(doc) {
          currentDoc = doc;
          const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
          appliedNodeCounts.push(nodes.length);
        },
        snapshot: () => structuredClone(currentDoc),
      });

      // 断网期间编辑 n1，ops 发送失败
      dropNetwork = true;
      const editedDoc = {
        toonflowCanvas: true,
        nodes: [
          { ...initialNodes[0]!, data: { label: "节点1-重连后落到新名" } },
          initialNodes[1]!,
          initialNodes[2]!,
        ],
        edges: [],
      };
      currentDoc = structuredClone(editedDoc);
      session.local("画布1.json", "canvas", editedDoc);
      await waitFor(() => failedOps);

      // 断网期间连接失效，成员 B 把 画布1.json 改名为 第1集.json
      const oldToken = (session as unknown as { token: string }).token;
      host.leave(oldToken);
      await host.renameDoc(peer.token, "画布1.json", "第1集.json");

      // 恢复网络并触发重连
      dropNetwork = false;
      await (session as unknown as { connect(): Promise<void> }).connect();
      await new Promise(resolve => setTimeout(resolve, 150));

      // 1. 打开的画布绝不能缩成残片，始终保持完整 3 节点！
      expect(appliedNodeCounts.length).toBeGreaterThanOrEqual(2);
      expect(appliedNodeCounts.every(count => count === 3)).toBe(true);
      const finalNodes = (currentDoc.nodes as { id: string; data?: { label?: string } }[]) ?? [];
      expect(finalNodes.map(n => n.id)).toEqual(["n1", "n2", "n3"]);
      expect(finalNodes[0]?.data?.label).toBe("节点1-重连后落到新名");
      // 2. 服务器上绝不能出现旧名残片，且 第1集.json 完整包含本次编辑！
      const checker = await host.join(id, "检查员", "#e6a23c");
      expect(checker.docs["画布1.json"]).toBeUndefined();
      expect(checker.docs["第1集.json"]?.["nodes#"]).toBe(JSON.stringify(["n1", "n2", "n3"]));
      expect(checker.docs["第1集.json"]?.["nodes/n1"]).toContain("节点1-重连后落到新名");
      host.leave(checker.token);
    } finally {
      session.close();
      host.leave(peer.token);
    }
  });
});

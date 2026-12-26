// 共享项目的实时会话：连接共享服务器，同步结构文档（画布、剪辑工程）的条目，转发在线状态，触发文件推送与下载。
// 每个文档保存「服务器确认的条目」和「自己尚未确认的改动」，显示两者合并的结果；自己的改动经服务器回传后才清掉，
// 因此所有人最终一致，同一条目以服务器最后收到的为准。见 docs/sharedProjects.md。
import { ref, shallowRef } from "vue";
import useWorkspaceFiles, { invalidateWorkspaceUrls, onWorkspaceChange, type WorkspaceChange } from "@/lib/workspaceFiles";
import { cleanupTrashedFiles, colorOf, errorText, hostRequest, markerName, pullFiles, pushFiles, shareSettings, startSync, type ShareMarker } from "./api";
import { decode, diff, encode, filePaths, type Entries, type Op } from "./entries";

export type DocKind = "canvas" | "video";
/** 编辑宣告：正在编辑（edit）、正在生成（generate）或 Agent 正在修改（agent）某个节点，别人据此只读；先开始的优先。 */
export type EditKind = "edit" | "generate" | "agent";
export type EditClaim = { key: string; label: string; since: number; kind?: EditKind };
export type PresenceState = { doc?: string; panel?: DocKind; selection?: string[]; agent?: boolean; editing?: EditClaim[] | EditClaim | null };
/**
 * idle：没有改动超过 IDLE_RELEASE_MS 时自动撤销并调用 onExpire；传 false 跑多久都不放（生成），传毫秒数按这个时长放开（Agent 修改，防止卡住时一直占着）；
 * takeover：接手别人的编辑，排到对方前面，对方那边随之变为只读。
 */
export type ClaimOptions = { label?: string; kind?: EditKind; idle?: boolean | number; takeover?: boolean; onExpire?: () => void };
type ClaimHolder = { label: string; kind: EditKind; idleMs: number | null; onExpire?: () => void };
export const IDLE_RELEASE_MS = 5 * 60 * 1000;
export const nodeLockKey = (nodeId: string) => `node:${nodeId}`;
/** 剪辑工程一条时间线一把锁；批注标记（markers）不受锁限制。 */
export const videoLockKey = (path: string) => `video:${path}`;
export const claimsOf = (state: PresenceState | null | undefined): EditClaim[] => !state?.editing ? [] : Array.isArray(state.editing) ? state.editing : [state.editing];
/** 宣告在别人那里显示的动作。 */
export const claimAction = (claim: { kind?: EditKind }) => claim.kind === "generate" ? "正在生成" : claim.kind === "agent" ? "的 Agent 正在修改" : "正在编辑";
export type Peer = { clientId: string; name: string; color: string; state: PresenceState | null };
export type DocAdapter = {
  /** 把合并后的整份文档应用到面板（远端改动、连接后的服务器版本）。 */
  apply(doc: Record<string, unknown>): void;
  /** 引用的文件下载到本机后通知，面板据此刷新预览。 */
  filesArrived?(paths: string[]): void;
  /** 文档被别人删除。 */
  removed?(): void;
  /** 面板当前内容；连接后服务器还没有这个文档时（新建的画布、工程）用它加入共享。 */
  snapshot?(): Record<string, unknown>;
};
/** toonflow:share-docs-changed 事件的内容，路径相对工作区。 */
export type ShareDocsChange = { directory: string; kind?: DocKind; added?: string; removed?: string; renamed?: { from: string; to: string } };
type JoinResult = {
  clientId: string; token: string; name: string; docs: Record<string, Record<string, string>>; peers: Peer[];
  renamedDocs?: Record<string, string>; removedDocs?: Record<string, number>;
};
type DocState = {
  path: string;
  serverPath: string;
  confirmed: Entries;
  pending: Map<string, { v: string | null; seq: number }>;
  kind?: DocKind;
};
type ShareEvent =
  | { type: "ops"; doc: string; ops: Op[]; from: string; seq: number }
  | { type: "docRemoved"; doc: string; from: string }
  | { type: "docRenamed"; from: string; to: string; by: string }
  | { type: "fileChanged"; path: string; from?: string }
  | { type: "fileTrashed"; path: string; hash?: string; actionId?: string; from?: string }
  | { type: "presence"; clientId: string; name: string; color: string; state: PresenceState | null }
  | { type: "leave"; clientId: string }
  | { type: "projectRemoved" };

const canvasRuntime = new Set(["selected", "dragging", "resizing", "initialized", "computedPosition", "handleBounds", "dimensions", "isParent", "events", "sourceNode", "targetNode", "sourceX", "sourceY", "targetX", "targetY"]);
/** 不同步的运行态：选中、拖动中、测量结果；画布视角各看各的。 */
export function encodeDoc(kind: DocKind, doc: Record<string, unknown>) {
  const { viewport: _viewport, toonflowCanvas: _canvas, toonflowVideo: _video, ...rest } = doc;
  // 标记字段总在条目里，未绑定面板的客户端据此判断文档类型。
  const marked = kind === "canvas" ? { toonflowCanvas: true, ...rest } : { toonflowVideo: true, ...rest, ...(doc.viewport === undefined ? {} : { viewport: doc.viewport }) };
  return encode(marked, (_key, item) => kind === "canvas" ? Object.fromEntries(Object.entries(item).filter(([key]) => !canvasRuntime.has(key))) : item);
}

const kindOf = (doc: unknown): DocKind | undefined => {
  if (!doc || typeof doc !== "object") return;
  if ((doc as { toonflowCanvas?: unknown }).toonflowCanvas === true) return "canvas";
  if ((doc as { toonflowVideo?: unknown }).toonflowVideo === true) return "video";
};

const same = (a: string, b: string) => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();
const isExportPath = (path: string) => /^exports(?:[\\/]|$)/i.test(path);
const hidden = (path: string) => path.replaceAll("\\", "/").split("/").some(part => part.startsWith("."));

// 本机同步过的文档路径存在项目的隐藏目录里（不同步）。重新连上时，服务器已没有、本机同步过的文档是别人在本机没开项目时
// 删掉或移走的，挪进 removed 留底，不再当成离线新建的加回共享。
const stateFolder = ".toonflowShare";
const knownDocsFile = `${stateFolder}/docs.json`;
const removedFolder = `${stateFolder}/removed`;

export class ShareSession {
  /** removed：服务器上已没有这个项目（被删除），不再重连。 */
  readonly status = ref<"connecting" | "online" | "offline" | "removed">("connecting");
  readonly error = ref("");
  readonly peers = ref<Peer[]>([]);
  readonly projectName = ref("");
  /** 自己当前的编辑宣告；别人谁优先要和它比较，所以是响应式的。 */
  readonly ownClaims = shallowRef<EditClaim[]>([]);
  readonly name: string;
  readonly color: string;
  clientId = "";
  private token = "";
  private events: EventSource | null = null;
  private docs = new Map<string, DocState>();
  private adapters = new Map<string, DocAdapter>();
  private adapterKinds = new Map<string, DocKind>();
  private seq = 0;
  private sending: Promise<void> = Promise.resolve();
  private presence: PresenceState = {};
  private presenceTimer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private syncTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pushQueue = new Set<string>();
  private pushTimer?: ReturnType<typeof setTimeout>;
  private pushing: Promise<unknown> = Promise.resolve();
  private cleanupQueue = new Map<string, string | undefined>();
  private cleanupTimer?: ReturnType<typeof setTimeout>;
  private claims = new Map<string, { since: number; active: number; holders: Set<ClaimHolder> }>();
  private idleTimer?: ReturnType<typeof setInterval>;
  private stopWatching: () => void;
  private closed = false;
  private files: ReturnType<typeof useWorkspaceFiles>;
  private knownDocs: Promise<Set<string>>;
  private knownText = "";
  private knownTimer?: ReturnType<typeof setTimeout>;

  constructor(readonly directory: string, readonly marker: ShareMarker) {
    const settings = shareSettings();
    this.name = settings.name || "未命名";
    this.color = colorOf(this.name);
    this.files = useWorkspaceFiles(directory);
    this.projectName.value = marker.name;
    this.knownDocs = this.loadKnownDocs();
    this.stopWatching = onWorkspaceChange(change => { this.localChange(change); this.rememberDocs(); });
    window.addEventListener("pagehide", this.leaveOnUnload);
    void this.connect();
  }

  get online() { return this.status.value === "online"; }

  private host<T>(path: string, body?: unknown) {
    const { password } = shareSettings();
    return hostRequest<T>(this.marker.server, password, path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  }

  // ---- 连接 ----

  private async connect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    this.status.value = this.status.value === "online" ? "offline" : this.status.value;
    try {
      const joined = await this.host<JoinResult>("join", { projectId: this.marker.id, name: this.name, color: this.color });
      if (this.closed) return void this.host("leave", { token: joined.token }).catch(() => {});
      this.clientId = joined.clientId;
      this.token = joined.token;
      this.projectName.value = joined.name;
      this.peers.value = joined.peers;
      // 以服务器为准；断线前未确认的编辑只应用到已有文档或服务器确认的新名称，绝不用残片凭空造画布。
      const known = await this.knownDocs;
      if (this.closed) return void this.host("leave", { token: joined.token }).catch(() => {});
      const prevDocs = this.docs;
      this.docs = new Map(Object.entries(joined.docs).filter(([path]) => !isExportPath(path)).map(([path, entries]) => [path, {
        path, serverPath: path, confirmed: new Map(Object.entries(entries)), pending: new Map(), kind: prevDocs.get(path)?.kind,
      }]));
      this.openEvents();
      this.status.value = "online";
      const handledMissing = new Set<string>();
      const pendingFileOps: Promise<unknown>[] = [];

      for (const [oldPath, prevState] of prevDocs) {
        if (!prevState.pending.size) continue;
        const pendingOps = [...prevState.pending].map(([k, { v }]) => ({ k, v }));
        const existingKey = this.docKey(oldPath);
        const existing = this.docs.get(existingKey);
        if (existing) {
          this.send(existing, pendingOps);
          continue;
        }
        // 断网期间他人把该已同步画布重命名：把未发送编辑应用到新名称，并迁移已打开的面板与本地文件。
        const renamedTo = prevState.confirmed.size > 0 ? this.resolveServerRename(joined.renamedDocs, oldPath) : null;
        if (renamedTo) {
          const targetState = this.docs.get(renamedTo);
          if (targetState) {
            this.send(targetState, pendingOps);
            pendingFileOps.push(this.applyReconnectRename(oldPath, renamedTo, prevState.kind ?? this.adapterKinds.get(oldPath)));
            handledMissing.add(oldPath.toLowerCase());
            continue;
          }
        }
        // 断网期间他人删除了已同步画布：绝不缩成残片也不发往服务器，把完整本地版本留底到 .toonflowShare/removed。
        const wasSynced = prevState.confirmed.size > 0 || known.has(oldPath.toLowerCase()) || this.hasTrackedKey(joined.removedDocs, oldPath);
        if (wasSynced) {
          const fullDoc = this.fullLocalDoc(oldPath, prevState);
          handledMissing.add(oldPath.toLowerCase());
          pendingFileOps.push(this.discard(oldPath, fullDoc));
          continue;
        }
        // 断网前本机刚新建、从未同步的文档：仅在拥有完整画布/工程内容时作为新文档发送，绝不发送残片。
        const fullDoc = this.fullLocalDoc(oldPath, prevState);
        const kind = prevState.kind ?? this.adapterKinds.get(oldPath) ?? kindOf(fullDoc);
        if (fullDoc && kind) {
          this.local(oldPath, kind, fullDoc);
          handledMissing.add(oldPath.toLowerCase());
        }
      }

      for (const [key, adapter] of [...this.adapters]) {
        if (this.docs.has(key) || handledMissing.has(key.toLowerCase())) continue;
        const renamedTo = this.resolveServerRename(joined.renamedDocs, key);
        if (renamedTo && this.docs.has(renamedTo)) {
          pendingFileOps.push(this.applyReconnectRename(key, renamedTo, this.adapterKinds.get(key)));
          continue;
        }
        if (known.has(key.toLowerCase()) || this.hasTrackedKey(joined.removedDocs, key)) {
          pendingFileOps.push(this.discard(key, adapter.snapshot?.()));
        } else if (adapter.snapshot) {
          this.local(key, this.adapterKinds.get(key)!, adapter.snapshot());
        }
      }

      for (const path of this.docs.keys()) this.refresh(path);
      if (pendingFileOps.length) await Promise.all(pendingFileOps);
      await this.adoptLocalDocs(known);
      // 先等未确认改动和离线新建文档全部落到服务器，再开始文件对账，确保自动恢复与 14 天后重传都能看到最新引用。
      await this.sending;
      if (this.closed) return;
      this.rememberDocs();
      this.error.value = "";
      this.sendPresence();
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => this.sendPresence(), 20000);
      clearInterval(this.syncTimer);
      void startSync(this.directory, this.clientId).catch(() => {});
      this.syncTimer = setInterval(() => void startSync(this.directory, this.clientId).catch(() => {}), 30000);
    } catch (error) {
      if ((error as { gone?: boolean }).gone) return this.markRemoved();
      this.error.value = errorText(error, "连不上共享服务器");
      this.status.value = "offline";
      this.reconnectTimer = setTimeout(() => void this.connect(), 3000);
    }
  }

  private openEvents() {
    this.events?.close();
    const events = new EventSource(`${this.marker.server.replace(/\/+$/, "")}/api/share/events?token=${encodeURIComponent(this.token)}`);
    this.events = events;
    events.onopen = () => {
      if (this.events !== events) return;
      this.status.value = "online";
      this.error.value = "";
    };
    events.onmessage = message => {
      if (this.events !== events) return;
      try { this.handle(JSON.parse(message.data) as ShareEvent); this.rememberDocs(); } catch (error) { console.error("共享事件处理失败", error); }
    };
    events.onerror = () => {
      if (this.events !== events || this.status.value === "removed") return;
      this.status.value = "offline";
      // 浏览器会自动重连同一地址；连接已被服务器清掉（超过 60 秒）时重新加入。
      if (events.readyState === EventSource.CLOSED) {
        events.close();
        this.events = null;
        this.reconnectTimer = setTimeout(() => void this.connect(), 2000);
      }
    };
  }

  /** 项目已从共享服务器删除：停掉连接和同步，等用户决定转为本地项目。 */
  private markRemoved() {
    this.stop();
    this.status.value = "removed";
    this.error.value = "";
    this.peers.value = [];
  }

  /** 转为普通本地项目：删掉标记文件，本地内容保持不变。 */
  async detach() {
    this.close();
    await this.files.remove(markerName);
  }

  /** 只有本机退出共享：断开连接，标记改为已退出，之后可在同一文件夹重新加入。别人继续共享。 */
  async leave() {
    this.close();
    await this.files.writeJson(markerName, { ...this.marker, left: true });
  }

  close() {
    if (this.closed) return;
    if (this.token && this.status.value !== "removed") void this.host("leave", { token: this.token }).catch(() => {});
    this.stop();
  }

  private stop() {
    if (this.closed) return;
    this.closed = true;
    this.stopWatching();
    window.removeEventListener("pagehide", this.leaveOnUnload);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.presenceTimer);
    clearTimeout(this.pushTimer);
    clearTimeout(this.cleanupTimer);
    if (this.knownTimer) { clearTimeout(this.knownTimer); void this.writeKnownDocs(this.knownText); }
    clearInterval(this.heartbeat);
    clearInterval(this.syncTimer);
    clearInterval(this.idleTimer);
    this.writeTimers.forEach(timer => clearTimeout(timer));
    this.events?.close();
    this.events = null;
  }

  private leaveOnUnload = () => {
    if (!this.token) return;
    void fetch(`${this.marker.server.replace(/\/+$/, "")}/api/share/leave`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: this.token }) }).catch(() => {});
  };

  // ---- 文档 ----

  private entriesOfState(state: DocState | undefined) {
    const entries: Entries = new Map(state?.confirmed);
    for (const [k, { v }] of state?.pending ?? []) {
      if (v === null) entries.delete(k);
      else entries.set(k, v);
    }
    return entries;
  }

  private display(path: string) {
    return this.entriesOfState(this.docs.get(path));
  }

  private materializeEntries(entries: Entries, kind?: DocKind) {
    const doc = decode(entries);
    const resolved = kind ?? kindOf(doc);
    return resolved === "canvas" ? { toonflowCanvas: true, ...doc } : resolved === "video" ? { toonflowVideo: true, ...doc } : doc;
  }

  private fullLocalDoc(path: string, state: DocState): Record<string, unknown> | undefined {
    const adapterDoc = this.adapters.get(path)?.snapshot?.();
    if (adapterDoc && kindOf(adapterDoc)) return adapterDoc;
    const entries = this.entriesOfState(state);
    if (entries.get("toonflowCanvas") !== "true" && entries.get("toonflowVideo") !== "true") return undefined;
    return this.materializeEntries(entries, state.kind ?? this.adapterKinds.get(path));
  }

  private hasTrackedKey(record: Record<string, unknown> | undefined, path: string) {
    if (!record) return false;
    return Object.keys(record).some(key => same(key, path));
  }

  private resolveServerRename(renamedDocs: Record<string, string> | undefined, path: string): string | null {
    if (!renamedDocs) return null;
    let current = path.replaceAll("\\", "/");
    const visited = new Set<string>();
    while (!visited.has(current.toLowerCase())) {
      visited.add(current.toLowerCase());
      const entry = Object.entries(renamedDocs).find(([key]) => same(key, current));
      if (!entry) break;
      current = entry[1].replaceAll("\\", "/");
    }
    if (same(current, path)) return null;
    const resolved = this.docKey(current);
    return this.docs.has(resolved) ? resolved : null;
  }

  private async applyReconnectRename(from: string, to: string, kind?: DocKind) {
    const fromKey = this.docKey(from);
    clearTimeout(this.writeTimers.get(fromKey));
    this.writeTimers.delete(fromKey);
    const adapter = this.adapters.get(fromKey);
    if (adapter) {
      this.adapters.delete(fromKey);
      if (!this.adapters.has(to)) this.adapters.set(to, adapter);
    }
    const adapterKind = this.adapterKinds.get(fromKey);
    if (adapterKind) {
      this.adapterKinds.delete(fromKey);
      if (!this.adapterKinds.has(to)) this.adapterKinds.set(to, adapterKind);
    }
    const targetState = this.docs.get(to);
    if (targetState && (kind ?? adapterKind)) targetState.kind ??= kind ?? adapterKind;
    await this.files.rename(fromKey, to).catch(() => this.scheduleWrite(to));
    this.announce({ renamed: { from: fromKey, to }, kind: kind ?? adapterKind });
  }

  /** 面板绑定文档：之后远端改动交给面板应用。已连接时立即应用服务器版本。 */
  bind(path: string, kind: DocKind, adapter: DocAdapter) {
    if (isExportPath(path)) return () => {};
    const key = this.docKey(path);
    this.adapters.set(key, adapter);
    this.adapterKinds.set(key, kind);
    const state = this.docs.get(key);
    if (state) state.kind = kind;
    if (this.online && state) adapter.apply(this.materialize(key, kind));
    else if (this.online && adapter.snapshot) this.local(key, kind, adapter.snapshot());
    return () => { if (this.adapters.get(key) === adapter) { this.adapters.delete(key); this.adapterKinds.delete(key); } };
  }

  hasDoc(path: string) {
    return this.docs.has(this.docKey(path));
  }

  /** 同一文件的不同写法（大小写、分隔符）归到已有的文档路径。 */
  private docKey(path: string) {
    const normalized = path.replaceAll("\\", "/");
    for (const key of this.docs.keys()) if (same(key, normalized)) return key;
    for (const key of this.adapters.keys()) if (same(key, normalized)) return key;
    return normalized;
  }

  private materialize(path: string, kind?: DocKind) {
    return this.materializeEntries(this.display(path), kind);
  }

  /** 本地改动：与当前显示比较，只发送变化的条目。未连接时不接受（界面此时已遮住，避免离线改动覆盖服务器）。 */
  local(path: string, kind: DocKind, doc: Record<string, unknown>) {
    if (!this.online || isExportPath(path)) return false;
    const key = this.docKey(path);
    const state = this.docs.get(key) ?? { path: key, serverPath: key, confirmed: new Map(), pending: new Map(), kind };
    state.kind = kind;
    this.docs.set(key, state);
    const before = this.display(key);
    const after = encodeDoc(kind, doc);
    const ops = diff(before, after);
    if (!ops.length) return true;
    const removedPrefixes: string[] = [];
    for (const op of ops) {
      const node = /^nodes\/(.+)$/.exec(op.k)?.[1];
      if (node) {
        this.touch(nodeLockKey(node));
        if (op.v === null) removedPrefixes.push(`assets/${node}`);
      }
    }
    if (kind === "video" && ops.some(op => !op.k.startsWith("markers"))) this.touch(videoLockKey(key));
    const known = filePaths(before.values());
    const currentPaths = filePaths(after.values());
    const removedPaths = [...known].filter(item => !currentPaths.has(item) && !isExportPath(item));
    const trashRequest = (removedPrefixes.length || removedPaths.length)
      ? { paths: removedPaths, prefixes: removedPrefixes, reason: kind === "canvas" ? "nodeDelete" : "videoEditDelete", actionId: crypto.randomUUID() }
      : undefined;
    this.send(state, ops, trashRequest);
    // 文档里新出现的文件路径立即推送，别人收到条目时文件已在服务器上（或很快到达）。
    for (const item of filePaths(ops.flatMap(op => (op.v === null ? [] : [op.v])))) if (!known.has(item)) this.pushQueue.add(item);
    this.flushPushes();
    return true;
  }

  /** 只在已有完整文档（自带类型标记或面板快照完整）时构造全量 ops；绝不给残片硬塞标记。 */
  private fullDocOps(state: DocState): Op[] {
    const entries = this.entriesOfState(state);
    if (entries.get("toonflowCanvas") === "true" || entries.get("toonflowVideo") === "true") {
      return [...entries].map(([k, v]) => ({ k, v }));
    }
    const adapter = this.adapters.get(state.path);
    const snapshot = adapter?.snapshot?.();
    const kind = state.kind ?? this.adapterKinds.get(state.path) ?? kindOf(snapshot);
    if (snapshot && kind) {
      return [...encodeDoc(kind, snapshot)].map(([k, v]) => ({ k, v }));
    }
    return [];
  }

  private send(state: DocState, ops: Op[], trashRequest?: { paths: string[]; prefixes: string[]; reason: string; actionId: string }) {
    const seq = ++this.seq;
    for (const op of ops) state.pending.set(op.k, { v: op.v, seq });
    // 绑定到该次编辑所属的 DocState 实例：只对该实例自身已排队的编辑跟随重命名，新建同名画布拿到全新实例、绝不混串。
    this.sending = this.sending.then(async () => {
      if (this.closed) return;
      try {
        const targetPath = state.serverPath;
        const hasMarker = ops.some(op => (op.k === "toonflowCanvas" || op.k === "toonflowVideo") && op.v === "true");
        // 若文档尚未获得服务器确认（例如上次建档请求闪断失败）且拥有完整内容，改为发送整份文档，避免局部编辑被拒。
        let sendOps = ops;
        let sendSeq = seq;
        if (state.confirmed.size === 0 && !hasMarker) {
          const fullOps = this.fullDocOps(state);
          if (fullOps.some(op => (op.k === "toonflowCanvas" || op.k === "toonflowVideo") && op.v === "true")) {
            sendOps = fullOps;
            sendSeq = ++this.seq;
            for (const op of sendOps) state.pending.set(op.k, { v: op.v, seq: sendSeq });
          }
        }
        const reply = await this.host<{ n: number; doc?: string; rejected?: "missing" | "removed" }>("ops", {
          token: this.token, doc: targetPath, ops: sendOps, seq: sendSeq,
        });
        if (reply?.doc && !same(reply.doc, targetPath)) {
          state.serverPath = reply.doc;
        } else if (reply?.rejected) {
          if (this.docs.get(state.path) !== state) return;
          const unconfirmed = state.confirmed.size === 0;
          if (reply.rejected === "missing" || unconfirmed) {
            // 服务器尚未收到创建请求（如建档闪断）：绝不删除作者本地画布，仅在有完整文档时重发整份文档。
            const fullOps = this.fullDocOps(state);
            if (fullOps.some(op => (op.k === "toonflowCanvas" || op.k === "toonflowVideo") && op.v === "true")) {
              const retrySeq = ++this.seq;
              for (const op of fullOps) state.pending.set(op.k, { v: op.v, seq: retrySeq });
              await this.host("ops", { token: this.token, doc: state.serverPath, ops: fullOps, seq: retrySeq });
            }
          } else {
            // 确实是被别人真删的已同步文档：把完整本地版本挪入 .toonflowShare/removed 留底，绝不直接永久删除。
            const fullDoc = this.fullLocalDoc(state.path, state);
            this.docs.delete(state.path);
            await this.discard(state.path, fullDoc);
            return;
          }
        }
        if (trashRequest && !this.closed) {
          await this.host("files/trash", {
            projectId: this.marker.id, token: this.token,
            paths: trashRequest.paths, prefixes: trashRequest.prefixes,
            reason: trashRequest.reason, actionId: trashRequest.actionId,
          }).catch(error => {
            if ((error as { status?: number }).status !== 404) console.error("共享文件移入回收站失败", error);
          });
        }
      } catch (error) {
        if ((error as { gone?: boolean }).gone) return this.markRemoved();
        this.error.value = errorText(error, "同步失败");
        if ((error as { status?: number }).status === 410) void this.connect();
      }
    });
  }

  private flushPushes() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      const paths = [...this.pushQueue].filter(path => !isExportPath(path));
      this.pushQueue.clear();
      if (paths.length) this.pushing = pushFiles(this.directory, paths, this.clientId).catch(error => { this.error.value = errorText(error, "文件上传失败"); });
    }, 300);
  }

  /** 排队中和正在上传的文件都推完。 */
  private async pushed() {
    for (let tries = 0; this.pushTimer && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 100));
    await this.pushing;
  }

  /** 应用合并结果：绑定了面板就交给面板，否则写回本地文件。 */
  private refresh(path: string) {
    const adapter = this.adapters.get(path);
    const kind = this.docs.get(path)?.kind;
    if (adapter) adapter.apply(this.materialize(path, kind));
    else this.scheduleWrite(path);
  }

  private scheduleWrite(path: string) {
    clearTimeout(this.writeTimers.get(path));
    this.writeTimers.set(path, setTimeout(() => {
      this.writeTimers.delete(path);
      void this.writeDoc(path).catch(error => console.error("共享文档写入失败", path, error));
    }, 400));
  }

  private async writeDoc(path: string) {
    if (this.adapters.has(path) || !this.docs.has(path)) return;
    const doc = this.materialize(path, this.docs.get(path)?.kind);
    const current = await this.files.readText(path).catch(() => "");
    let viewport: unknown;
    try { viewport = (JSON.parse(current) as { viewport?: unknown }).viewport; } catch { viewport = undefined; }
    // 视角不同步：保留本地文件里的视角。
    const text = docText(doc, viewport);
    if (text === null) return;
    if (text === current) return;
    await writeDocFile(this.files, path, text);
    if (!current) this.announce({ added: path, kind: this.docs.get(path)?.kind });
  }

  /** 别人新建、移动、删除了文档：通知画布列表和文件树就地更新，不用刷新页面。 */
  private announce(change: Omit<ShareDocsChange, "directory">) {
    window.dispatchEvent(new CustomEvent<ShareDocsChange>("toonflow:share-docs-changed", { detail: { directory: this.directory, ...change } }));
  }

  /** 连接后把本地有、服务器没有的文档（离线前新建的画布、剪辑工程）加入共享；本机同步过的说明已被别人删掉或移走，挪走留底。 */
  private async adoptLocalDocs(known: Set<string>) {
    for (const path of await listDocuments(this.files)) {
      if (this.docs.has(this.docKey(path)) || this.adapters.has(this.docKey(path))) continue;
      if (known.has(path.toLowerCase())) { await this.discard(path); continue; }
      const doc = await this.files.readJson<Record<string, unknown>>(path).catch(() => null);
      const kind = kindOf(doc);
      if (doc && kind) this.local(path, kind, doc);
    }
  }

  private async loadKnownDocs() {
    const saved = await this.files.readJson<{ projectId?: unknown; docs?: unknown }>(knownDocsFile).catch(() => null);
    // 重新共享成了另一个服务器项目时，旧记录作废。
    if (saved?.projectId !== this.marker.id || !Array.isArray(saved.docs)) return new Set<string>();
    return new Set(saved.docs.filter((path): path is string => typeof path === "string").map(path => path.toLowerCase()));
  }

  /** 记下服务器确认过内容的文档；自己新建、还没回传确认的不算，免得发送失败时下次连上被当成别人删掉的。 */
  private rememberDocs() {
    if (!this.online) return;
    const docs = [...this.docs].filter(([, state]) => state.confirmed.size).map(([path]) => path).sort();
    const text = JSON.stringify({ projectId: this.marker.id, docs });
    if (text === this.knownText) return;
    this.knownText = text;
    this.knownDocs = Promise.resolve(new Set(docs.map(path => path.toLowerCase())));
    clearTimeout(this.knownTimer);
    this.knownTimer = setTimeout(() => void this.writeKnownDocs(text), 500);
  }

  private async writeKnownDocs(text: string) {
    this.knownTimer = undefined;
    await this.files.mkdir(stateFolder).catch(() => {});
    await this.files.write(knownDocsFile, `${text}\n`).catch(error => console.error("共享文档记录写入失败", error));
  }

  /** 别人在本机没开项目时删掉或移走的文档：挪进 .toonflowShare/removed，不删除；加 .removed 后缀，画布列表不再把它当画布，找回时去掉后缀挪回项目。 */
  private async discard(path: string, fullDoc?: Record<string, unknown>) {
    clearTimeout(this.writeTimers.get(path));
    this.writeTimers.delete(path);
    const kind = this.adapterKinds.get(path);
    this.adapters.get(path)?.removed?.();
    await this.files.mkdir(stateFolder).catch(() => {});
    await this.files.mkdir(removedFolder).catch(() => {});
    const target = `${removedFolder}/${Date.now()}-${path.replaceAll("/", "~")}.removed`;
    if (fullDoc) {
      const current = await this.files.readText(path).catch(() => "");
      let viewport: unknown;
      try { viewport = (JSON.parse(current) as { viewport?: unknown }).viewport; } catch { viewport = undefined; }
      const text = docText(fullDoc, viewport);
      if (text !== null) {
        // 直接把完整本地版本写入隐藏的 removed 目录（不触发 localChange），再移除原路径，确保未落盘的编辑也不丢失。
        await this.files.write(target, text).catch(error => console.error("共享文档留底失败", path, error));
        await this.files.remove(path).catch(() => {});
        this.announce({ removed: path, kind });
        return;
      }
    }
    await this.files.rename(path, target).catch(error => console.error("共享文档留底失败", path, error));
    this.announce({ removed: path, kind });
  }

  private localChange(change: WorkspaceChange) {
    if (!same(change.directory, this.directory) || this.closed) return;
    const path = change.path.replaceAll("\\", "/");
    if (hidden(path) || isExportPath(path) || same(path, markerName)) return;
    if (change.type === "rename" && isExportPath(change.target)) return;
    if (change.type === "write") {
      const key = this.docKey(path);
      if (this.adapters.has(key)) return;
      if (/\.json$/i.test(path) && change.content !== undefined) {
        try {
          const doc = JSON.parse(change.content) as Record<string, unknown>;
          const kind = kindOf(doc);
          if (kind) return void this.local(key, kind, doc);
        } catch { /* 不是 JSON，按普通文件推送 */ }
      }
      const node = /^assets\/([^/]+)\//.exec(path)?.[1];
      if (node) this.touch(nodeLockKey(node));
      this.pushQueue.add(path);
      this.flushPushes();
    } else if (change.type === "rename") {
      const key = this.docKey(path);
      if (this.docs.has(key)) {
        const target = change.target.replaceAll("\\", "/");
        const state = this.docs.get(key)!;
        clearTimeout(this.writeTimers.get(key));
        this.writeTimers.delete(key);
        this.docs.delete(key);
        state.path = target;
        this.docs.set(target, state);
        const adapter = this.adapters.get(key);
        if (adapter) { this.adapters.delete(key); this.adapters.set(target, adapter); }
        const kind = this.adapterKinds.get(key);
        if (kind) { this.adapterKinds.delete(key); this.adapterKinds.set(target, kind); }
        // 把 docs/rename 放进 sending 串行队列：重命名之前已排队的编辑先落到旧名，重命名执行后再更新 state.serverPath，
        // 紧随其后新建的同名画布将拥有全新 DocState 且排在 rename 之后，永不混串。
        if (this.online) {
          this.sending = this.sending.then(async () => {
            if (this.closed) return;
            const fromServer = state.serverPath;
            await this.host("docs/rename", { token: this.token, from: fromServer, to: target }).catch(() => {});
            state.serverPath = target;
          });
        } else {
          state.serverPath = target;
        }
      } else if (!hidden(change.target)) {
        this.pushQueue.add(change.target.replaceAll("\\", "/"));
        this.flushPushes();
      }
    } else if (change.type === "remove") {
      // 删除结构文档后串行通知服务器，再把该文档曾引用的文件交由服务器校验并移入 14 天回收站。
      const removedDocs: { key: string; prefixes: string[]; paths: string[] }[] = [];
      for (const key of [...this.docs.keys()]) {
        if (!same(key, path) && !key.toLowerCase().startsWith(`${path.toLowerCase()}/`)) continue;
        const entries = this.display(key);
        const prefixes = [...entries.keys()].flatMap(k => k.startsWith("nodes/") ? [`assets/${k.slice("nodes/".length)}`] : []);
        const paths = [...filePaths(entries.values())].filter(item => !isExportPath(item));
        removedDocs.push({ key, prefixes, paths });
        this.docs.delete(key);
      }
      if (removedDocs.length && this.online) {
        const actionId = crypto.randomUUID();
        this.sending = this.sending.then(async () => {
          if (this.closed) return;
          const allPrefixes: string[] = [];
          const allPaths: string[] = [];
          for (const item of removedDocs) {
            await this.host("docs/remove", { token: this.token, doc: item.key }).catch(() => {});
            allPrefixes.push(...item.prefixes);
            allPaths.push(...item.paths);
          }
          if ((allPrefixes.length || allPaths.length) && !this.closed) {
            await this.host("files/trash", {
              projectId: this.marker.id, token: this.token,
              paths: [...new Set(allPaths)], prefixes: [...new Set(allPrefixes)],
              reason: "canvasDelete", actionId,
            }).catch(error => {
              if ((error as { status?: number }).status !== 404) console.error("画布关联文件移入回收站失败", error);
            });
          }
        });
      }
    }
  }

  // ---- 事件 ----

  private handle(event: ShareEvent) {
    if ("doc" in event && isExportPath(event.doc)) return;
    if (event.type === "docRenamed" && (isExportPath(event.from) || isExportPath(event.to))) return;
    if (event.type === "ops") {
      const directKey = this.docKey(event.doc);
      let state = this.docs.get(directKey);
      if (!state) {
        // 本机刚把画布改名、docs/rename 仍在路上时，把指向旧 serverPath 的回传/并发 ops 归到已迁走的同一实例。
        for (const candidate of this.docs.values()) {
          if (same(candidate.serverPath, event.doc)) { state = candidate; break; }
        }
      }
      if (!state) {
        const hasMarker = event.ops.some(op => (op.k === "toonflowCanvas" || op.k === "toonflowVideo") && op.v === "true");
        if (event.from === this.clientId && !hasMarker) return;
        state = { path: directKey, serverPath: event.doc, confirmed: new Map(), pending: new Map() };
        this.docs.set(directKey, state);
      }
      const docPath = state.path;
      const before = event.from === this.clientId ? null : JSON.stringify([...this.display(docPath)]);
      const known = event.from === this.clientId ? null : filePaths(this.display(docPath).values());
      for (const op of event.ops) {
        if (op.v === null) state.confirmed.delete(op.k);
        else state.confirmed.set(op.k, op.v);
      }
      if (event.from === this.clientId) {
        for (const op of event.ops) if ((state.pending.get(op.k)?.seq ?? Infinity) <= event.seq) state.pending.delete(op.k);
        return;
      }
      if (before === JSON.stringify([...this.display(docPath)])) return;
      this.refresh(docPath);
      // 别人的文档里出现本机没有的文件：下载后通知面板刷新。
      const fresh = [...filePaths(event.ops.flatMap(op => (op.v === null ? [] : [op.v])))].filter(path => !known!.has(path));
      if (fresh.length) void this.pull(fresh);
    } else if (event.type === "docRemoved") {
      if (!event.from || event.from === this.clientId) return;
      const key = this.docKey(event.doc);
      const state = this.docs.get(key);
      const kind = state?.kind;
      clearTimeout(this.writeTimers.get(key));
      this.writeTimers.delete(key);
      this.docs.delete(key);
      if (state && state.confirmed.size === 0 && state.pending.size > 0) {
        // 本机从未确认过该文档：绝不直接删除作者唯一副本，移入 .toonflowShare/removed 留底。
        void this.discard(key, this.fullLocalDoc(key, state));
        return;
      }
      const adapter = this.adapters.get(key);
      adapter?.removed?.();
      void this.files.remove(key).catch(() => {}).then(() => this.announce({ removed: key, kind }));
    } else if (event.type === "docRenamed") {
      if (event.by === this.clientId) return;
      const from = this.docKey(event.from);
      clearTimeout(this.writeTimers.get(from));
      this.writeTimers.delete(from);
      const state = this.docs.get(from);
      if (state) {
        this.docs.delete(from);
        state.path = event.to;
        state.serverPath = event.to;
        this.docs.set(event.to, state);
      }
      const adapter = this.adapters.get(from);
      if (adapter) { this.adapters.delete(from); this.adapters.set(event.to, adapter); }
      const kind = this.adapterKinds.get(from);
      if (kind) { this.adapterKinds.delete(from); this.adapterKinds.set(event.to, kind); }
      void this.files.rename(event.from, event.to).catch(() => this.scheduleWrite(event.to))
        .then(() => this.announce({ renamed: { from, to: event.to }, kind: state?.kind }));
    } else if (event.type === "fileChanged") {
      if (event.from !== this.clientId) void this.pull([event.path]);
    } else if (event.type === "fileTrashed") {
      if (!isExportPath(event.path)) {
        invalidateWorkspaceUrls(this.directory, event.path);
        this.cleanupQueue.set(event.path, event.hash);
        clearTimeout(this.cleanupTimer);
        this.cleanupTimer = setTimeout(() => {
          this.cleanupTimer = undefined;
          const items = [...this.cleanupQueue].map(([path, hash]) => ({ path, ...(hash ? { hash } : {}) }));
          this.cleanupQueue.clear();
          if (items.length) void cleanupTrashedFiles(this.directory, items).catch(error => console.warn("清理本地回收站副本失败", error));
        }, 300);
      }
    } else if (event.type === "presence") {
      const peer = { clientId: event.clientId, name: event.name, color: event.color, state: event.state };
      const index = this.peers.value.findIndex(item => item.clientId === event.clientId);
      this.peers.value = index < 0 ? [...this.peers.value, peer] : this.peers.value.map((item, i) => (i === index ? peer : item));
    } else if (event.type === "leave") {
      this.peers.value = this.peers.value.filter(item => item.clientId !== event.clientId);
    } else if (event.type === "projectRemoved") {
      this.markRemoved();
    }
  }

  /** 立即下载这些文件的服务器版本（开始编辑前确认拿到的是最新的）。 */
  async sync(paths: string[]) {
    await this.pull(paths);
  }

  private async pull(paths: string[]) {
    paths = paths.filter(path => !isExportPath(path));
    if (!paths.length) return;
    try {
      const { pulled } = await pullFiles(this.directory, paths);
      if (!pulled.length) return;
      for (const path of pulled) invalidateWorkspaceUrls(this.directory, path);
      for (const adapter of this.adapters.values()) adapter.filesArrived?.(pulled);
      window.dispatchEvent(new CustomEvent("toonflow:share-files-arrived", { detail: { directory: this.directory, paths: pulled } }));
    } catch (error) {
      this.error.value = errorText(error, "文件下载失败");
    }
  }

  // ---- 在线状态 ----

  private agentTimer?: ReturnType<typeof setTimeout>;
  /** Agent 刚改过画布或剪辑：在线状态显示「Agent 修改中」，最后一次调用 4 秒后撤掉。 */
  markAgent() {
    clearTimeout(this.agentTimer);
    if (!this.presence.agent) this.setPresence({ agent: true });
    this.agentTimer = setTimeout(() => this.setPresence({ agent: false }), 4000);
  }

  /**
   * 宣告正在编辑某个对象（节点用 nodeLockKey）：别人那边只读。同一对象可以同时有多处宣告（输入框、编辑窗口、生成），
   * 全部释放后才撤销；释放函数等刚保存的内容推上服务器后再撤销，别人接手时拿到的是最后一版。
   */
  claimEdit(key: string, options: ClaimOptions = {}) {
    let entry = this.claims.get(key);
    const ahead = options.takeover ? this.editorOf(key) : null;
    if (!entry) {
      entry = { since: Date.now(), active: Date.now(), holders: new Set() };
      this.claims.set(key, entry);
    }
    if (ahead) entry.since = Math.min(entry.since, ahead.claim.since - 1);
    const idleMs = options.idle === false ? null : typeof options.idle === "number" ? options.idle : IDLE_RELEASE_MS;
    const holder: ClaimHolder = { label: options.label ?? "节点", kind: options.kind ?? "edit", idleMs, onExpire: options.onExpire };
    entry.holders.add(holder);
    entry.active = Date.now();
    this.publishClaims();
    this.idleTimer ??= setInterval(() => this.expireIdle(), 15000);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      void this.pushed().then(() => {
        const current = this.claims.get(key);
        if (!current?.holders.delete(holder)) return;
        if (!current.holders.size) this.claims.delete(key);
        this.publishClaims();
      });
    };
  }

  /** 有改动（文档条目、节点文件）时刷新闲置计时。 */
  touch(key: string) {
    const entry = this.claims.get(key);
    if (entry) entry.active = Date.now();
  }

  private expireIdle() {
    const expired: ClaimHolder[] = [];
    for (const [key, entry] of this.claims) {
      // 每个宣告都过了各自的闲置时长才撤销；有一个不限时（生成）就不放。
      const holders = [...entry.holders];
      if (holders.some(holder => holder.idleMs === null) || Date.now() - entry.active < Math.max(...holders.map(holder => holder.idleMs!))) continue;
      this.claims.delete(key);
      expired.push(...entry.holders);
    }
    if (!this.claims.size) { clearInterval(this.idleTimer); this.idleTimer = undefined; }
    if (!expired.length) return;
    this.publishClaims();
    for (const holder of expired) holder.onExpire?.();
  }

  private publishClaims() {
    const rank: EditKind[] = ["agent", "generate", "edit"];
    const claims = [...this.claims].map(([key, entry]) => {
      // 生成、Agent 修改比普通编辑更值得告诉别人。
      const holder = [...entry.holders].sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind))[0]!;
      return { key, label: holder.label, since: entry.since, kind: holder.kind };
    });
    this.ownClaims.value = claims;
    this.setPresence({ editing: claims.length ? claims : null });
  }

  /** 正在编辑这个对象、并且优先于自己的人；没有时为 null。先开始的优先，同时开始的按 clientId 定先后。 */
  editorOf(key: string) {
    const mine = this.ownClaims.value.find(claim => claim.key === key);
    let found: (Peer & { claim: EditClaim }) | null = null;
    for (const peer of this.peers.value) {
      const claim = claimsOf(peer.state).find(item => item.key === key);
      if (!claim) continue;
      if (mine && (mine.since < claim.since || (mine.since === claim.since && this.clientId < peer.clientId))) continue;
      if (!found || claim.since < found.claim.since) found = { ...peer, claim };
    }
    return found;
  }

  setPresence(patch: PresenceState) {
    this.presence = { ...this.presence, ...patch };
    clearTimeout(this.presenceTimer);
    this.presenceTimer = setTimeout(() => this.sendPresence(), 200);
  }

  private sendPresence() {
    if (!this.token || this.closed) return;
    void this.host("presence", { token: this.token, state: this.presence }).catch(() => {});
  }
}

/** 文档写回本地文件的文本：标记字段放在第一位（打开项目时按文件头识别）。 */
export function docText(doc: Record<string, unknown>, viewport?: unknown) {
  const kind = kindOf(doc);
  if (kind === "canvas") {
    const { toonflowCanvas: _flag, viewport: _viewport, ...rest } = doc;
    return `${JSON.stringify({ toonflowCanvas: true, ...rest, viewport: viewport ?? { x: 0, y: 0, zoom: 1 } }, null, 2)}\n`;
  }
  if (kind === "video") {
    const { toonflowVideo: _flag, ...rest } = doc;
    return `${JSON.stringify({ toonflowVideo: true, ...rest }, null, 2)}\n`;
  }
  return null;
}

/** 写结构文档；文档在本地还没有的子文件夹里（如「画布/分集/第001集.json」）时逐级建文件夹后重写。 */
export async function writeDocFile(files: ReturnType<typeof useWorkspaceFiles>, path: string, text: string) {
  if (isExportPath(path)) return;
  const parts = path.split("/");
  try { await files.write(path, text); return; } catch (error) {
    if (parts.length < 2) throw error;
  }
  for (let index = 1; index < parts.length; index++) await files.mkdir(parts.slice(0, index).join("/")).catch(() => {});
  await files.write(path, text);
}

/** 项目里的画布和剪辑工程（跳过素材、导出与隐藏目录）。 */
export async function listDocuments(files: ReturnType<typeof useWorkspaceFiles>) {
  const found: string[] = [];
  const folders = [""];
  for (const folder of folders) {
    const { entries } = await files.list(folder);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.type === "directory") {
        if (!["assets", "exports"].includes(entry.name.toLowerCase())) folders.push(entry.path);
      } else if (/\.json$/i.test(entry.name) && entry.name !== markerName) {
        const header = await files.readText(entry.path, 200).catch(() => "");
        if (/^﻿?\s*\{\s*"toonflow(?:Canvas|Video)"\s*:\s*true/.test(header)) found.push(entry.path);
      }
    }
  }
  return found;
}

/** 当前打开的共享项目会话；不是共享项目时为 null。 */
export const currentShare = shallowRef<ShareSession | null>(null);

/** 共享项目里别人正在用这个节点（优先于自己）；不是共享项目、没连上或没人用时为 null。 */
export function nodeEditor(nodeId: string) {
  const share = currentShare.value;
  const peer = share?.online ? share.editorOf(nodeLockKey(nodeId)) : null;
  return peer ? { name: peer.name, color: peer.color, kind: peer.claim.kind ?? "edit" } : null;
}

/** 宣告自己正在用这个节点；不是共享项目时什么都不做。 */
export function claimNode(nodeId: string, options?: ClaimOptions) {
  return currentShare.value?.claimEdit(nodeLockKey(nodeId), options) ?? (() => {});
}

export async function readMarker(directory: string) {
  try {
    const marker = await useWorkspaceFiles(directory).readJson<Partial<ShareMarker>>(markerName);
    return typeof marker?.id === "string" && typeof marker.server === "string" ? { id: marker.id, name: marker.name ?? "", server: marker.server, left: marker.left === true } : null;
  } catch {
    return null;
  }
}

/** 打开项目时调用：是共享项目就建立会话，否则清掉旧会话。已退出共享的项目不连接。 */
export async function openShare(directory: string | undefined) {
  if (currentShare.value?.directory === directory && directory) return currentShare.value;
  currentShare.value?.close();
  currentShare.value = null;
  if (!directory) return null;
  const marker = await readMarker(directory);
  if (!marker || marker.left) return null;
  currentShare.value = new ShareSession(directory, marker);
  return currentShare.value;
}

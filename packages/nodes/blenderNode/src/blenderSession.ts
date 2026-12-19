// 一个正在运行的网页版 Blender。嵌入框架与独立窗口都经同名 BroadcastChannel 通信，页面一侧见服务端 utils/blender/page.txt。
export type BlenderReply<T = Record<string, unknown>> = { result: T; bytes?: ArrayBuffer };
export type SessionEvents = {
  progress(text: string): void;
  ready(version: string): void;
  dirty(dirty: boolean): void;
  userSaved(): void;
  /** 当前浏览器不能在框架里启用多线程（isolation），或没有 WebGPU（webgpu）。 */
  unsupported(reason: "isolation" | "webgpu"): void;
  closed(message?: string): void;
};
type PageMessage = {
  from?: string; type: string; id?: string; ok?: boolean; error?: string; result?: Record<string, unknown>; bytes?: ArrayBuffer;
  percent?: string; status?: string; dirty?: boolean; reason?: "isolation" | "webgpu"; message?: string; version?: string; path?: string;
};

export function createSession(version: string, scene: ArrayBuffer | undefined, events: SessionEvents) {
  const id = crypto.randomUUID();
  const channel = new BroadcastChannel(`toonflowBlender:${id}`);
  const pending = new Map<string, { resolve(value: BlenderReply): void; reject(error: Error): void }>();
  let running = false;
  let closed = false;

  function close(message?: string) {
    if (closed) return;
    closed = true;
    running = false;
    channel.postMessage({ type: "close" });
    channel.close();
    for (const { reject } of pending.values()) reject(new Error(message ?? "Blender 已关闭"));
    pending.clear();
    events.closed(message);
  }

  const unreadable = "场景文件无法在网页版 Blender 中打开，文件没有改动；可以试试用本机 Blender 打开";

  channel.onmessage = ({ data }: MessageEvent<PageMessage>) => {
    if (data?.from !== "blender" || closed) return;
    if (data.type === "hello") channel.postMessage({ type: "init", scene });
    else if (data.type === "progress") events.progress([data.status, data.percent].filter(Boolean).join(" "));
    else if (data.type === "ready") {
      // 文件没有打开成功时 Blender 会停在空场景，继续保存会覆盖原文件。
      if (scene && !data.path) return close(unreadable);
      running = true;
      events.ready(data.version ?? "");
    } else if (data.type === "reply") {
      const call = pending.get(data.id!);
      pending.delete(data.id!);
      if (data.ok) call?.resolve({ result: data.result ?? {}, bytes: data.bytes });
      else call?.reject(new Error(data.error || "Blender 执行失败"));
    } else if (data.type === "dirty") events.dirty(!!data.dirty);
    else if (data.type === "userSaved") events.userSaved();
    else if (data.type === "unsupported") events.unsupported(data.reason ?? "isolation");
    else if (data.type === "failed") close(`Blender 已停止：${data.message || "未知错误"}`);
    else if (data.type === "quit") close(running ? undefined : scene ? unreadable : "Blender 启动失败");
    else if (data.type === "closed") close();
  };

  return {
    url: `/api/blender/app/${version}/?session=${id}`,
    get running() { return running; },
    close,
    /** timeout 为 0 时不限时，用于大场景导出这类耗时不定的操作；Blender 关闭时仍会结束等待。 */
    call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}, timeout = 60000) {
      if (!running) return Promise.reject(new Error("Blender 尚未就绪"));
      return new Promise<BlenderReply<T>>((resolve, reject) => {
        const callId = crypto.randomUUID();
        const timer = timeout > 0 ? setTimeout(() => {
          pending.delete(callId);
          reject(new Error("Blender 没有及时响应，请确认页面在前台显示后重试"));
        }, timeout) : undefined;
        pending.set(callId, {
          resolve: value => { clearTimeout(timer); resolve(value as BlenderReply<T>); },
          reject: error => { clearTimeout(timer); reject(error); },
        });
        channel.postMessage({ type: "call", id: callId, name, args });
      });
    },
  };
}

export type BlenderSession = ReturnType<typeof createSession>;

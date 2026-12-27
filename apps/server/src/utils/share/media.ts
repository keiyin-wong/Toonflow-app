// 临时公网素材在共享服务器上的入口：密码校验、错误密码限速、随进程启动的到期清理。
import { dirname, resolve } from "node:path";
import type { Request, Response } from "express";
import conf from "@/utils/conf";
import { assertKey, hostInfo } from "./host";
import { createMediaStore } from "./mediaStore";

/** 与共享项目的 share 目录并列，同步和 14 天回收站都不会碰到。 */
export const mediaRoot = () => resolve(dirname(conf.path), "shareMedia");

const store = createMediaStore({ root: mediaRoot() });
const sweep = () => { void store.sweep().catch(error => console.error("清理临时公网素材失败", (error as NodeJS.ErrnoException)?.code ?? "")); };
// 启动时先清一次：停机期间到期的文件和中断的上传不等有人访问才删。
sweep();
setInterval(sweep, 60 * 1000).unref();

const failureWindowMs = 10 * 60 * 1000;
const maxFailures = 10;
const failures = new Map<string, { count: number; until: number }>();

/** 直接连上来的地址；经本机反向代理（Caddy）时取代理写在 X-Forwarded-For 最后的一项，更前面的可由对方伪造。 */
function clientAddress(req: Request) {
  const direct = (req.socket.remoteAddress ?? "").replace(/^::ffff:/i, "");
  const forwarded = req.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  const address = (direct === "127.0.0.1" || direct === "::1") && forwarded ? forwarded.replace(/^::ffff:/i, "") : direct;
  // 一个 IPv6 用户通常有整段 /64，按段计数。
  return address.includes(":") ? address.split(":").slice(0, 4).join(":") : address;
}

/** 校验共享密码；同一地址 10 分钟内输错 10 次后，到时间前一律拒绝。 */
export function assertMediaKey(req: Request, res: Response) {
  const address = clientAddress(req);
  const now = Date.now();
  const record = failures.get(address);
  if (record && record.until <= now) failures.delete(address);
  else if (record && record.count >= maxFailures) {
    res.set("Retry-After", String(Math.ceil((record.until - now) / 1000)));
    throw Object.assign(new Error("共享密码错误次数过多，请 10 分钟后再试"), { status: 429 });
  }
  try { assertKey(req); } catch (error) {
    if ((error as { status?: number }).status === 401 && req.get("x-toonflow-share-key")) {
      if (failures.size >= 1000) for (const [key, item] of failures) if (item.until <= now) failures.delete(key);
      if (failures.size >= 10000) failures.delete(failures.keys().next().value!);
      const current = failures.get(address) ?? { count: 0, until: now + failureWindowMs };
      current.count += 1;
      failures.set(address, current);
    }
    throw error;
  }
}

export const findMedia = store.find;
export const receiveMedia = store.receive;

export async function sendMedia(req: Request, res: Response) {
  // 关掉共享服务器后，已发出的链接也不再可用。
  if (!hostInfo(req).enabled) throw Object.assign(new Error("链接不存在或已过期"), { status: 404 });
  await store.send(req, res, req.params.name);
}

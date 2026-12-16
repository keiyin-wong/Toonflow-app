import express, { Router } from "express";
import { readFile } from "@toonflow/file";
import { join } from "node:path";
import u from "@/utils";
import { sendFile } from "@/utils/fileHttp";
import { error } from "@/lib/responseFormat";
import bridgeSource from "@/utils/blender/bridge.py" with { type: "text" };
import pageSource from "@/utils/blender/page.txt" with { type: "text" };

const router = Router();
// 线程需要跨源隔离：嵌入时由 Document-Isolation-Policy 只隔离这个框架，独立窗口由 COOP + COEP 隔离。
router.use((_req, res, next) => {
  res.set({
    "Document-Isolation-Policy": "isolate-and-require-corp",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  next();
});
router.get(`/${u.blender.runtimeVersion}/page.js`, (_req, res) => { res.set("Cache-Control", "no-store").type("text/javascript").send(pageSource); });
router.get(`/${u.blender.runtimeVersion}/bridge.py`, (_req, res) => { res.set("Cache-Control", "no-store").type("text/plain").send(bridgeSource); });
router.get(`/${u.blender.runtimeVersion}/fonts/:name`, async (req, res) => {
  const path = u.blender.findSystemFont(req.params.name);
  if (!path) { res.status(404).json(error("没有这个系统字体", null, 404)); return; }
  await sendFile(res, path);
});
router.get(`/${u.blender.runtimeVersion}/`, async (_req, res) => {
  const html = await readFile(join(u.blender.runtimeDirectory, "index.html"), "utf8");
  // 必须先于发布包自带的模块脚本执行，才能补上启动参数和文件桥。
  res.set("Cache-Control", "no-store").type("html").send(html.replace("<head>", '<head><script src="page.js"></script>'));
});
router.use(`/${u.blender.runtimeVersion}`, express.static(u.blender.runtimeDirectory, { index: false, immutable: true, maxAge: "365d" }));

export default router;

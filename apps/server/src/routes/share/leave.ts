import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { leave } from "@/utils/share/host";

// 页面关闭时用 sendBeacon 发送，正文可能是纯文本 JSON。
export default Router().post("/", (req, res) => {
  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body;
  leave(body?.token);
  res.json(success(null));
});

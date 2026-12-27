import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { assertMediaKey, receiveMedia } from "@/utils/share/media";

// 正文是文件原始字节（application/octet-stream），边收边写。
export default Router().put("/", async (req, res) => {
  assertMediaKey(req, res);
  res.set("Cache-Control", "no-store").json(success({ link: await receiveMedia(req, req.query.hash, req.query.kind) }));
});

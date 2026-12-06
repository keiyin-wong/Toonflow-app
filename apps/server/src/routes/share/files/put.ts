import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { assertKey, putFile } from "@/utils/share/host";

// 正文是文件原始字节（application/octet-stream），不经 JSON 解析，边收边写。
export default Router().put("/", async (req, res) => {
  assertKey(req);
  res.json(success(await putFile(req, req.query.projectId, req.query.path, req.query.hash, req.query.from)));
});

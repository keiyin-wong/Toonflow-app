import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { assertMediaKey, findMedia } from "@/utils/share/media";

// 上传前先问：密码对不对、服务器支不支持、同内容的链接还能不能用。没有可用链接时 data 为 { link: null }。
export default Router().get("/", async (req, res) => {
  assertMediaKey(req, res);
  res.set("Cache-Control", "no-store").json(success({ link: await findMedia(req.query.hash, req.query.kind) }));
});

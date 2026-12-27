import { Router } from "express";
import { sendMedia } from "@/utils/share/media";

// 临时公网素材的下载，不需要密码：模型服务直接来取。支持 HEAD 和 Range。
export default Router({ mergeParams: true }).get("/", async (req, res) => {
  await sendMedia(req, res);
});

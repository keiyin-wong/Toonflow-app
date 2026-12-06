import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { hostInfo } from "@/utils/share/host";

// 共享服务器状态；带上密码请求头时同时返回密码是否正确，供设置页「测试连接」。
export default Router().get("/", (req, res) => {
  res.set("Cache-Control", "no-store").json(success(hostInfo(req)));
});

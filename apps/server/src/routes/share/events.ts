import { Router } from "express";
import { attachEvents } from "@/utils/share/host";

// EventSource 不能带请求头，用加入时拿到的 token 识别成员。
export default Router().get("/", (req, res) => {
  attachEvents(req, res);
});

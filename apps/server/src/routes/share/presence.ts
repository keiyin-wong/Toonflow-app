import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { setPresence } from "@/utils/share/host";

export default Router().post("/", validateFields({ token: z.string().max(64), state: z.json() }), (req, res) => {
  setPresence(req.body.token, req.body.state);
  res.json(success(null));
});

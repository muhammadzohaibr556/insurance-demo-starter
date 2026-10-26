import { Router } from "express";
import type { CallLauncher } from "../calls/types.js";
import { config } from "../config.js";
import { HttpError } from "../httpError.js";

// "Test mock insurer": a web call with the Mock Insurer agent on its own, so
// lookup_member can be tried without Agent 2. The developer plays the clinic
// caller. No lead and no state change; the agent's lookups show up on the
// dashboard as reference numbers.
export function mockInsurerRouter(getWebLauncher: () => CallLauncher): Router {
  const router = Router();

  router.post("/mock-insurer/web-call", async (_req, res) => {
    const launched = await getWebLauncher().launch({
      agentId: config.MOCK_INSURER_AGENT_ID,
      agent: "mock_insurer",
      dynamicVariables: {},
    });
    if (launched.callType !== "web") throw new HttpError(500, "Expected a web call");
    res.status(201).json(launched.webCall);
  });

  return router;
}

import type { Config } from "../config.js";
import { PhoneCallLauncher } from "./phoneCallLauncher.js";
import type { CallLauncher, RetellCallApi } from "./types.js";
import { WebCallLauncher } from "./webCallLauncher.js";

export * from "./types.js";
export { PhoneCallLauncher } from "./phoneCallLauncher.js";
export { WebCallLauncher } from "./webCallLauncher.js";

export function createCallLauncher(
  config: Pick<Config, "CALL_MODE" | "RETELL_FROM_NUMBER">,
  retell: RetellCallApi,
): CallLauncher {
  if (config.CALL_MODE === "phone") {
    // config.ts already refuses CALL_MODE=phone without a from number.
    if (!config.RETELL_FROM_NUMBER) {
      throw new Error("CALL_MODE=phone requires RETELL_FROM_NUMBER");
    }
    return new PhoneCallLauncher(retell, config.RETELL_FROM_NUMBER);
  }
  return new WebCallLauncher(retell);
}

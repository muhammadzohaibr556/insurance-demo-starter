import { createApp } from "./app.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { recoverInterruptedChecks } from "./eligibilityStep.js";

const recovered = await recoverInterruptedChecks();
if (recovered > 0) console.log(`Reset ${recovered} eligibility check(s) interrupted by a restart`);

const app = createApp();

const server = app.listen(config.PORT, () => {
  console.log(
    `Server listening on http://localhost:${config.PORT} (calls: ${config.CALL_MODE}, eligibility adapter: ${config.ELIGIBILITY_ADAPTER})`,
  );
  if (config.PUBLIC_BASE_URL && !config.DASHBOARD_PASSWORD) {
    console.warn(
      `Warning: PUBLIC_BASE_URL is set but DASHBOARD_USER/DASHBOARD_PASSWORD are not, so anyone with ${config.PUBLIC_BASE_URL} can open the dashboard and start calls.`,
    );
  }
  if (!config.RETELL_API_KEY) {
    console.warn("Note: RETELL_API_KEY is not set; starting calls and verifying webhooks will fail until it is.");
  }
});

function shutdown(signal: string): void {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    void prisma.$disconnect().finally(() => process.exit(0));
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

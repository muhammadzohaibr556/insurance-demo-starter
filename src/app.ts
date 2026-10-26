import path from "node:path";
import express, { type Express } from "express";
import { basicAuth, type BasicAuthCredentials } from "./auth.js";
import { createCallLauncher, WebCallLauncher } from "./calls/index.js";
import type { CallLauncher } from "./calls/types.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { createEligibilityAdapter } from "./eligibility/index.js";
import type { EligibilityAdapter } from "./eligibility/types.js";
import { errorHandler } from "./httpError.js";
import { mockEligibilityRouter, runMockEligibilityCheck } from "./mockInsurer/api.js";
import { lookupMemberRouter } from "./mockInsurer/lookupMember.js";
import { retellCallApi, verifyRetellSignature } from "./retellClient.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { leadsRouter } from "./routes/leads.js";
import { mockInsurerRouter } from "./routes/mockInsurer.js";
import { webhooksRouter } from "./routes/webhooks.js";

// Resolves to <project>/src/views and <project>/public from both src/ (tsx)
// and dist/ (compiled).
const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");

// Overrides for tests. Anything left out comes from config.
export interface AppDeps {
  callLauncher?: CallLauncher;
  eligibilityAdapter?: EligibilityAdapter;
  retellApiKey?: string;
  // null turns basic auth off even if DASHBOARD_USER/PASSWORD are set.
  dashboardAuth?: BasicAuthCredentials | null;
}

export function createApp(deps: AppDeps = {}): Express {
  const app = express();
  const launcher = deps.callLauncher ?? createCallLauncher(config, retellCallApi);
  const getLauncher = () => launcher;
  // The "Test mock insurer" call is always a web call, also in phone mode.
  const webLauncher = launcher.mode === "web" ? launcher : new WebCallLauncher(retellCallApi);
  const eligibilityAdapter = deps.eligibilityAdapter ?? createEligibilityAdapter(config, runMockEligibilityCheck);
  const getEligibilityAdapter = () => eligibilityAdapter;
  const dashboardAuth =
    deps.dashboardAuth !== undefined
      ? deps.dashboardAuth
      : config.DASHBOARD_USER && config.DASHBOARD_PASSWORD
        ? { user: config.DASHBOARD_USER, password: config.DASHBOARD_PASSWORD }
        : null;

  app.set("view engine", "ejs");
  app.set("views", path.join(PROJECT_ROOT, "src", "views"));

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true, db: "ok" });
    } catch {
      res.status(503).json({ ok: false, db: "unavailable" });
    }
  });

  // Retell-facing routes (webhooks, the lookup_member custom function):
  // public, protected by the Retell signature. They parse their own raw
  // body, so they are mounted before the JSON parser.
  const getApiKey = () => deps.retellApiKey ?? config.RETELL_API_KEY;
  app.use(webhooksRouter({ getLauncher, getEligibilityAdapter, getApiKey, verify: verifyRetellSignature }));
  app.use(lookupMemberRouter({ getApiKey, verify: verifyRetellSignature }));

  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  // Everything below is the dashboard and its API.
  if (dashboardAuth) app.use(basicAuth(dashboardAuth));

  app.use("/public", express.static(path.join(PROJECT_ROOT, "public")));
  app.use(dashboardRouter(getLauncher));
  app.use(leadsRouter(getLauncher, getEligibilityAdapter));
  app.use(mockEligibilityRouter);
  app.use(mockInsurerRouter(() => webLauncher));

  app.use(errorHandler);
  return app;
}

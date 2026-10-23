import express, { type Express } from "express";
import { prisma } from "./db.js";
import { mockEligibilityRouter } from "./mockInsurer/api.js";

export function createApp(): Express {
  const app = express();

  // Routes that need the raw body (POST /webhooks/retell, for signature
  // verification with express.raw()) must be mounted above this JSON parser.
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true, db: "ok" });
    } catch {
      res.status(503).json({ ok: false, db: "unavailable" });
    }
  });

  app.use(mockEligibilityRouter);

  return app;
}

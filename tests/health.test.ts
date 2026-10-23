import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /health", () => {
  it("reports the server and database as up", async () => {
    const response = await request(createApp()).get("/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, db: "ok" });
  });
});

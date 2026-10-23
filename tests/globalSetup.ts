import { execSync } from "node:child_process";

// Bring test.db up to the current schema and (re)seed the mock members.
// Both steps are non-destructive: db push only applies schema changes and the
// seed upserts.
export default function setup(): void {
  const env = { ...process.env, DATABASE_URL: "file:./test.db" };
  execSync("npx prisma db push", { env, stdio: "pipe" });
  execSync("npx prisma db seed", { env, stdio: "pipe" });
}

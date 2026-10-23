import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/globalSetup.ts"],
    // Test files share test.db; run them one at a time.
    fileParallelism: false,
    env: {
      DATABASE_URL: "file:./test.db",
    },
  },
});

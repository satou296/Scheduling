import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    env: {
      DATABASE_URL: "file:./test.db",
      APP_URL: "http://localhost:3000",
      SESSION_SECRET: "test",
      TOKEN_ENCRYPTION_KEY: "0".repeat(64),
    },
    globalSetup: "./tests/global-setup.ts",
    fileParallelism: false,
  },
});

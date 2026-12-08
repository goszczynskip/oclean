import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["scenarios/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    // Starting the app, measuring and cleaning take minutes, not seconds.
    testTimeout: 600_000,
    hookTimeout: 300_000,
  },
});

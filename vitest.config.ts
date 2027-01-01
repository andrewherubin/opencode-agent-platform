import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    globals: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "text-summary", "lcov", "json-summary"],
      include: ["src/**/*.ts"],
      all: true,
      thresholds: {
        global: {
          lines: 95,
          statements: 95,
          functions: 95,
          branches: 95,
        },
        enforce: true,
      },
    },
  },
});

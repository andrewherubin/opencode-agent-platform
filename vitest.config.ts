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
      reporter: ["text", "text-summary", "json-summary", "html"],
      include: ["src/**/*.ts"],
      thresholds: {
        global: {
          lines: 50,
          statements: 50,
          functions: 70,
          branches: 65,
        },
      },
    },
  },
});

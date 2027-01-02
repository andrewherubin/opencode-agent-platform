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
      exclude: [
        "src/**/*.d.ts",
        "src/**/main.ts", // Entry points tested via integration tests
        "src/**/plugin.ts", // Entry point tested via integration tests
        "src/shared/protocol.ts", // Type definitions only
      ],
      all: true,
      thresholds: {
        global: {
          lines: 95,
          statements: 95,
          functions: 95,
          branches: 95,
        },
      },
    },
  },
});

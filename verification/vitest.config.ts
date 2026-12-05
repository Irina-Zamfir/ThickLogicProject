import { defineConfig } from "vitest/config";

// Normal test runs are fully offline: tests/live (real Gemini calls) is never included.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/live/**", "node_modules/**"],
  },
});

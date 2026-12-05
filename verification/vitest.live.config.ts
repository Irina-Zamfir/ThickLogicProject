import { defineConfig } from "vitest/config";

// Live tests make REAL Gemini calls. Run only on purpose, one step at a time:
//   npm run test:live -- tests/live/c2-one-guess.test.ts
// The key is loaded at run time from the repo's .env into this process only.
try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
  // no .env: the live test will say the key is missing
}

export default defineConfig({
  test: {
    include: ["tests/live/**/*.test.ts"],
    testTimeout: 60_000,
    fileParallelism: false,
  },
});

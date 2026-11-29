import { defineConfig } from "vitest/config";

// DOM tests opt in with a `// @vitest-environment jsdom` comment.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});

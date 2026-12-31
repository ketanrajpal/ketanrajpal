import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    coverage: {
      include: ["api/**/*.ts"],
      thresholds: { 100: true },
    },
  },
});

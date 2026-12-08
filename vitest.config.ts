import { defineConfig } from "vitest/config";

// unit: 普段の `npm test`。常に緑を保つ。
// acceptance: docs/PLAN.md の合格テスト A〜C。ソルバーができるまでは失敗してよい。
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      { test: { name: "acceptance", include: ["tests/acceptance/**/*.test.ts"] } },
    ],
  },
});

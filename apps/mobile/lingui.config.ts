import { defineConfig } from "@lingui/cli";
import { formatter } from "@lingui/format-po";

export default defineConfig({
  sourceLocale: "en",
  locales: ["en", "zh-Hans"],
  catalogs: [
    {
      path: "<rootDir>/src/locales/{locale}",
      // The web app's label modules this app bundles are read for their strings too.
      include: [
        "src",
        "../web/src/features/tasks/labels.ts",
        "../web/src/features/chats/labels.ts",
      ],
      exclude: ["**/node_modules/**", "**/*.test.ts"],
    },
  ],
  format: formatter({ lineNumbers: false }),
});

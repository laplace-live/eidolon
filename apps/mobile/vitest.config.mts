import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The modules that import neither react-native nor an Expo module; the rest is checked on a device.
export default defineConfig({
  resolve: {
    alias: {
      "@eidolon/subspace/protocol": at("../../packages/subspace/src/protocol/index.ts"),
      "@eidolon/subspace/tunnel": at("../../packages/subspace/src/tunnel/index.ts"),
      "@eidolon/subspace/relay-contract": at("../../packages/subspace/src/relay-contract.ts"),
      "~": at("./src"),
      // A shared file's zod is this app's (metro.config.js).
      zod: at("./node_modules/zod"),
    },
  },
  test: { include: ["src/**/*.test.ts", "stage/**/*.test.ts"], environment: "node" },
});

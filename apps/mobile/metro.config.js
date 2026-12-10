const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withUniwindConfig } = require("uniwind/metro");

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, "../..");
const packages = path.join(repoRoot, "packages");
const web = path.join(repoRoot, "apps/web/src");
const own = (file) => path.join(projectRoot, "src", file);

// The server's and the web app's modules this app bundles from source (docs/mobile.md). None may
// import node:* or a browser-only package: packages/subspace/test/tunnel.test.ts and
// apps/web/src/phone.test.ts hold them to that.
const SHARED = {
  "@eidolon/subspace/protocol": path.join(packages, "subspace/src/protocol/index.ts"),
  "@eidolon/subspace/tunnel": path.join(packages, "subspace/src/tunnel/index.ts"),
  "@eidolon/subspace/relay-contract": path.join(packages, "subspace/src/relay-contract.ts"),
  "@eidolon/chat": path.join(packages, "chat/src/index.ts"),
  // The SDK's root brings a browser WebRTC transport; the web app's files need its markup alone.
  "@laplace.live/eidolon-sdk": own("web/sdk.ts"),
  // Its avatar entry brings the stage, which this app draws in a WebView: the web app's files need
  // its motion pools alone.
  "@laplace.live/eidolon-sdk/avatar": own("web/avatar.ts"),
};

// The web app's modules this app replaces with its own, whichever way they are imported.
const SWAPS = new Map([
  [path.join(web, "lib/api.ts"), own("web/api.ts")],
  [path.join(web, "lib/feedback.ts"), own("web/feedback.ts")],
  [path.join(web, "features/chats/presence.ts"), own("web/presence.ts")],
  [path.join(web, "features/companion/chat-facts.ts"), own("web/chat-facts.ts")],
  [path.join(web, "lib/bundled-motions.ts"), own("web/bundled-motions.ts")],
]);

const config = getDefaultConfig(projectRoot);

config.watchFolders = [
  ...(config.watchFolders ?? []),
  path.join(packages, "subspace/src"),
  path.join(packages, "chat/src"),
  path.join(packages, "sdk/src"),
  web,
];
config.resolver.sourceExts = [...config.resolver.sourceExts, "po"];
// assets/stage.html, the avatar stage page a WebView loads, and the bundled motions in
// assets/motions/ (scripts/build-stage.mts).
config.resolver.assetExts = [...config.resolver.assetExts, "html", "vrma"];
config.transformer.babelTransformerPath = require.resolve("@lingui/metro-transformer/expo");

const fromProject = path.join(projectRoot, "package.json");
const outside = (file) => !file.startsWith(projectRoot + path.sep);

function resolve(context, moduleName, platform) {
  const shared = SHARED[moduleName];
  if (shared) return { type: "sourceFile", filePath: shared };
  // "~/" is this app's src; "@/" is the web app's, whose files keep their own alias here.
  if (moduleName.startsWith("~/")) {
    return context.resolveRequest(context, own(moduleName.slice(2)), platform);
  }
  if (moduleName.startsWith("@/")) {
    return context.resolveRequest(context, path.join(web, moduleName.slice(2)), platform);
  }
  // A shared file's packages (react, zod) are this app's: the root workspace may not be installed,
  // and a second copy of React would break every hook.
  if (
    outside(context.originModulePath) &&
    !moduleName.startsWith(".") &&
    !path.isAbsolute(moduleName)
  ) {
    return context.resolveRequest(
      { ...context, originModulePath: fromProject },
      moduleName,
      platform,
    );
  }
  return context.resolveRequest(context, moduleName, platform);
}

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolution = resolve(context, moduleName, platform);
  const swap = resolution.type === "sourceFile" ? SWAPS.get(resolution.filePath) : undefined;
  return swap ? { type: "sourceFile", filePath: swap } : resolution;
};

// Must stay the outermost wrapper.
module.exports = withUniwindConfig(config, {
  cssEntryFile: "./src/global.css",
  dtsFile: "./src/uniwind-types.d.ts",
});

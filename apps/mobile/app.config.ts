import { existsSync } from "node:fs";
import type { ConfigContext, ExpoConfig } from "expo/config";

// The desktop app holds live.laplace.eidolon, and one bundle ID can't be two apps.
const APP_ID = "live.laplace.eidolon.mobile";
/** The splash and first frame behind it; global.css's dark --color-surface. */
const DARK_BG = "#0b0c10";
const MIC = "Your voice reaches her in calls and voice messages.";
const CAMERA = "The camera reads the pairing QR code your computer shows.";
/** Shared with the notification service extension, which reads the push keys there (src/lib/push/keys.ios.ts). */
const APP_GROUP = `group.${APP_ID}`;
/** A store or TestFlight build: its pushes come through APNs's production service. */
const RELEASE = process.env.EIDOLON_MOBILE_RELEASE === "1";
/** Firebase's config for this app's package: Android's pushes arrive through FCM, and only with it. */
const GOOGLE_SERVICES = process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "LAPLACE Eidolon",
  slug: "laplace-eidolon",
  // Pairing links are eidolon://pair?code=… (packages/subspace/src/protocol/pairing.ts).
  scheme: "eidolon",
  version: "0.0.0",
  orientation: "portrait",
  icon: "./assets/images/icon.png",
  userInterfaceStyle: "automatic",
  backgroundColor: "#ffffff",
  ios: {
    bundleIdentifier: APP_ID,
    // Signs the app and its extension; a simulator build needs none.
    ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    icon: "./assets/AppIcon.icon",
    supportsTablet: true,
    entitlements: { "com.apple.security.application-groups": [APP_GROUP] },
    infoPlist: {
      NSLocalNetworkUsageDescription:
        "Eidolon connects straight to your computer when both are on the same network.",
      // A direct connection is plain ws:// to a LAN or Tailscale address; Subspace encrypts inside it.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      UIBackgroundModes: ["audio", "remote-notification"],
    },
  },
  android: {
    package: APP_ID,
    ...(existsSync(GOOGLE_SERVICES) ? { googleServicesFile: GOOGLE_SERVICES } : {}),
    adaptiveIcon: {
      foregroundImage: "./assets/images/adaptive-icon.png",
      monochromeImage: "./assets/images/adaptive-icon-monochrome.png",
      backgroundColor: "#030a2e",
    },
    // Unused (Expo's template, expo-image's Glide), yet installers list them.
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
  },
  plugins: [
    "expo-router",
    [
      "expo-splash-screen",
      {
        image: "./assets/images/splash-icon.png",
        imageWidth: 144,
        backgroundColor: "#ffffff",
        dark: { image: "./assets/images/splash-icon.png", backgroundColor: DARK_BG },
      },
    ],
    "expo-secure-store",
    "expo-sqlite",
    "expo-localization",
    "expo-web-browser",
    "expo-image",
    "expo-status-bar",
    ["expo-camera", { cameraPermission: CAMERA, microphonePermission: MIC }],
    ["expo-audio", { microphonePermission: MIC }],
    [
      "@config-plugins/react-native-webrtc",
      { microphonePermission: MIC, cameraPermission: CAMERA },
    ],
    [
      "expo-image-picker",
      {
        photosPermission: "Photos you pick are sent to her in the chat.",
        // `false` here strips the permission from the whole app, the QR scanner and calls included.
        cameraPermission: CAMERA,
        microphonePermission: MIC,
      },
    ],
    ["expo-local-authentication", { faceIDPermission: "Face ID unlocks Eidolon." }],
    [
      "expo-notifications",
      {
        icon: "./assets/images/notification-icon.png",
        color: "#1447e6",
        // The plugin's default is APNs's sandbox, which loses every push to a TestFlight build.
        mode: RELEASE ? "production" : "development",
      },
    ],
    "@bacons/apple-targets",
    [
      "expo-build-properties",
      {
        // A direct connection is plain ws://; Subspace encrypts inside it.
        android: { usesCleartextTraffic: true },
      },
    ],
  ],
  // metro.config.js resolves every alias itself: it must see the web app's modules it replaces.
  experiments: { typedRoutes: true, reactCompiler: true, tsconfigPaths: false },
});

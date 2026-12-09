// The notification service extension: opens a sealed push before iOS shows it
// (NotificationService.swift). It reads the keys the app keeps in the app group it shares.
/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "notification-service",
  name: "EidolonPush",
  displayName: "LAPLACE Eidolon",
  bundleIdentifier: ".push",
  deploymentTarget: "16.4",
  entitlements: {
    "com.apple.security.application-groups":
      config.ios.entitlements["com.apple.security.application-groups"],
  },
});

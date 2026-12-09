import * as Haptics from "expo-haptics";

const quiet = (promise: Promise<void>) => void promise.catch(() => {});

export const haptics = {
  select: () => quiet(Haptics.selectionAsync()),
  toggle: () => quiet(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  tap: () => quiet(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  success: () => quiet(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  warn: () => quiet(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  error: () => quiet(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};

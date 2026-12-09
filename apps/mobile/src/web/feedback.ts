// The web app's lib/feedback.ts as this app has it: a failed request as a toast.
import { i18n } from "@lingui/core";
import { errorText } from "~/lib/errors";
import { toast } from "~/lib/toast";
import { ApiError } from "./api";

export function toastError(error: unknown): void {
  // A request that never left is the connection banner's to tell.
  if (error instanceof ApiError && error.status === 0) return;
  toast(i18n._(errorText(error)));
}

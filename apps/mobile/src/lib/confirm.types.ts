/** A question with two answers, asked over the app. */
export interface ConfirmOptions {
  title: string;
  message?: string;
  /** What saying yes does, such as Delete. */
  confirmLabel: string;
  /** Defaults to Cancel. */
  cancelLabel?: string;
  /** Yes deletes something of the owner's: it is drawn in red. */
  destructive?: boolean;
}

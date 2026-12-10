// System screens the app opens itself, a picker or a permission's question: Android reports each
// as the app going behind, which App Lock must not take for the owner leaving it.
let open = 0;

export async function withSystemScreen<T>(show: () => Promise<T>): Promise<T> {
  open += 1;
  try {
    return await show();
  } finally {
    open -= 1;
  }
}

export function systemScreenOpen(): boolean {
  return open > 0;
}

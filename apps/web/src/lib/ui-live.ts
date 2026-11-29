// GET /api/local/ui/live: the data home's ui folder, theme.json and layout.json, as the local
// server streams it, each state as it changes, followed again after the stream ends.
import { ApiError, stream, type UiState } from "@/lib/api";
import { readNdjson } from "@/lib/ndjson";

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 5000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  // An abort that came first fired already: none is left to cut the wait short.
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Hands `onState` each state GET ui/live streams, reconnecting when the stream ends, as a restart
 * ends it, until `signal` aborts or the server refuses the request.
 */
export async function followUi(
  signal: AbortSignal,
  onState: (state: UiState) => void,
): Promise<void> {
  let wait = RETRY_MIN_MS;
  while (!signal.aborted) {
    try {
      const body = await stream("GET /api/local/ui/live", { signal });
      for await (const line of readNdjson<UiState>(body, 0, signal)) {
        wait = RETRY_MIN_MS;
        onState(line.value);
      }
    } catch (error) {
      if (signal.aborted) return;
      // No session: the sign-in screen takes over, and a page signed in again follows anew.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) return;
      // A line that isn't JSON would fail the same way on every retry.
      if (error instanceof SyntaxError) return;
    }
    await sleep(wait, signal);
    wait = Math.min(wait * 2, RETRY_MAX_MS);
  }
}

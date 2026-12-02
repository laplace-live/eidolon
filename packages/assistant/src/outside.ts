import { isPlainObject } from "@eidolon/config";
import { CODEMODE } from "./codemode/script.ts";
import { WEB_FETCH } from "./tools/web-fetch.ts";
import { WEB_SEARCH } from "./tools/web-search.ts";

/**
 * Whether a tool's result brought outside content into the task: a page's answer to web_fetch, an
 * error page's included, a web search's results, or a script's whose nested calls read any.
 */
export function readsOutside(name: string, isError: boolean, details: unknown): boolean {
  if (name === WEB_FETCH) return details !== undefined;
  if (name === CODEMODE) return isPlainObject(details) && details.external === true;
  return name === WEB_SEARCH && !isError;
}

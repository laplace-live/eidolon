import { LIST_MCP_RESOURCE_TEMPLATES_TOOL, LIST_MCP_RESOURCES_TOOL } from "./mcp/servers.ts";
import { WEB_FETCH } from "./tools/web-fetch.ts";
import { WEB_SEARCH } from "./tools/web-search.ts";

/**
 * Whether the result of a tool that is never asked about is someone else's words: a page's answer to
 * web_fetch, an error page's included, a web search's results, or MCP servers' lists.
 */
export function readsOutside(name: string, isError: boolean, details: unknown): boolean {
  switch (name) {
    case WEB_FETCH:
      return details !== undefined;
    case WEB_SEARCH:
      return !isError;
    default:
      return name === LIST_MCP_RESOURCES_TOOL || name === LIST_MCP_RESOURCE_TEMPLATES_TOOL;
  }
}

/**
 * The part of a tool's result that gives a task URLs it may open unasked: the page web_fetch got, or
 * what web_search found. Null for any other, and for words of the call's own, which could be a URL
 * it made up: an error names the URL it was for, and a search's first line has the query.
 */
export function givenBy(name: string, isError: boolean, content: string): string | null {
  if (isError) return null;
  if (name === WEB_FETCH) return content;
  return name === WEB_SEARCH ? content.split("\n").slice(1).join("\n") : null;
}

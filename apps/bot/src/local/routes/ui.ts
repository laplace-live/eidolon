// /api/local/ui: the app's look and layout as the data home's ui folder has them, which every page
// follows through ui/live while it shows.
import { localJson, ndjsonResponse } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";
import { UiFolder } from "../ui.ts";

export function uiRoutes(ui: UiFolder = new UiFolder()): LocalRouteSpec[] {
  return [
    { route: "GET /api/local/ui", handler: () => localJson(200, ui.refresh()) },
    { route: "GET /api/local/ui/live", handler: () => ndjsonResponse(ui.live()) },
  ];
}

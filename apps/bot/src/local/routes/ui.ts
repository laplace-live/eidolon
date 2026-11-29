// /api/local/ui: the app's look as the data home's ui folder gives it, which every page follows
// through ui/live while it shows.
import { localJson, ndjsonResponse } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";
import { UiFolder } from "../ui.ts";

export function uiRoutes(ui: UiFolder = new UiFolder()): LocalRouteSpec[] {
  return [
    { route: "GET /api/local/ui", handler: () => localJson(200, ui.refresh()) },
    { route: "GET /api/local/ui/live", handler: () => ndjsonResponse(ui.live()) },
  ];
}

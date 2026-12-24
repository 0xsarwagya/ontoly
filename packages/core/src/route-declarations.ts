import type { JsonObject } from "./index";

export const ROUTE_DECLARATIONS_METADATA_KEY = "routeDeclarations";

export type MissingRouteDeclaration = {
  readonly line: number;
  readonly declaration: string;
};

/** Routes a file declares in source, and those that got no Route node; `ontoly coverage` counts the missing ones. */
export type RouteDeclarationSummary = {
  readonly declared: number;
  readonly missing: MissingRouteDeclaration[];
};

export function readRouteDeclarationSummary(metadata: JsonObject | undefined): RouteDeclarationSummary | undefined {
  const summary = metadata?.[ROUTE_DECLARATIONS_METADATA_KEY] as Partial<RouteDeclarationSummary> | undefined;
  const isSummary = typeof summary?.declared === "number" && Array.isArray(summary.missing);
  return isSummary ? summary as RouteDeclarationSummary : undefined;
}

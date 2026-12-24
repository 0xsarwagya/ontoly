import { createNodeId, type JsonObject } from "@0xsarwagya/ontoly-core";
import type { RouteDeclaredFact, SemanticFact } from "@0xsarwagya/ontoly-semantic";

/**
 * Routes with one name are one route, unless they differ in a prefix that is only known at run time. The certain route
 * then keeps the name, and the others are named with that prefix: `GET:{config.Root}/users`.
 */
export function separateUncertainRoutes(facts: readonly SemanticFact[]): readonly SemanticFact[] {
  const pathsByRoute = new Map<string, Set<string>>();
  for (const fact of facts.filter(isRoute)) {
    pathsByRoute.set(fact.routeId, (pathsByRoute.get(fact.routeId) ?? new Set()).add(writeWholePath(fact)));
  }
  return facts.map((fact) => {
    const isShared = isRoute(fact) && (pathsByRoute.get(fact.routeId)?.size ?? 0) > 1;
    return isShared ? nameWithWholePath(fact) : fact;
  });
}

/** The metadata of a route that names what is only known at run time. */
export function readUnresolvedParts(fact: RouteDeclaredFact): JsonObject {
  const { unresolvedPrefix, unresolvedSuffix } = fact.metadata ?? {};
  return {
    ...(typeof unresolvedPrefix === "string" ? { unresolvedPrefix } : {}),
    ...(typeof unresolvedSuffix === "string" ? { unresolvedSuffix } : {}),
  };
}

function nameWithWholePath(fact: RouteDeclaredFact): RouteDeclaredFact {
  const name = `${fact.method}:${writeWholePath(fact)}`;
  return { ...fact, name, routeId: createNodeId({ type: "Route", name }) };
}

// The path of a route already ends in its unresolved suffix.
function writeWholePath(fact: RouteDeclaredFact): string {
  return `${readUnresolvedParts(fact).unresolvedPrefix ?? ""}${fact.path}`;
}

function isRoute(fact: SemanticFact): fact is RouteDeclaredFact {
  return fact.kind === "RouteDeclared";
}

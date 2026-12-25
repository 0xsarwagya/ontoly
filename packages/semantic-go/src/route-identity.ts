import { createNodeId, type JsonObject } from "@0xsarwagya/ontoly-core";
import { writePath } from "./router-paths";
import type { RouteDeclaredFact, SemanticFact } from "@0xsarwagya/ontoly-semantic";

/**
 * Routes with one name are one route, unless they differ in a part that is only known at run time. The certain route
 * then keeps the name, and the others are named with that part: `GET:{config.Root}/users`, `GET:{/users/{id}}`.
 */
function separateUncertainRoutes(facts: readonly SemanticFact[]): readonly SemanticFact[] {
  const pathsByRoute = new Map<string, Set<string>>();
  for (const fact of facts.filter(isRoute)) {
    pathsByRoute.set(fact.routeId, (pathsByRoute.get(fact.routeId) ?? new Set()).add(writeWholePath(fact)));
  }
  return facts.map((fact) => {
    const isShared = isRoute(fact) && (pathsByRoute.get(fact.routeId)?.size ?? 0) > 1;
    return isShared && Object.keys(readUnresolvedParts(fact)).length > 0 ? nameWithWholePath(fact) : fact;
  });
}

/** Tells routes from registrations whose path is only known at run time. */
export function splitUnknownRoutes(
  facts: readonly SemanticFact[],
): readonly [readonly SemanticFact[], readonly RouteDeclaredFact[]] {
  const unknownRoutes = facts.filter(isRoute).filter((fact) => fact.metadata?.isPathUnknown === true);
  const isUnknown = new Set<SemanticFact>(unknownRoutes);
  return [separateUncertainRoutes(facts.filter((fact) => !isUnknown.has(fact))), unknownRoutes];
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
  const wholePath = writeWholePath(fact);
  // Real paths start with a slash, so a name in braces never equals one.
  const name = `${fact.method}:${wholePath.startsWith("{") ? wholePath : `{${wholePath}}`}`;
  return { ...fact, name, routeId: createNodeId({ type: "Route", name }) };
}

function writeWholePath(fact: RouteDeclaredFact): string {
  return writePath({ text: fact.path, ...readUnresolvedParts(fact) });
}

export function isRoute(fact: SemanticFact): fact is RouteDeclaredFact {
  return fact.kind === "RouteDeclared";
}

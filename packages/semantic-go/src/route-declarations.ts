import type { CompilerSymbol } from "@0xsarwagya/ontoly-compiler";
import {
  compareCodeUnits,
  ROUTE_DECLARATIONS_METADATA_KEY,
  type MissingRouteDeclaration,
} from "@0xsarwagya/ontoly-core";
import type { GoProject } from "@0xsarwagya/ontoly-go";
import type { RouteDeclaredFact } from "@0xsarwagya/ontoly-semantic";

/** Records on each file how many registrations it holds and which of them make no route, as their path is unknown. */
export function addRouteDeclarationSummaries(
  project: GoProject,
  routes: readonly RouteDeclaredFact[],
  unknownRoutes: readonly RouteDeclaredFact[],
  symbols: Map<string, CompilerSymbol>,
): void {
  for (const { id, file } of project.files) {
    const symbol = symbols.get(id);
    const inFile = (fact: RouteDeclaredFact) => fact.file === file;
    const missing = listMissing(unknownRoutes.filter(inFile));
    const declared = new Set([...routes, ...unknownRoutes].filter(inFile).map((fact) => JSON.stringify(fact.span))).size;
    if (!symbol || declared === 0) continue;
    symbols.set(id, {
      ...symbol,
      metadata: { ...symbol.metadata, [ROUTE_DECLARATIONS_METADATA_KEY]: { declared, missing } },
    });
  }
}

function listMissing(facts: readonly RouteDeclaredFact[]): MissingRouteDeclaration[] {
  const missing = new Map(facts.map((fact) => {
    const declaration = String(fact.metadata?.registeredWith);
    const line = fact.span?.startLine ?? 0;
    return [`${line} ${declaration}`, { line, declaration }];
  }));
  return [...missing.values()].sort((left, right) =>
    left.line - right.line || compareCodeUnits(left.declaration, right.declaration));
}

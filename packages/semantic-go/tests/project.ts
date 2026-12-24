import { analyzeGoProject } from "@0xsarwagya/ontoly-go";
import { generateGoCompilerArtifacts } from "@0xsarwagya/ontoly-semantic-go";

type Artifacts = ReturnType<typeof generateGoCompilerArtifacts>;

export function generateArtifacts(sources: Readonly<Record<string, string>>): Artifacts {
  const files = Object.keys(sources).filter((file) => file.endsWith(".go"));
  return generateGoCompilerArtifacts({
    project: analyzeGoProject({ root: "/test", files, sourceProvider: (file) => sources[file] }),
  });
}

export function listCalls(artifacts: Artifacts): readonly string[] {
  return artifacts.relationships
    .filter((relationship) => relationship.type === "CALLS")
    .map((relationship) => `${relationship.from} -> ${relationship.to}`);
}

export function listUnresolvedCallees(artifacts: Artifacts): readonly string[] {
  return artifacts.symbols.flatMap((symbol) => {
    const callSites = symbol.metadata?.callSites as { readonly unresolved: readonly { readonly callee: string }[] } | undefined;
    return callSites?.unresolved.map((site) => site.callee) ?? [];
  });
}

export function listRoutes(artifacts: Artifacts): readonly string[] {
  return artifacts.symbols.filter((symbol) => symbol.kind === "Route").map((symbol) => symbol.name);
}

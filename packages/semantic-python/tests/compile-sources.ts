import type { CompilerRelationship, CompilerSymbol } from "@0xsarwagya/ontoly-compiler";
import { analyzePythonProject } from "@0xsarwagya/ontoly-python";
import { generatePythonCompilerArtifacts } from "@0xsarwagya/ontoly-semantic-python";

const ROOT = "/test";

export interface CompiledSources {
  readonly routes: readonly string[];
  symbolNamed(id: string): CompilerSymbol | undefined;
  /** Edges of one type as `from -> to`, without the ids' kind prefixes and file names. */
  edgesOf(type: CompilerRelationship["type"]): readonly string[];
}

export function compileSources(sources: Readonly<Record<string, string>>): CompiledSources {
  const project = analyzePythonProject({
    root: ROOT,
    files: Object.keys(sources).sort(),
    sourceProvider: (path) => sources[path.replace(`${ROOT}/`, "")],
  });
  const { symbols, relationships } = generatePythonCompilerArtifacts({ project });
  const labels = new Map(symbols.map((symbol) => [symbol.id, symbol.name]));
  return {
    routes: symbols.filter((symbol) => symbol.kind === "Route").map((symbol) => symbol.name).sort(),
    symbolNamed: (id) => symbols.find((symbol) => symbol.id === id),
    edgesOf: (type) => relationships
      .filter((edge) => edge.type === type)
      .map((edge) => `${labels.get(edge.from) ?? edge.from} -> ${labels.get(edge.to) ?? edge.to}`)
      .sort(),
  };
}

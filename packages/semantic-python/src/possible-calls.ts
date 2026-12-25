import type { PythonCall, PythonImport, PythonProject } from "@0xsarwagya/ontoly-python";
import { locationKey } from "./resolution";

const WILDCARD_IMPORT = "*";

/** Finds calls that may reach the repository although their receiver or import is unknown. */
export class PossibleCallFinder {
  private readonly callableNames: ReadonlySet<string>;
  private readonly importedNames: ReadonlySet<string>;
  private readonly externalNames: ReadonlySet<string>;

  constructor(project: PythonProject) {
    this.callableNames = new Set([...project.functions, ...project.methods].map((callable) => unqualifiedName(callable.name)));
    this.importedNames = new Set(project.imports.flatMap(boundNameKeys));
    const modulePaths = listModulePathSuffixes(project.files.map((file) => file.file));
    const repositoryNames = new Set(project.imports
      .filter((imp) => mayImportRepository(imp, modulePaths))
      .flatMap(boundNameKeys));
    this.externalNames = new Set([...this.importedNames].filter((key) => !repositoryNames.has(key)));
  }

  // A declared name called on a value of unknown type, or bound by an import that does not resolve to one module.
  mayCallRepository(call: PythonCall): boolean {
    if (!call.calleeName || !this.callableNames.has(unqualifiedName(call.calleeName))) return false;
    const root = /^\(*([\p{ID_Start}_]\p{ID_Continue}*)(?!\p{ID_Continue}*["'])/u.exec(call.calleeName)?.[1];
    if (!root || this.externalNames.has(locationKey(call.file, root))) return false;
    return call.methodName !== undefined
      || this.importedNames.has(locationKey(call.file, root))
      || this.importsRepositoryWildcard(call.file);
  }

  private importsRepositoryWildcard(file: string): boolean {
    const key = locationKey(file, WILDCARD_IMPORT);
    return this.importedNames.has(key) && !this.externalNames.has(key);
  }
}

function unqualifiedName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

// `import a.b` binds `a`.
function boundNameKeys(imp: PythonImport): readonly string[] {
  return imp.names.map((name) => locationKey(imp.file, name.alias ?? name.name.replace(/\..*/, "")));
}

// `src/shop/billing.py` can be imported as `billing`, `shop.billing` or `src.shop.billing`, depending on sys.path.
function listModulePathSuffixes(files: readonly string[]): ReadonlySet<string> {
  const suffixes = new Set<string>();
  for (const file of files) {
    const segments = file.replace(/(\/__init__)?\.pyi?$/, "").split("/");
    for (let end = segments.length; end > 0; end -= 1) {
      for (let start = 0; start < end; start += 1) suffixes.add(segments.slice(start, end).join("."));
    }
  }
  return suffixes;
}

function mayImportRepository(imp: PythonImport, modulePaths: ReadonlySet<string>): boolean {
  return imp.relative || modulePaths.has(imp.module);
}

import type { PythonBinding, PythonImport, PythonProject, PythonReference, PythonScope } from "@0xsarwagya/ontoly-python";
import { readCallee, type FastApiRouters } from "./fastapi-routers";
import { locationKey, type Location, type PythonNameResolver } from "./resolution";
import { analyzeTypes, type PythonTypeInference } from "./type-inference";

const HTTP_METHODS = new Set(["get", "post", "put", "delete", "patch", "head", "options", "trace"]);
export const MULTI_METHOD_DECORATOR = "api_route";

// Frameworks whose verb decorators are plain functions: `from litestar import get`.
const BARE_VERB_FRAMEWORKS = new Set(["litestar", "starlite", "blacksheep", "esmerald", "ravyn"]);
const WILDCARD_IMPORT = "*";
const MAX_FOLLOWED_IMPORTS = 1_000;

/** The route decorator a plain name stands for; not certain when something else could supply the name. */
export interface BareVerb {
  readonly verb: string;
  readonly router: readonly PythonBinding[];
  readonly isCertain: boolean;
}

export function isRouteVerb(name: string): boolean {
  return HTTP_METHODS.has(name) || name === MULTI_METHOD_DECORATOR;
}

/** Follows `get = app.get` and imports of `get`, because tracing and patching libraries name their decorators alike. */
export class BareVerbResolver {
  private readonly types: PythonTypeInference;
  private readonly names: PythonNameResolver;
  private readonly imports: ReadonlyMap<string, readonly PythonImport[]>;
  private readonly frameworkNames = new Map<string, boolean | undefined>();

  constructor(project: PythonProject, private readonly routers: FastApiRouters) {
    const { types, names } = analyzeTypes(project);
    this.types = types;
    this.names = names;
    const imports = new Map<string, PythonImport[]>();
    for (const item of project.imports) {
      const inFile = imports.get(item.file);
      if (inFile) inFile.push(item);
      else imports.set(item.file, [item]);
    }
    this.imports = imports;
  }

  resolve(name: string, scope: PythonScope): BareVerb | undefined {
    if (!isRouteVerb(name)) return undefined;
    const bindings = this.types.resolveVariable({ root: name, path: [] }, scope);
    if (bindings.length > 0) return this.readAssignedVerb(bindings);
    const isCertain = this.comesFromFramework(scope.file, name);
    return isCertain === undefined ? undefined : { verb: name, router: [], isCertain };
  }

  // `get = app.get` or `get = app.router.get`.
  private readAssignedVerb(bindings: readonly PythonBinding[]): BareVerb | undefined {
    const verbs = bindings.flatMap((binding) => this.readMemberVerb(binding) ?? []);
    const [first] = verbs;
    return first && { ...first, isCertain: first.isCertain && bindings.length === 1 };
  }

  private readMemberVerb(binding: PythonBinding): BareVerb | undefined {
    const [value, ...others] = binding.value ?? [];
    if (typeof value !== "object" || others.length > 0 || binding.isParameter) return undefined;
    const verb = value.path.at(-1);
    if (verb === undefined || !isRouteVerb(verb)) return undefined;
    const scope = this.types.scopeOf(binding);
    const router = this.types.resolveVariable({ root: value.root, path: value.path.slice(0, -1) }, scope);
    return { verb, router, isCertain: this.routers.isRouter(router) || this.isFrameworkObject(value, scope) };
  }

  // `app` in `app.router.get`, when it is a FastAPI router or built by a class of a known framework.
  private isFrameworkObject({ root }: PythonReference, scope: PythonScope): boolean {
    const bindings = this.types.resolveVariable({ root, path: [] }, scope);
    if (this.routers.isRouter(bindings)) return true;
    const [binding, ...others] = bindings;
    const constructor = readCallee(binding?.value);
    if (!binding || !constructor || others.length > 0) return false;
    return this.comesFromFramework(this.types.scopeOf(binding).file, constructor.root) === true;
  }

  /** False when only some of the imports that may supply the name lead to a framework, undefined when none does. */
  private comesFromFramework(file: string, name: string): boolean | undefined {
    const key = locationKey(file, name);
    if (!this.frameworkNames.has(key)) this.frameworkNames.set(key, this.followImports(file, name));
    return this.frameworkNames.get(key);
  }

  private followImports(file: string, name: string): boolean | undefined {
    const origins = new Set<boolean>();
    const visited = new Set<string>();
    const pending: Location[] = [{ file, name }];
    for (let next = pending.pop(); next && visited.size < MAX_FOLLOWED_IMPORTS; next = pending.pop()) {
      const key = locationKey(next.file, next.name ?? "");
      if (next.name === undefined || visited.has(key)) continue;
      visited.add(key);
      const imports = this.importsOf(next.file, next.name);
      const isWildcardOnly = !imports.some((item) => bindsName(item, next.name));
      // The file's own definition may replace what a wildcard import supplies.
      if (isWildcardOnly && this.names.locate(next.file, next.name)?.file === next.file) origins.add(false);
      for (const item of imports) {
        const isFramework = !item.relative && BARE_VERB_FRAMEWORKS.has(item.module.replace(/\..*/, ""));
        const source = isFramework ? undefined : this.names.importedLocation(item, next.name);
        if (source) pending.push(source);
        else origins.add(isFramework);
      }
    }
    return origins.has(true) ? !origins.has(false) : undefined;
  }

  // The imports that bind the name, or else the wildcard imports that may supply it.
  private importsOf(file: string, name: string): readonly PythonImport[] {
    const imports = this.imports.get(file) ?? [];
    const named = imports.filter((item) => bindsName(item, name));
    return named.length > 0 ? named : imports.filter((item) => item.names.some((imported) => imported.name === WILDCARD_IMPORT));
  }
}

function bindsName(item: PythonImport, name: string | undefined): boolean {
  return item.names.some((imported) => (imported.alias ?? imported.name) === name);
}

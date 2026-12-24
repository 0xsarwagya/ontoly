import {
  compareCodeUnits,
  createNodeId,
  ROUTE_DECLARATIONS_METADATA_KEY,
  type RouteDeclarationSummary,
  type SourceSpan,
} from "@0xsarwagya/ontoly-core";
import type { CompilerSymbol } from "@0xsarwagya/ontoly-compiler";
import type { PythonBinding, PythonDecorator, PythonProject } from "@0xsarwagya/ontoly-python";
import type { RouteDeclaredFact, SemanticFact } from "@0xsarwagya/ontoly-semantic";
import { FastApiRouters, type RouterPrefix } from "./fastapi-routers";
import type { PythonFrameworkAnalyzer } from "./index";
import { locationKey, readStringList } from "./resolution";
import { analyzeTypes, type PythonTypeInference } from "./type-inference";

const ANALYZER_ID = "@0xsarwagya/ontoly-semantic-python:fastapi";
const ANALYZER_VERSION = "1.1.0";

const HTTP_METHODS = new Set(["get", "post", "put", "delete", "patch", "head", "options", "trace"]);
// Frameworks whose verb decorators are plain functions: `from litestar import get`.
const BARE_VERB_FRAMEWORKS = new Set(["litestar", "starlite", "blacksheep", "esmerald", "ravyn"]);
const MULTI_METHOD_DECORATOR = "api_route";
const DEFAULT_METHOD = "GET";

const FACT_BASE = { analyzerId: ANALYZER_ID, framework: "FastAPI", confidence: "exact" } as const;

/** A function or method that serves routes; a nested function has no node, so only its enclosing one is known. */
interface RouteOwner {
  readonly mountedById: string;
  readonly handlerId?: string | undefined;
  readonly classId?: string | undefined;
  readonly span: SourceSpan;
}

interface RouteDeclaration {
  readonly decorator: PythonDecorator;
  readonly owner: RouteOwner;
  readonly router: readonly PythonBinding[];
  // Undefined when the source does not say what the path or the methods are.
  readonly path: string | undefined;
  readonly methods: readonly string[] | undefined;
}

export function createFastApiAnalyzer(): PythonFrameworkAnalyzer {
  return {
    id: ANALYZER_ID,
    name: "FastAPI",
    version: ANALYZER_VERSION,
    capabilities: ["routes", "dependency-injection", "models"],
    detect: (project) => {
      const importEvidence = project.imports
        .filter((i) => isFastApiModule(i.module))
        .map((i) => i.module);
      const decoratorEvidence = readRoutes(project).declarations.map(({ decorator }) => `@${decorator.name}`);
      const evidence = [...new Set([...importEvidence, ...decoratorEvidence])].sort();
      return {
        framework: "FastAPI",
        detected: evidence.length > 0,
        confidence: importEvidence.length > 0 ? "exact" : "inferred",
        evidence,
        analyzerId: ANALYZER_ID,
        analyzerVersion: ANALYZER_VERSION,
        coverage: evidence.length > 0 ? 100 : 0,
      };
    },
    analyze: (project) => [
      ...declareRoutes(project),
      ...declareDependencies(project),
      ...declareModels(project),
    ],
  };
}

/** Records on each file how many routes it declares and which of them have no Route node. */
export function addRouteDeclarationSummaries(
  project: PythonProject,
  facts: readonly SemanticFact[],
  symbols: Map<string, CompilerSymbol>,
): void {
  const routedLines = new Set(facts.flatMap((fact) =>
    fact.kind === "RouteDeclared" ? [`${fact.file}:${fact.metadata?.declaredAtLine}`] : []));
  const summaries = new Map<string, RouteDeclarationSummary>();
  for (const { decorator } of readRoutes(project).declarations) {
    const line = decorator.span.startLine;
    const summary = summaries.get(decorator.file) ?? { declared: 0, missing: [] };
    const missing = routedLines.has(`${decorator.file}:${line}`)
      ? summary.missing
      : [...summary.missing, { line, declaration: `@${decorator.name}` }];
    summaries.set(decorator.file, { declared: summary.declared + 1, missing });
  }
  for (const { id, file } of project.files) {
    const summary = summaries.get(file);
    const symbol = symbols.get(id);
    if (!summary || !symbol) continue;
    const missing = [...summary.missing].sort((a, b) =>
      a.line - b.line || compareCodeUnits(a.declaration, b.declaration));
    symbols.set(id, {
      ...symbol,
      metadata: { ...symbol.metadata, [ROUTE_DECLARATIONS_METADATA_KEY]: { ...summary, missing } },
    });
  }
}

function declareRoutes(project: PythonProject): readonly RouteDeclaredFact[] {
  const { declarations, routers } = readRoutes(project);
  return declarations.flatMap((declaration) => {
    const { path, methods = [], router } = declaration;
    if (path === undefined) return [];
    return routers.findPrefixes(router).flatMap((prefix) =>
      methods.map((method) => createRouteFact(declaration, method, path, prefix)));
  });
}

function createRouteFact(
  { decorator, owner }: RouteDeclaration,
  method: string,
  declaredPath: string,
  { prefix, isComplete }: RouterPrefix,
): RouteDeclaredFact {
  const path = `${prefix}${declaredPath}` || "/";
  const name = `${method}:${path}`;
  return {
    ...FACT_BASE,
    kind: "RouteDeclared",
    routeId: createNodeId({ type: "Route", name }),
    name,
    method,
    path,
    file: decorator.file,
    controllerId: owner.classId,
    classId: owner.classId,
    handlerId: owner.handlerId,
    mountedById: owner.mountedById,
    ...(prefix ? { controllerPath: prefix, methodPath: declaredPath } : {}),
    decorator: decorator.expression,
    span: owner.span,
    metadata: { declaredAtLine: decorator.span.startLine, isPathPartial: !isComplete },
  };
}

function isFastApiModule(module: string): boolean {
  return module === "fastapi" || module.startsWith("fastapi.");
}

interface ProjectRoutes {
  readonly declarations: readonly RouteDeclaration[];
  readonly routers: FastApiRouters;
}

const routesByProject = new WeakMap<PythonProject, ProjectRoutes>();

// Detection, facts and coverage all need the same scan.
function readRoutes(project: PythonProject): ProjectRoutes {
  const known = routesByProject.get(project);
  if (known) return known;
  const routers = new FastApiRouters(project);
  const routes = { declarations: findRouteDeclarations(project, routers), routers };
  routesByProject.set(project, routes);
  return routes;
}

function findRouteDeclarations(project: PythonProject, routers: FastApiRouters): readonly RouteDeclaration[] {
  const { types } = analyzeTypes(project);
  // HTTP clients and caches decorate methods with the same verbs, so a method needs a sign of FastAPI.
  const fastApiFiles = new Set(project.imports.filter((item) => isFastApiModule(item.module)).map((item) => item.file));
  const bareVerbs = findBareVerbs(project);
  const functions = project.functions.flatMap((item) => item.decorators.map((decorator) =>
    ({ decorator, isStrict: false, owner: { mountedById: item.id, handlerId: item.id, span: item.span } })));
  const methods = project.methods.flatMap((item) => item.decorators.map((decorator) =>
    ({ decorator, isStrict: true, owner: { mountedById: item.classId, handlerId: item.id, classId: item.classId, span: item.span } })));
  const nested = project.nestedDecorators.map((decorator) =>
    ({ decorator, isStrict: true, owner: { mountedById: decorator.targetId, span: decorator.span } }));
  return [...functions, ...methods, ...nested].flatMap(({ decorator, isStrict, owner }) => {
    const isBareVerb = decorator.reference?.path.length === 0;
    if (isBareVerb && (isStrict || !bareVerbs.has(locationKey(decorator.file, decorator.reference.root)))) return [];
    const declaration = readRouteDeclaration(decorator, owner, types);
    if (!declaration) return [];
    const isRouter = routers.isRouter(declaration.router);
    const isCertain = !isStrict || fastApiFiles.has(decorator.file);
    // `@mock.patch("module.name")` has a route verb too, but neither a router nor a path.
    return isRouter || (isCertain && declaration.path !== undefined && /^(?:$|\/)/.test(declaration.path)) ? [declaration] : [];
  });
}

// Tracing and patching libraries name their decorators `trace` and `patch` too.
function findBareVerbs(project: PythonProject): ReadonlySet<string> {
  return new Set(project.imports
    .filter((item) => !item.relative && BARE_VERB_FRAMEWORKS.has(item.module.replace(/\..*/, "")))
    .flatMap((item) => item.names.map((name) => locationKey(item.file, name.alias ?? name.name))));
}

function readRouteDeclaration(
  decorator: PythonDecorator,
  owner: RouteOwner,
  types: PythonTypeInference,
): RouteDeclaration | undefined {
  // `@router.get("/users")`, or `@get("/users")` on a function.
  const isBareVerb = decorator.reference?.path.length === 0;
  const verb = decorator.reference?.path.at(-1) ?? (isBareVerb ? decorator.reference?.root : undefined) ?? "";
  const scope = types.contextOf(decorator.scopeId ?? "")?.scope;
  const isRouteVerb = HTTP_METHODS.has(verb) || verb === MULTI_METHOD_DECORATOR;
  if (!decorator.reference || !scope || !isRouteVerb) return undefined;

  const receiver = { root: decorator.reference.root, path: decorator.reference.path.slice(0, -1) };
  const router = isBareVerb ? [] : types.resolveVariable(receiver, scope);
  const pathArgument = decorator.callArguments?.find((argument) => argument.keyword === "path")
    ?? decorator.callArguments?.find((argument) => argument.keyword === undefined);
  const isDefaultPath = isBareVerb && decorator.expression.endsWith("()");
  const path = isDefaultPath ? "/" : types.resolveText(pathArgument?.value, scope);
  return { decorator, owner, router, path, methods: readMethods(decorator, verb) };
}

function readMethods(decorator: PythonDecorator, verb: string): readonly string[] | undefined {
  if (verb !== MULTI_METHOD_DECORATOR) return [verb.toUpperCase()];
  const methods = decorator.arguments.find((argument) => /^methods\s*=/.test(argument));
  if (!methods) return [DEFAULT_METHOD];
  const names = readStringList(methods.slice(methods.indexOf("=") + 1));
  return names?.map((name) => name.toUpperCase());
}

function declareDependencies(project: PythonProject): readonly SemanticFact[] {
  return project.functions.flatMap((func) => func.parameters
    .filter((param) => param.annotation === "Depends" || param.defaultValue?.startsWith("Depends("))
    .map((param): SemanticFact => {
      const token = param.defaultValue ?? param.annotation ?? "";
      return {
        ...FACT_BASE,
        kind: "DependencyInjected",
        fromClassId: func.id,
        toId: createNodeId({ type: "Function", name: token }),
        parameter: param.name,
        token,
        span: func.span,
      };
    }));
}

function declareModels(project: PythonProject): readonly SemanticFact[] {
  return project.classes
    .filter((cls) => cls.bases.some((base) => base === "BaseModel" || base === "pydantic.BaseModel"))
    .map((cls): SemanticFact => ({
      ...FACT_BASE,
      kind: "ProviderDeclared",
      providerId: cls.id,
      name: cls.name,
      file: cls.file,
      classId: cls.id,
      providerKind: "class",
      span: cls.span,
      metadata: { fastapiKind: "pydantic-model" },
    }));
}

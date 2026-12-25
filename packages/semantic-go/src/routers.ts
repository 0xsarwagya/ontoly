import { NIL_VALUE, UNKNOWN_VALUE, type GoProject, type GoValueId } from "@0xsarwagya/ontoly-go";
import { isTestFile } from "./packages";
import { GoPathReader } from "./path-reader";
import { BUILTIN_PATH, type GoEntity, type GoResolver, type GoType } from "./resolution";
import { combinePaths, findRouterFramework, type GoPathText, type GoRouterFramework } from "./router-paths";
import {
  describeEntries,
  NOT_ENTERED,
  OutcomeMemo,
  restoreEntries,
  restoreEntry,
  type EnteringCalls,
  type Outcome,
} from "./trace-outcomes";
import { GoRouteHandlers } from "./route-handlers";
import { findFrameworkOfType, GoRouterWrappers } from "./router-wrappers";
import { append, findFunctionDeclaration, findParameter, GoValueIndex, type GoParameterValue } from "./value-index";
import { GoValueTracer } from "./value-tracer";

const PREFIXING_METHODS = new Set(["Group", "Route"]);
/** Methods that return the router they are called on, or one with the same prefix. */
const CHAINING_METHODS = new Set([
  "With", "Use", "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "Get", "Post", "Put", "Delete", "Patch",
]);
const MOUNTING_METHODS = new Set(["Mount", "Use"]);
/** What a call resolves to when its receiver may hold a router that was not traced. */
const UNTRACED_CALLEES = new Set<GoEntity["kind"]>(["interfaceMethod", "undecided", "unknown"]);

/** One router made at run time. A constructor call in a function makes one for each call of that function. */
interface RouterInstance {
  readonly constructorCall: number;
  readonly entered: EnteringCalls;
}

export interface GoRouterPrefix extends GoPathText {
  /** Known when the router was traced to a value of that framework. */
  readonly framework?: GoRouterFramework | undefined;
  /** Known for a whole router that is not mounted, not for a group. */
  readonly instance?: RouterInstance | undefined;
}

export interface GoRegisteredRoute {
  readonly prefix: GoRouterPrefix;
  readonly path: GoPathText;
  /** The callers for which the registration has this path. */
  readonly entered: EnteringCalls;
  /** Whether the call goes to a repository method that wraps a router. */
  readonly isWrapped: boolean;
}

interface Mount {
  readonly callIndex: number;
  /** How the function that mounts the router was entered. */
  readonly entered: EnteringCalls;
  readonly instance: RouterInstance;
}

type RouterOutcomes = readonly Outcome<GoRouterPrefix>[];

/** Finds the routes a project registers. Tests mount production routers in ways of their own, so only tests see those. */
export class GoRouterTracer {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;
  readonly #handlers: GoRouteHandlers;
  #production: RouterScope | undefined;
  #tests: RouterScope | undefined;

  constructor(project: GoProject, resolver: GoResolver) {
    this.#project = project;
    this.#resolver = resolver;
    this.#handlers = new GoRouteHandlers(project, resolver);
  }

  /** Every prefix and path a call such as `group.GET("/users", list)` registers. */
  listRoutes(callIndex: number): readonly GoRegisteredRoute[] {
    if (isTestFile(this.#project.calls[callIndex]?.file ?? "")) {
      this.#tests ??= new RouterScope(this.#project, this.#resolver, this.#handlers, () => true);
      return this.#tests.listRoutes(callIndex);
    }
    this.#production ??= new RouterScope(this.#project, this.#resolver, this.#handlers, (file) => !isTestFile(file));
    return this.#production.listRoutes(callIndex);
  }

  /** The value a registration passes as its handler. */
  findHandler(callIndex: number, framework: GoRouterFramework, { entered, isWrapped }: GoRegisteredRoute): GoValueId | undefined {
    return isWrapped
      ? this.#handlers.findWrappedHandler(callIndex, framework, entered)
      : this.#handlers.findHandler(callIndex, framework, entered);
  }
}

/** Follows routers through variables, fields, groups, mounts and function calls to the prefixes they serve under. */
class RouterScope {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;
  readonly #index: GoValueIndex;
  readonly #tracer: GoValueTracer;
  readonly #paths: GoPathReader;
  readonly #wrappers: GoRouterWrappers;
  readonly #handlers: GoRouteHandlers;
  readonly #memo: OutcomeMemo<GoRouterPrefix>;
  /** Mounts by the constructor call that made the mounted router. */
  #mounts: ReadonlyMap<number, readonly Mount[]> = new Map();

  constructor(
    project: GoProject,
    resolver: GoResolver,
    handlers: GoRouteHandlers,
    includesFile: (file: string) => boolean,
  ) {
    this.#handlers = handlers;
    this.#project = project;
    this.#resolver = resolver;
    this.#index = new GoValueIndex(project, resolver, includesFile);
    this.#tracer = new GoValueTracer(project, resolver, this.#index);
    this.#paths = new GoPathReader(project, this.#tracer);
    this.#wrappers = new GoRouterWrappers(project, resolver);
    this.#memo = new OutcomeMemo(this.#tracer.budget);
    this.#mounts = this.#findMounts(includesFile);
    // Prefixes read so far do not count the mounts.
    this.#memo.clear();
  }

  listRoutes(callIndex: number): readonly GoRegisteredRoute[] {
    const router = this.#tracer.findReceiver(callIndex);
    const path = this.#tracer.findArgument(callIndex, 0);
    if (router === undefined || path === undefined) return [];

    if (this.#wrappers.isBodyOfWrapper(callIndex, path)) return [];

    this.#tracer.budget.restart();
    const callee = this.#resolver.resolveCallee(callIndex);
    const method = findFunctionDeclaration(callee);
    if (method) return this.#listWrapperRoutes(callIndex, router, path, method.id);

    const mayBeRouter = UNTRACED_CALLEES.has(callee.kind) && this.#mayPassHandler(callIndex);
    const prefixes = this.#readRouter(router, NOT_ENTERED, 0)
      .filter(({ found }) => found.framework !== undefined || mayBeRouter);
    return this.#joinPaths(prefixes, path).map((route) => ({ ...route, isWrapped: false }));
  }

  // `app.Get("timeout", time.Second)` on a type that holds a router looks up a key.
  #listWrapperRoutes(callIndex: number, wrapper: GoValueId, path: GoValueId, methodId: string): readonly GoRegisteredRoute[] {
    const framework = this.#wrappers.findHeldFramework(this.#resolver.typeOf(this.#resolver.resolve(wrapper)));
    if (!framework) return [];
    return this.#joinPaths(this.#readWrapper(callIndex, wrapper, methodId, framework), path)
      .filter((route) => route.path.unresolvedPrefix === undefined
        ? route.path.text === "" || route.path.text.startsWith("/")
        : this.#handlers.findWrappedHandler(callIndex, framework, route.entered) !== undefined)
      .map((route) => ({ ...route, isWrapped: true }));
  }

  #joinPaths(prefixes: RouterOutcomes, path: GoValueId): readonly Omit<GoRegisteredRoute, "isWrapped">[] {
    return prefixes.flatMap(({ entered, found: prefix }) =>
      this.#paths.read(path, entered, 0).map((outcome) => ({ prefix, path: outcome.found, entered: outcome.entered })));
  }

  // The prefix is that of the one router to which the wrapper passes its path as it is.
  #readWrapper(callIndex: number, wrapper: GoValueId, methodId: string, framework: GoRouterFramework): RouterOutcomes {
    const inside = new Map([[methodId, callIndex]]);
    const prefixes = this.#wrappers.listPassingCalls(methodId)
      .flatMap((passingCall) => this.#readRouter(this.#tracer.findReceiver(passingCall) ?? UNKNOWN_VALUE, inside, 0))
      .filter(({ found }) => found.framework !== undefined);
    const [prefix] = prefixes;
    return prefix && prefixes.length === 1
      ? [{ ...prefix, entered: restoreEntry(prefix.entered, methodId, undefined) }]
      : [{ entered: NOT_ENTERED, found: { ...this.#tracer.nameUnresolved(wrapper), framework } }];
  }

  // `client.Post("/users", user)` sends a body where a router takes a function.
  #mayPassHandler(callIndex: number): boolean {
    const handler = this.#project.flow.calls[callIndex]?.arguments.at(-1);
    if (handler === undefined || handler === NIL_VALUE) return false;
    const type = this.#resolver.typeOf(this.#resolver.resolve(handler));
    const isBuiltin = type.kind === "external" && type.path === BUILTIN_PATH;
    const isPlainStruct = this.#resolver.findStruct(type) !== undefined && !this.#resolver.hasMethod(type, "ServeHTTP");
    return !isBuiltin && type.kind !== "map" && !isPlainStruct;
  }

  #findMounts(includesFile: (file: string) => boolean): ReadonlyMap<number, readonly Mount[]> {
    const mounts = new Map<number, Mount[]>();
    this.#project.calls.forEach(({ file, methodName }, callIndex) => {
      const mounted = this.#tracer.findArgument(callIndex, 1);
      if (!methodName || !MOUNTING_METHODS.has(methodName) || !includesFile(file) || mounted === undefined) return;
      this.#tracer.budget.restart();
      for (const { entered, found: { instance } } of this.#readRouter(mounted, NOT_ENTERED, 0)) {
        if (instance) append(mounts, instance.constructorCall, { callIndex, entered, instance });
      }
    });
    return mounts;
  }

  #readRouter(router: GoValueId, entered: EnteringCalls, hops: number): RouterOutcomes {
    const valueId = this.#skipChaining(router);
    const type = this.#resolver.typeOf(this.#resolver.resolve(valueId));
    const framework = findFrameworkOfType(type);
    if (type.kind === "external" && framework?.rootTypes.has(type.name)) return [{ entered, found: { text: "", framework } }];

    const unresolved = this.#nameUnresolved(valueId, entered);
    if (this.#tracer.isTooFar(hops)) return unresolved;
    return this.#memo.read(`${valueId} ${describeEntries(entered)}`, unresolved, () =>
      this.#traceRouter(valueId, type, entered, hops + 1));
  }

  #traceRouter(valueId: GoValueId, type: GoType, entered: EnteringCalls, hops: number): RouterOutcomes {
    const value = this.#tracer.findValue(valueId);
    if (value?.kind === "call") return this.#readCall(value.callIndex, 0, entered, hops);
    if (value?.kind === "result") {
      const operand = this.#tracer.findValue(value.operand);
      return operand?.kind === "call" ? this.#readCall(operand.callIndex, value.index, entered, hops) : [];
    }
    if (value?.kind === "parameter") return canHoldRouter(type) ? this.#readParameter(value, entered, hops) : [];

    const embedded = this.#readEmbeddedRouter(valueId, type, entered, hops);
    if (embedded) return embedded;
    const object = this.#index.findObject(valueId);
    if (object === undefined) return [];
    return value?.kind === "selection" && this.#resolver.resolve(valueId).kind === "field"
      ? this.#tracer.readField(value.operand, object, entered, (field, creator) => this.#readRouter(field, creator, hops))
      : this.#readRouter(object, entered, hops);
  }

  // `type Server struct{ *gin.Engine }` serves the routes of its engine.
  #readEmbeddedRouter(valueId: GoValueId, type: GoType, entered: EnteringCalls, hops: number): RouterOutcomes | undefined {
    const struct = this.#resolver.findStruct(type);
    if (!struct) return undefined;
    const routers = struct.fields.filter((field) => field.embedded).flatMap((field) => {
      const fieldType = this.#resolver.resolveType({ ...struct.scope, text: field.type });
      const framework = findFrameworkOfType(fieldType);
      return framework && fieldType.kind === "external" ? [{ field, framework, typeName: fieldType.name }] : [];
    });
    const [router, ...others] = routers;
    if (!router || others.length > 0) return undefined;

    const { field, framework, typeName } = router;
    if (framework.rootTypes.has(typeName)) return [{ entered, found: { text: "", framework } }];
    const object = this.#index.findFieldObject(struct.structId, field.name);
    const outcomes = object === undefined
      ? []
      : this.#tracer.readField(valueId, object, entered, (embedded, creator) => this.#readRouter(embedded, creator, hops));
    if (outcomes.length > 0) return outcomes;
    return [{ entered, found: { text: "", framework, unresolvedPrefix: `{${struct.name}.${field.name}}` } }];
  }

  #readParameter(parameter: GoParameterValue, entered: EnteringCalls, hops: number): RouterOutcomes {
    const passed = this.#tracer.readArguments(parameter, entered, (argument, caller) => this.#readRouter(argument, caller, hops));
    // Which caller it was only matters to the function's other parameters.
    const isOnlyParameter = this.#index.countParameters(parameter.owner) === 1;
    return [
      ...this.#readCallbackRouter(parameter, entered, hops),
      ...(isOnlyParameter ? passed.map((outcome) => ({ ...outcome, entered })) : passed),
    ];
  }

  #readCall(callIndex: number, resultIndex: number, entered: EnteringCalls, hops: number): RouterOutcomes {
    const declaration = findFunctionDeclaration(this.#resolver.resolveCallee(callIndex));
    if (declaration) return this.#readReturnedRouter(declaration.id, callIndex, resultIndex, entered, hops);

    const constructed = this.#findConstructedFramework(callIndex);
    if (constructed) return this.#readConstructedRouter(callIndex, constructed, entered, hops);
    return PREFIXING_METHODS.has(this.#project.calls[callIndex]?.methodName ?? "")
      ? this.#readGroup(callIndex, entered, hops)
      : [];
  }

  #skipChaining(router: GoValueId): GoValueId {
    let current = router;
    for (let value = this.#tracer.findValue(current); value?.kind === "call"; value = this.#tracer.findValue(current)) {
      const isChaining = CHAINING_METHODS.has(this.#project.calls[value.callIndex]?.methodName ?? "");
      const receiver = this.#tracer.findReceiver(value.callIndex);
      const isDeclared = findFunctionDeclaration(this.#resolver.resolveCallee(value.callIndex)) !== undefined;
      if (!isChaining || receiver === undefined || isDeclared) return current;
      current = receiver;
    }
    return current;
  }

  // `Group` without a path, or with a function first, keeps the prefix.
  #readGroup(callIndex: number, entered: EnteringCalls, hops: number): RouterOutcomes {
    const receiver = this.#tracer.findReceiver(callIndex);
    if (receiver === undefined) return [];
    const parents = this.#readRouter(receiver, entered, hops);
    const path = this.#tracer.findArgument(callIndex, 0);
    if (path !== undefined && !this.#isFunction(path)) return parents.flatMap((parent) => this.#appendPath(parent, path, hops));
    return parents.map((parent) => ({ ...parent, found: { ...parent.found, instance: undefined } }));
  }

  #appendPath(parent: Outcome<GoRouterPrefix>, path: GoValueId, hops: number): RouterOutcomes {
    const { framework } = parent.found;
    return this.#paths.read(path, parent.entered, hops).map(({ entered, found }) => ({
      entered,
      found: { ...combinePaths(parent.found, found, framework?.joinPath ?? concatenate), framework, instance: undefined },
    }));
  }

  #readReturnedRouter(
    functionId: string,
    callIndex: number,
    resultIndex: number,
    entered: EnteringCalls,
    hops: number,
  ): RouterOutcomes {
    const returned = this.#index.findReturnedValue(functionId, resultIndex);
    if (returned === undefined) return [];
    const inside = new Map(entered).set(functionId, callIndex);
    return this.#readRouter(returned, inside, hops)
      .map((outcome) => ({ ...outcome, entered: restoreEntries(outcome.entered, inside, entered) }));
  }

  // A router that is never mounted serves from the root.
  #readConstructedRouter(
    constructorCall: number,
    framework: GoRouterFramework,
    entered: EnteringCalls,
    hops: number,
  ): RouterOutcomes {
    const allMounts = this.#mounts.get(constructorCall) ?? [];
    const mounts = allMounts.filter(({ instance }) => isSameEntry(instance.entered, entered));
    if (mounts.length === 0) return [{ entered, found: { text: "", framework, instance: { constructorCall, entered } } }];

    const mounted = this.#tracer.budget.followOnce(`${constructorCall} ${describeEntries(entered)}`, () =>
      mounts.flatMap((mount) => this.#readMount(mount, entered, hops)));
    const unmounted = this.#listUnmountedEntries(constructorCall, mounts, entered)
      .map((unmountedEntry) => ({ entered: unmountedEntry, found: { text: "", framework } }));
    return [...mounted, ...unmounted];
  }

  #readMount(mount: Mount, entered: EnteringCalls, hops: number): RouterOutcomes {
    const parent = this.#tracer.findReceiver(mount.callIndex) ?? UNKNOWN_VALUE;
    const path = this.#tracer.findArgument(mount.callIndex, 0) ?? UNKNOWN_VALUE;
    const instanceEntry = new Map([...mount.instance.entered, ...entered]);
    return this.#readRouter(parent, mount.entered, hops)
      .flatMap((outcome) => this.#appendPath(outcome, path, hops))
      .map(({ found }) => ({ entered: instanceEntry, found }));
  }

  // Inside `func newRouter()`, the router stands for the one of each call, and some of those may not be mounted.
  #listUnmountedEntries(constructorCall: number, mounts: readonly Mount[], entered: EnteringCalls): readonly EnteringCalls[] {
    const functionId = this.#project.calls[constructorCall]?.ownerId ?? "";
    const mountedCalls = new Set(mounts.map(({ instance }) => instance.entered.get(functionId)));
    if (entered.has(functionId) || mountedCalls.has(undefined)) return [];
    return this.#index.listCallers(functionId)
      .filter((callIndex) => !mountedCalls.has(callIndex))
      .map((callIndex) => new Map(entered).set(functionId, callIndex));
  }

  // `router.Route("/users", func(r chi.Router) { … })` hands the group to its callback.
  #readCallbackRouter(parameter: GoParameterValue, entered: EnteringCalls, hops: number): RouterOutcomes {
    if (entered.has(parameter.owner)) return [];
    return this.#index.listUsesAsArgument(parameter.owner).flatMap(({ callIndex }) =>
      PREFIXING_METHODS.has(this.#project.calls[callIndex]?.methodName ?? "") ? this.#readGroup(callIndex, entered, hops) : []);
  }

  #findConstructedFramework(callIndex: number): GoRouterFramework | undefined {
    const receiver = this.#tracer.findReceiver(callIndex);
    const entity = receiver === undefined ? undefined : this.#resolver.resolve(receiver);
    const isExternal = entity?.kind === "package" && entity.target.kind === "external";
    return isExternal ? findRouterFramework(entity.target.path) : undefined;
  }

  #isFunction(valueId: GoValueId): boolean {
    return this.#resolver.typeOf(this.#resolver.resolve(valueId)).kind === "function";
  }

  #nameUnresolved(valueId: GoValueId, entered: EnteringCalls): RouterOutcomes {
    const framework = findFrameworkOfType(this.#resolver.typeOf(this.#resolver.resolve(valueId)));
    return [{ entered, found: { ...this.#tracer.nameUnresolved(valueId), framework } }];
  }
}

function canHoldRouter(type: GoType): boolean {
  const isHandler = type.kind === "external" && type.path === "net/http" && type.name === "Handler";
  return isHandler || findFrameworkOfType(type) !== undefined;
}

/** Whether two ways of entering functions can be one: each function they share was entered by the same call. */
function isSameEntry(left: EnteringCalls, right: EnteringCalls): boolean {
  return [...left].every(([functionId, callIndex]) => (right.get(functionId) ?? callIndex) === callIndex);
}

function concatenate(left: string, right: string): string {
  return `${left}${right}`;
}

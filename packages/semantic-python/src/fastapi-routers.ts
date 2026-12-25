import { isTestFile } from "@0xsarwagya/ontoly-core";
import {
  CALL_STEP,
  type PythonBinding,
  type PythonCall,
  type PythonCallArgument,
  type PythonClass,
  type PythonExpression,
  type PythonMethod,
  type PythonParameter,
  type PythonProject,
  type PythonReference,
  type PythonScope,
} from "@0xsarwagya/ontoly-python";
import { locationKey } from "./resolution";
import { analyzeTypes, type PythonTypeInference } from "./type-inference";

/** What stands before a router's paths; incomplete when a router above it is unknown or never reaches an app. */
export interface RouterPrefix {
  readonly prefix: string;
  readonly isComplete: boolean;
}

interface Router {
  readonly isApp: boolean;
  readonly prefix: string | undefined;
}

interface Mount {
  readonly parent: readonly PythonBinding[];
  readonly prefix: string | undefined;
}

// Routers that include each other twice at every level would otherwise multiply without end.
const MAX_PREFIXES = 64;
const MAX_MOUNT_DEPTH = 64;
const PREFIX_ATTRIBUTE = "prefix";
// Methods whose override may change the paths of a router subclass.
const PATH_METHODS = new Set([PREFIX_ATTRIBUTE, "add_api_route", "api_route", "include_router", "get", "post", "put", "delete", "patch"]);

const MOUNT_METHOD = "mount";
const APP_CLASS = "FastAPI";
const ROUTER_CLASS = "APIRouter";
const UNKNOWN_PREFIX: RouterPrefix = { prefix: "", isComplete: false };
const EMPTY_TEXT = /^(?:""|'')$/;

/** Joins the prefixes of `APIRouter(prefix=...)`, `include_router(..., prefix=...)` and `mount(...)`. */
export class FastApiRouters {
  private readonly types: PythonTypeInference;
  private readonly mounts: ReadonlyMap<string, readonly Mount[]>;
  private readonly forwardingClasses = new Map<string, boolean>();
  private readonly prefixes = new Map<string, readonly RouterPrefix[]>();

  constructor(private readonly project: PythonProject) {
    this.types = analyzeTypes(project).types;
    this.mounts = this.collectMounts();
  }

  isRouter(router: readonly PythonBinding[]): boolean {
    return this.describeRouter(router) !== undefined;
  }

  /** One entry for each place the router is mounted. */
  findPrefixes(router: readonly PythonBinding[], depth = 0): readonly RouterPrefix[] {
    const ownPrefix = this.describeRouter(router)?.prefix;
    const key = routerKey(router);
    if (ownPrefix === undefined || !key) return [UNKNOWN_PREFIX];
    const known = this.prefixes.get(key);
    if (known) return known;
    if (depth >= MAX_MOUNT_DEPTH) return [UNKNOWN_PREFIX];
    // A router that is mounted below itself has no certain prefix.
    this.prefixes.set(key, [UNKNOWN_PREFIX]);
    const prefixes = this.joinMounts(router, ownPrefix, depth);
    this.prefixes.set(key, prefixes);
    return prefixes;
  }

  private joinMounts(router: readonly PythonBinding[], ownPrefix: string, depth: number): readonly RouterPrefix[] {
    const mounts = this.mounts.get(routerKey(router) ?? "") ?? [];
    if (mounts.length === 0) return [{ prefix: ownPrefix, isComplete: this.describeRouter(router)?.isApp ?? false }];
    const prefixes = uniquePrefixes(mounts.flatMap((mount) => mount.prefix === undefined
      ? [{ prefix: ownPrefix, isComplete: false }]
      : this.findPrefixes(mount.parent, depth + 1).map((parent) =>
        ({ prefix: `${parent.prefix}${mount.prefix}${ownPrefix}`, isComplete: parent.isComplete }))));
    return prefixes.length > MAX_PREFIXES ? [{ prefix: ownPrefix, isComplete: false }] : prefixes;
  }

  // A test that mounts a router on an app of its own does not move the application's routes.
  private collectMounts(): ReadonlyMap<string, readonly Mount[]> {
    const mounts = new Map<string, Mount[]>();
    for (const call of this.project.calls) {
      const scope = this.types.contextOf(call.scopeId ?? "")?.scope;
      const mounted = scope && readMountedRouter(call);
      const [child] = mounted ? this.types.resolveVariable(mounted.router, scope) : [];
      if (!mounted || !child || (isTestFile(call.file) && !isTestFile(this.types.scopeOf(child).file))) continue;
      const key = locationKey(child.scopeId, child.name);
      const text = mounted.prefix ? this.types.resolveText(mounted.prefix.value, scope) : "";
      // Starlette drops the slashes that end a mount path.
      const prefix = call.methodName === MOUNT_METHOD ? text?.replace(/\/+$/, "") : text;
      const hasUnknownArguments = !mounted.prefix && hasUnpackedArguments(call.arguments);
      mounts.set(key, [...mounts.get(key) ?? [], {
        parent: this.types.resolveVariable(mounted.parent, scope),
        prefix: hasUnknownArguments ? undefined : prefix,
      }]);
    }
    return mounts;
  }

  // A router assigned more than once, or bound to anything but a constructor call, has no certain prefix.
  private describeRouter(router: readonly PythonBinding[]): Router | undefined {
    const [binding] = router;
    if (!binding) return undefined;
    const scope = this.types.scopeOf(binding);
    const constructed = router.map((item) => this.describeConstructor(item, scope)).find((item) => item !== undefined);
    const isPrefixCertain = router.length === 1 && !this.types.isMemberReassigned(router, PREFIX_ATTRIBUTE);
    if (constructed) return isPrefixCertain ? constructed : { isApp: false, prefix: undefined };
    const annotatedClass = binding.annotation?.split(".").at(-1);
    if (annotatedClass === APP_CLASS) return { isApp: true, prefix: "" };
    return annotatedClass === ROUTER_CLASS ? { isApp: false, prefix: undefined } : undefined;
  }

  private describeConstructor(binding: PythonBinding, scope: PythonScope): Router | undefined {
    const callee = readCallee(binding.value);
    if (!callee || binding.isParameter) return undefined;
    const cls = this.types.evaluateClass(callee, scope);
    const baseName = this.findRouterClass(callee, scope);
    if (!baseName) return this.isRouterFactory(callee, scope) ? { isApp: false, prefix: undefined } : undefined;
    const callArguments = binding.callArguments ?? [];
    return { isApp: baseName === APP_CLASS, prefix: this.readConstructorPrefix(callArguments, scope, cls) };
  }

  private findRouterClass(callee: PythonReference, scope: PythonScope): string | undefined {
    const cls = this.types.evaluateClass(callee, scope);
    const baseName = cls ? this.findFrameworkBase(cls) : callee.path.at(-1) ?? callee.root;
    return baseName === APP_CLASS || baseName === ROUTER_CLASS ? baseName : undefined;
  }

  // `def make_router(): return APIRouter(...)`, also through a local variable.
  private isRouterFactory(callee: PythonReference, scope: PythonScope): boolean {
    const factory = this.types.evaluateCallable(callee, scope);
    const factoryScope = this.types.contextOf(factory?.scopeId ?? "")?.scope;
    if (!factory || !factoryScope) return false;
    return (factory.returnValues ?? []).some((returned) => {
      const [reference] = returned ?? [];
      const isVariable = typeof reference === "object" && reference.path.length === 0;
      const values = isVariable ? this.types.resolveVariable(reference, factoryScope).map((item) => item.value) : [returned];
      return values.some((value) => {
        const constructor = readCallee(value);
        return constructor !== undefined && this.findRouterClass(constructor, factoryScope) !== undefined;
      });
    });
  }

  private readConstructorPrefix(
    callArguments: readonly PythonCallArgument[],
    scope: PythonScope,
    cls: PythonClass | undefined,
  ): string | undefined {
    const prefix = callArguments.find((argument) => argument.keyword === "prefix");
    const hasPositional = callArguments.some((argument) => argument.keyword === undefined);
    if (cls && (hasPositional || !this.forwardsPrefix(cls))) return undefined;
    if (!prefix) return hasUnpackedArguments(callArguments) ? undefined : "";
    return this.types.resolveText(prefix.value, scope);
  }

  private findFrameworkBase(cls: PythonClass): string | undefined {
    return this.types.repositoryAncestors(cls)
      .flatMap((ancestor) => ancestor.bases)
      .map((base) => base.split(".").at(-1))
      .find((base) => base === APP_CLASS || base === ROUTER_CLASS);
  }

  // `def __init__(self, prefix="", **kwargs): super().__init__(prefix=prefix, **kwargs)` keeps the caller's prefix.
  private forwardsPrefix(cls: PythonClass): boolean {
    const known = this.forwardingClasses.get(cls.id);
    if (known !== undefined) return known;
    const isForwarded = this.areInitsForwarding(cls);
    this.forwardingClasses.set(cls.id, isForwarded);
    return isForwarded;
  }

  private areInitsForwarding(cls: PythonClass): boolean {
    return this.types.repositoryAncestors(cls).every((ancestor) => {
      const methods = this.project.methods.filter((method) => method.classId === ancestor.id);
      const scopeIds = new Set(methods.map((method) => method.scopeId));
      const setsPrefix = this.project.mutations.some(({ scopeId, target }) =>
        scopeIds.has(scopeId) && target.root === "self" && target.path[0] === PREFIX_ATTRIBUTE);
      if (setsPrefix || methods.some((method) => PATH_METHODS.has(method.methodName))) return false;
      const init = methods.find((method) => method.methodName === "__init__");
      return !init || this.initForwardsPrefix(init);
    });
  }

  private initForwardsPrefix(init: PythonMethod): boolean {
    const calls = this.project.calls.filter((call) => call.ownerId === init.id);
    const [superCall, ...others] = calls.filter((call) => call.calleeName === "super().__init__");
    const parameter = init.parameters.find((item) => item.name === PREFIX_ATTRIBUTE);
    const options = init.parameters.find((item) => item.kind === "double_star");
    if (!superCall || others.length > 0 || this.isChangedIn(init, parameter) || this.isChangedIn(init, options)) return false;
    const forwarded = superCall.arguments?.find((argument) => argument.keyword === PREFIX_ATTRIBUTE);
    if (!parameter) return !forwarded && hasUnpackedArguments(superCall.arguments);
    const [value, ...rest] = forwarded?.value ?? [];
    const isSameName = typeof value === "object" && value.root === PREFIX_ATTRIBUTE && value.path.length === 0;
    return isSameName && rest.length === 0 && EMPTY_TEXT.test(parameter.defaultValue ?? '""');
  }

  // Reassigned, written to (`kwargs["prefix"] = ...`) or changed through a method (`kwargs.update(...)`).
  private isChangedIn(method: PythonMethod, parameter: PythonParameter | undefined): boolean {
    const { name } = parameter ?? {};
    const { bindings, mutations, calls } = this.project;
    const bindingCount = bindings.filter((item) => item.scopeId === method.scopeId && item.name === name).length;
    return bindingCount > 1
      || mutations.some((item) => item.scopeId === method.scopeId && item.target.root === name)
      || calls.some((call) => call.ownerId === method.id && call.reference?.root === name && call.methodName !== undefined);
  }
}

/** The called name of an expression that is one call, such as `APIRouter` in `APIRouter(...)`. */
export function readCallee(expression: PythonExpression | undefined): PythonReference | undefined {
  const [value] = expression ?? [];
  if (typeof value !== "object" || expression?.length !== 1 || value.path.at(-1) !== CALL_STEP) return undefined;
  return { root: value.root, path: value.path.slice(0, -1) };
}

interface MountedRouter {
  readonly parent: PythonReference;
  readonly router: PythonReference;
  readonly prefix: PythonCallArgument | undefined;
}

// `app.include_router(router, prefix="/users")` or `app.mount("/users", users_app)`.
function readMountedRouter(call: PythonCall): MountedRouter | undefined {
  const isMount = call.methodName === MOUNT_METHOD;
  if (!call.reference || (call.methodName !== "include_router" && !isMount)) return undefined;
  const positional = (call.arguments ?? []).filter((argument) => argument.keyword === undefined);
  const findArgument = (keyword: string, index?: number): PythonCallArgument | undefined =>
    call.arguments?.find((argument) => argument.keyword === keyword)
      ?? (index === undefined ? undefined : positional[index]);
  const [router, ...rest] = (isMount ? findArgument("app", 1) : findArgument("router", 0))?.value ?? [];
  if (typeof router !== "object" || rest.length > 0) return undefined;
  const parent = { root: call.reference.root, path: call.reference.path.slice(0, -1) };
  return { parent, router, prefix: isMount ? findArgument("path", 0) : findArgument("prefix") };
}

function hasUnpackedArguments(callArguments: readonly PythonCallArgument[] | undefined): boolean {
  return callArguments?.some((argument) => argument.isUnpacked) ?? false;
}

function routerKey([binding]: readonly PythonBinding[]): string | undefined {
  return binding && locationKey(binding.scopeId, binding.name);
}

function uniquePrefixes(prefixes: readonly RouterPrefix[]): readonly RouterPrefix[] {
  return [...new Map(prefixes.map((item) => [`${item.isComplete}${item.prefix}`, item])).values()];
}

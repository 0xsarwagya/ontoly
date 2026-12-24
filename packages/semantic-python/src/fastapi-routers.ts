import { isTestFile } from "@0xsarwagya/ontoly-core";
import {
  CALL_STEP,
  type PythonBinding,
  type PythonCall,
  type PythonCallArgument,
  type PythonClass,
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

const APP_CLASS = "FastAPI";
const ROUTER_CLASS = "APIRouter";
const EMPTY_TEXT = /^(?:""|'')$/;

/** Joins the prefixes of `APIRouter(prefix=...)`, `include_router(..., prefix=...)` and `mount(...)`. */
export class FastApiRouters {
  private readonly types: PythonTypeInference;
  private readonly mounts: ReadonlyMap<string, readonly Mount[]>;

  constructor(private readonly project: PythonProject) {
    this.types = analyzeTypes(project).types;
    this.mounts = this.collectMounts();
  }

  isRouter(router: readonly PythonBinding[]): boolean {
    return this.describeRouter(router) !== undefined;
  }

  /** One entry for each place the router is mounted. */
  findPrefixes(router: readonly PythonBinding[], visited: readonly string[] = []): readonly RouterPrefix[] {
    const described = this.describeRouter(router);
    const key = routerKey(router);
    if (described?.prefix === undefined || !key || visited.includes(key)) return [{ prefix: "", isComplete: false }];
    const ownPrefix = described.prefix;
    const mounts = this.mounts.get(key) ?? [];
    if (mounts.length === 0) return [{ prefix: ownPrefix, isComplete: described.isApp }];
    const prefixes = mounts.flatMap((mount) => mount.prefix === undefined
      ? [{ prefix: ownPrefix, isComplete: false }]
      : this.findPrefixes(mount.parent, [...visited, key]).map((parent) =>
        ({ prefix: `${parent.prefix}${mount.prefix}${ownPrefix}`, isComplete: parent.isComplete })));
    const complete = prefixes.filter((prefix) => prefix.isComplete);
    return uniquePrefixes(complete.length > 0 ? complete : prefixes);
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
      const prefix = mounted.prefix ? this.types.resolveText(mounted.prefix.value, scope) : "";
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
    if (constructed) return router.length === 1 ? constructed : { isApp: false, prefix: undefined };
    const annotatedClass = binding.annotation?.split(".").at(-1);
    if (annotatedClass === APP_CLASS) return { isApp: true, prefix: "" };
    return annotatedClass === ROUTER_CLASS ? { isApp: false, prefix: undefined } : undefined;
  }

  private describeConstructor(binding: PythonBinding, scope: PythonScope): Router | undefined {
    const [value] = binding.value ?? [];
    if (typeof value !== "object" || binding.value?.length !== 1 || value.path.at(-1) !== CALL_STEP) return undefined;
    const callee = { root: value.root, path: value.path.slice(0, -1) };
    const cls = this.types.evaluateClass(callee, scope);
    const baseName = cls ? this.findFrameworkBase(cls) : callee.path.at(-1) ?? callee.root;
    if (baseName !== APP_CLASS && baseName !== ROUTER_CLASS) return undefined;
    const callArguments = binding.callArguments ?? [];
    return { isApp: baseName === APP_CLASS, prefix: this.readConstructorPrefix(callArguments, scope, cls) };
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
    return this.types.repositoryAncestors(cls).every((ancestor) => {
      const init = this.project.methods.find((method) =>
        method.classId === ancestor.id && method.methodName === "__init__");
      if (!init) return true;
      const superCalls = this.project.calls.filter((call) =>
        call.ownerId === init.id && call.calleeName === "super().__init__");
      const parameter = init.parameters.find((item) => item.name === "prefix");
      const forwarded = superCalls[0]?.arguments?.find((argument) => argument.keyword === "prefix");
      if (superCalls.length !== 1) return false;
      if (!parameter) return !forwarded && hasUnpackedArguments(superCalls[0]?.arguments);
      const [value] = forwarded?.value ?? [];
      const isSameName = typeof value === "object" && value.root === "prefix" && value.path.length === 0;
      return isSameName && forwarded?.value?.length === 1 && EMPTY_TEXT.test(parameter.defaultValue ?? '""');
    });
  }
}

interface MountedRouter {
  readonly parent: PythonReference;
  readonly router: PythonReference;
  readonly prefix: PythonCallArgument | undefined;
}

// `app.include_router(router, prefix="/users")` or `app.mount("/users", users_app)`.
function readMountedRouter(call: PythonCall): MountedRouter | undefined {
  const isMount = call.methodName === "mount";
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

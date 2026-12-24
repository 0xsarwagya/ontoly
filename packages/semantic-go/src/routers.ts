import {
  NIL_VALUE,
  UNKNOWN_VALUE,
  type GoProject,
  type GoValue,
  type GoValueId,
} from "@0xsarwagya/ontoly-go";
import { isTestFile } from "./packages";
import type { GoEntity, GoResolver } from "./resolution";
import {
  combinePaths,
  findRouterFramework,
  type GoPathText,
  type GoRouterFramework,
  type PathJoiner,
} from "./router-paths";

const MAX_VALUE_HOPS = 64;
const PREFIXING_METHODS = new Set(["Group", "Route"]);
/** Methods that return the router they are called on, or one with the same prefix. */
const CHAINING_METHODS = new Set([
  "With", "Use", "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "Get", "Post", "Put", "Delete", "Patch",
]);
const MOUNTING_METHODS = new Set(["Mount", "Use"]);

/** The call through which each function on the way was entered; a function may be entered from several places. */
type EnteringCalls = ReadonlyMap<string, number>;

interface Outcome<T> {
  readonly entered: EnteringCalls;
  readonly found: T;
}

export interface GoRouterPrefix extends GoPathText {
  /** Known when the router was traced to a value of that framework. */
  readonly framework?: GoRouterFramework | undefined;
}

export interface GoRegisteredRoute {
  readonly prefix: GoRouterPrefix;
  readonly path: GoPathText;
}

interface ArgumentUse {
  readonly callIndex: number;
  readonly position: number;
}

type ParameterValue = Extract<GoValue, { kind: "parameter" }>;

/** Follows routers through variables, fields, groups, mounts and function calls to the prefixes they serve under. */
export class GoRouterTracer {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;
  readonly #callsByFunction = new Map<string, number[]>();
  /** Where a function or function literal is passed as an argument. */
  readonly #usesByFunction = new Map<string, ArgumentUse[]>();
  readonly #fieldValues = new Map<string, GoValueId[]>();
  readonly #packageValues = new Map<string, GoValueId[]>();
  readonly #returnedValues = new Map<string, (readonly GoValueId[])[]>();
  /** Mount calls by the constructor call that made the mounted router. */
  readonly #mountsByConstructor = new Map<number, number[]>();
  /** Parameters and mounted routers being followed, so a recursive one is not followed again. */
  readonly #followed = new Set<string | number>();

  constructor(project: GoProject, resolver: GoResolver) {
    this.#project = project;
    this.#resolver = resolver;
    this.#indexCalls();
    this.#indexStoredValues();
    for (const { owner, values } of project.flow.returns) append(this.#returnedValues, owner, values);
    project.calls.forEach((call, callIndex) => {
      if (call.methodName && MOUNTING_METHODS.has(call.methodName)) this.#indexMount(callIndex);
    });
  }

  /** Every prefix and path a call such as `group.GET("/users", list)` registers. */
  listRoutes(callIndex: number): readonly GoRegisteredRoute[] {
    const router = this.#findReceiver(callIndex);
    const path = this.#project.flow.calls[callIndex]?.arguments[0];
    if (router === undefined || path === undefined) return [];
    return this.#readRouter(router, new Map(), 0).flatMap(({ entered, found: prefix }) => {
      // Anything may have a method named `Get`; only a known router is worth following its path to every caller.
      if (!prefix.framework && this.#project.flow.values[path]?.kind !== "text") return [];
      return this.#readText(path, entered, 0).map((outcome) => ({ prefix, path: outcome.found }));
    });
  }

  #indexCalls(): void {
    this.#project.flow.calls.forEach((call, callIndex) => {
      const functionId = findFunctionId(this.#resolver.resolveCallee(callIndex));
      if (functionId) append(this.#callsByFunction, functionId, callIndex);
      call.arguments.forEach((argument, position) => {
        const value = this.#project.flow.values[argument];
        const passedId = value?.kind === "function" ? value.owner : findFunctionId(this.#resolver.resolve(argument));
        if (passedId) append(this.#usesByFunction, passedId, { callIndex, position });
      });
    });
  }

  #indexStoredValues(): void {
    const { packageValues, assignments, fieldValues } = this.#project.flow;
    for (const { file, name, value } of packageValues) {
      const packageId = this.#resolver.findPackageId(file);
      if (packageId) append(this.#packageValues, `${packageId}\0${name}`, value);
    }
    for (const { target, value } of assignments) {
      const entity = this.#resolver.resolve(target);
      if (entity.kind === "field" && entity.structId) append(this.#fieldValues, `${entity.structId}\0${entity.name}`, value);
      if (entity.kind === "packageValue") append(this.#packageValues, `${entity.package.id}\0${entity.name}`, value);
    }
    for (const { structType, field, value } of fieldValues) {
      const structId = this.#resolver.findStructId(structType);
      if (structId) append(this.#fieldValues, `${structId}\0${field}`, value);
    }
  }

  #indexMount(callIndex: number): void {
    const mounted = this.#project.flow.calls[callIndex]?.arguments[1];
    const constructorCall = mounted === undefined ? undefined : this.#findConstructorCall(mounted, 0);
    if (constructorCall !== undefined) append(this.#mountsByConstructor, constructorCall, callIndex);
  }

  #findConstructorCall(valueId: GoValueId, hops: number): number | undefined {
    const value = this.#project.flow.values[valueId];
    if (hops > MAX_VALUE_HOPS || !value) return undefined;
    if (value.kind !== "call") {
      const stored = this.#findStoredValue(valueId);
      return stored === undefined ? undefined : this.#findConstructorCall(stored, hops + 1);
    }
    if (this.#findConstructedFramework(value.callIndex)) return value.callIndex;
    const functionId = findFunctionId(this.#resolver.resolveCallee(value.callIndex));
    const returned = functionId ? this.#findReturnedValue(functionId, 0) : undefined;
    return returned === undefined ? undefined : this.#findConstructorCall(returned, hops + 1);
  }

  #readRouter(valueId: GoValueId, entered: EnteringCalls, hops: number): readonly Outcome<GoRouterPrefix>[] {
    const unresolved = this.#describeRouter(valueId);
    if (hops > MAX_VALUE_HOPS || unresolved.unresolvedPrefix === undefined) return [{ entered, found: unresolved }];

    const value = this.#project.flow.values[valueId];
    if (value?.kind === "call") return this.#readRouterCall(value.callIndex, 0, entered, hops) ?? [{ entered, found: unresolved }];
    if (value?.kind === "parameter") {
      if (!unresolved.framework) return [{ entered, found: unresolved }];
      const outcomes = [
        ...this.#readCallbackRouter(value, entered, hops),
        ...this.#readArguments(value, entered, (argument, caller) => this.#readRouter(argument, caller, hops + 1)),
      ];
      return outcomes.length > 0 ? outcomes : [{ entered, found: unresolved }];
    }
    if (value?.kind === "result" && this.#project.flow.values[value.operand]?.kind === "call") {
      const operand = this.#project.flow.values[value.operand] as Extract<GoValue, { kind: "call" }>;
      return this.#readRouterCall(operand.callIndex, value.index, entered, hops) ?? [{ entered, found: unresolved }];
    }
    const stored = this.#findStoredValue(valueId);
    return stored === undefined ? [{ entered, found: unresolved }] : this.#readRouter(stored, entered, hops + 1);
  }

  #readRouterCall(
    callIndex: number,
    resultIndex: number,
    entered: EnteringCalls,
    hops: number,
  ): readonly Outcome<GoRouterPrefix>[] | undefined {
    const functionId = findFunctionId(this.#resolver.resolveCallee(callIndex));
    if (functionId) return this.#readReturnedRouter(functionId, callIndex, resultIndex, entered, hops);

    const constructed = this.#findConstructedFramework(callIndex);
    if (constructed) return this.#readConstructedRouter(callIndex, constructed, entered, hops);

    const methodName = this.#project.calls[callIndex]?.methodName ?? "";
    const receiver = this.#findReceiver(callIndex);
    if (receiver === undefined) return undefined;
    if (PREFIXING_METHODS.has(methodName)) return this.#readGroup(callIndex, receiver, entered, hops);
    return CHAINING_METHODS.has(methodName) ? this.#readRouter(receiver, entered, hops + 1) : undefined;
  }

  // `Group` without a path, or with a function first, keeps the prefix.
  #readGroup(
    callIndex: number,
    receiver: GoValueId,
    entered: EnteringCalls,
    hops: number,
  ): readonly Outcome<GoRouterPrefix>[] {
    const parents = this.#readRouter(receiver, entered, hops + 1);
    const path = this.#project.flow.calls[callIndex]?.arguments[0];
    if (path === undefined || this.#isFunction(path)) return parents;
    return parents.flatMap((parent) => this.#appendPath(parent, path, hops));
  }

  #appendPath(parent: Outcome<GoRouterPrefix>, path: GoValueId, hops: number): readonly Outcome<GoRouterPrefix>[] {
    const { framework } = parent.found;
    return this.#readText(path, parent.entered, hops + 1).map(({ entered, found }) => ({
      entered,
      found: { ...combinePaths(parent.found, found, framework?.joinPath ?? concatenate), framework },
    }));
  }

  #readReturnedRouter(
    functionId: string,
    callIndex: number,
    resultIndex: number,
    entered: EnteringCalls,
    hops: number,
  ): readonly Outcome<GoRouterPrefix>[] | undefined {
    const returned = this.#findReturnedValue(functionId, resultIndex);
    if (returned === undefined) return undefined;
    const inside = new Map(entered).set(functionId, callIndex);
    return this.#readRouter(returned, inside, hops + 1)
      .map((outcome) => ({ ...outcome, entered: restoreEntry(outcome.entered, functionId, entered.get(functionId)) }));
  }

  // A router that is never mounted serves from the root.
  #readConstructedRouter(
    callIndex: number,
    framework: GoRouterFramework,
    entered: EnteringCalls,
    hops: number,
  ): readonly Outcome<GoRouterPrefix>[] {
    const mounts = this.#mountsByConstructor.get(callIndex) ?? [];
    if (mounts.length === 0) return [{ entered, found: { text: "", framework } }];
    return this.#followOnce(callIndex, () => mounts.flatMap((mountCall) => {
      const parent = this.#findReceiver(mountCall) ?? UNKNOWN_VALUE;
      const path = this.#project.flow.calls[mountCall]?.arguments[0] ?? UNKNOWN_VALUE;
      return this.#readRouter(parent, new Map(), hops + 1)
        .flatMap((outcome) => this.#appendPath(outcome, path, hops))
        .map(({ found }) => ({ entered, found }));
    }));
  }

  #followOnce<T>(key: string | number, read: () => readonly T[]): readonly T[] {
    if (this.#followed.has(key)) return [];
    this.#followed.add(key);
    try {
      return read();
    } finally {
      this.#followed.delete(key);
    }
  }

  // `router.Route("/users", func(r chi.Router) { … })` hands the group to its callback.
  #readCallbackRouter(parameter: ParameterValue, entered: EnteringCalls, hops: number): readonly Outcome<GoRouterPrefix>[] {
    if (entered.has(parameter.owner)) return [];
    return this.#listUses(this.#usesByFunction.get(parameter.owner) ?? [], parameter.owner).flatMap(({ callIndex }) => {
      const receiver = this.#findReceiver(callIndex);
      const isGroup = PREFIXING_METHODS.has(this.#project.calls[callIndex]?.methodName ?? "");
      return isGroup && receiver !== undefined ? this.#readGroup(callIndex, receiver, entered, hops) : [];
    });
  }

  /** Reads the argument each caller passes for a parameter, keeping one caller for all parameters of a function. */
  #readArguments<T>(
    parameter: ParameterValue,
    entered: EnteringCalls,
    read: (argument: GoValueId, entered: EnteringCalls) => readonly Outcome<T>[],
  ): readonly Outcome<T>[] {
    const enteringCall = entered.get(parameter.owner);
    const callIndexes = enteringCall === undefined
      ? this.#listUses((this.#callsByFunction.get(parameter.owner) ?? []).map((callIndex) => ({ callIndex })), parameter.owner)
        .map(({ callIndex }) => callIndex)
      : [enteringCall];
    const readCallers = () => callIndexes.flatMap((callIndex) => {
      const argument = this.#project.flow.calls[callIndex]?.arguments[parameter.index] ?? UNKNOWN_VALUE;
      return read(argument, restoreEntry(entered, parameter.owner, undefined))
        .map((outcome) => ({ ...outcome, entered: restoreEntry(outcome.entered, parameter.owner, callIndex) }));
    });
    return enteringCall === undefined
      ? this.#followOnce(`${parameter.owner}:${parameter.index}`, readCallers)
      : readCallers();
  }

  // Tests mount production routes under prefixes of their own.
  #listUses<T extends { readonly callIndex: number }>(uses: readonly T[], owner: string): readonly T[] {
    const isInTest = (callIndex: number) => isTestFile(this.#project.calls[callIndex]?.file ?? "");
    const isTestOwner = owner.includes("_test.go:");
    return isTestOwner ? uses : uses.filter(({ callIndex }) => !isInTest(callIndex));
  }

  #readText(valueId: GoValueId, entered: EnteringCalls, hops: number): readonly Outcome<GoPathText>[] {
    const unresolved = [{ entered, found: { text: "", unresolvedPrefix: `{${this.#describe(valueId, 0)}}` } }];
    const value = this.#project.flow.values[valueId];
    if (hops > MAX_VALUE_HOPS || !value) return unresolved;
    if (value.kind === "text") return [{ entered, found: { text: value.text } }];
    if (value.kind === "concatenation") {
      return this.#readText(value.left, entered, hops + 1).flatMap((left) =>
        this.#readText(value.right, left.entered, hops + 1).map((right) => ({
          entered: right.entered,
          found: combinePaths(left.found, right.found, concatenate),
        })));
    }
    if (value.kind === "parameter") {
      const outcomes = this.#readArguments(value, entered, (argument, caller) => this.#readText(argument, caller, hops + 1));
      return outcomes.length > 0 ? outcomes : unresolved;
    }
    const stored = this.#findStoredValue(valueId);
    return stored === undefined ? unresolved : this.#readText(stored, entered, hops + 1);
  }

  /** The one value a variable, constant or field ever gets; undefined when it gets several or none. */
  #findStoredValue(valueId: GoValueId): GoValueId | undefined {
    const value = this.#project.flow.values[valueId];
    if (value?.kind === "variable") return findOnly(value.assigned);
    if (value?.kind !== "name" && value?.kind !== "selection") return undefined;
    const entity = this.#resolver.resolve(valueId);
    if (entity.kind === "packageValue") return findOnly(this.#packageValues.get(`${entity.package.id}\0${entity.name}`) ?? []);
    if (entity.kind !== "field" || !entity.structId) return undefined;
    return findOnly(this.#fieldValues.get(`${entity.structId}\0${entity.name}`) ?? []);
  }

  #findReturnedValue(functionId: string, resultIndex: number): GoValueId | undefined {
    const returned = (this.#returnedValues.get(functionId) ?? []).map((values) => values[resultIndex] ?? UNKNOWN_VALUE);
    return findOnly([...new Set(returned)].filter((value) => value !== NIL_VALUE));
  }

  #findConstructedFramework(callIndex: number): GoRouterFramework | undefined {
    const receiver = this.#findReceiver(callIndex);
    const entity = receiver === undefined ? undefined : this.#resolver.resolve(receiver);
    const isExternal = entity?.kind === "package" && entity.target.kind === "external";
    return isExternal ? findRouterFramework(entity.target.path) : undefined;
  }

  #findReceiver(callIndex: number): GoValueId | undefined {
    const callee = this.#project.flow.values[this.#project.flow.calls[callIndex]?.callee ?? UNKNOWN_VALUE];
    return callee?.kind === "selection" ? callee.operand : undefined;
  }

  #isFunction(valueId: GoValueId): boolean {
    return this.#resolver.typeOf(this.#resolver.resolve(valueId)).kind === "function";
  }

  #describeRouter(valueId: GoValueId): GoRouterPrefix {
    const type = this.#resolver.typeOf(this.#resolver.resolve(valueId));
    const framework = type.kind === "external" ? findRouterFramework(type.path) : undefined;
    const isRoot = type.kind === "external" && (framework?.rootTypes.has(type.name) ?? false);
    return { text: "", framework, unresolvedPrefix: isRoot ? undefined : `{${this.#describe(valueId, 0)}}` };
  }

  #describe(valueId: GoValueId, hops: number): string {
    const value = this.#project.flow.values[valueId];
    if (hops > MAX_VALUE_HOPS || !value) return "…";
    switch (value.kind) {
      case "name":
      case "variable":
      case "parameter":
        return value.name;
      case "selection":
        return `${this.#describe(value.operand, hops + 1)}.${value.name}`;
      case "call":
        return `${this.#project.calls[value.callIndex]?.calleeName ?? "…"}()`;
      case "result":
      case "element":
        return this.#describe(value.operand, hops + 1);
      default:
        return "…";
    }
  }
}

export function findFunctionId(entity: GoEntity): string | undefined {
  return entity.kind === "function" || entity.kind === "method" ? entity.declaration.id : undefined;
}

function concatenate(left: string, right: string): string {
  return `${left}${right}`;
}

function findOnly<T>(candidates: readonly T[]): T | undefined {
  return candidates.length === 1 ? candidates[0] : undefined;
}

function restoreEntry(entered: EnteringCalls, functionId: string, callIndex: number | undefined): EnteringCalls {
  if (entered.get(functionId) === callIndex) return entered;
  const restored = new Map(entered);
  if (callIndex === undefined) restored.delete(functionId);
  else restored.set(functionId, callIndex);
  return restored;
}

function append<K, V>(lists: Map<K, V[]>, key: K, entry: V): void {
  const list = lists.get(key);
  if (list) list.push(entry);
  else lists.set(key, [entry]);
}

import type { GoMethod, GoProject, GoValueId } from "@0xsarwagya/ontoly-go";
import type { GoResolver, GoType } from "./resolution";
import { findRouterFramework, type GoRouterFramework } from "./router-paths";
import { append, findParameter } from "./value-index";

interface HeldType {
  readonly type: GoType;
  readonly holder?: HeldType;
}

/**
 * Methods such as `func (s *Server) GET(path string, handler gin.HandlerFunc)` on types that hold a router. Their calls
 * are the routes, whatever the body does with the path.
 */
export class GoRouterWrappers {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;
  readonly #methodsById: ReadonlyMap<string, GoMethod>;
  readonly #callsByOwner = new Map<string, number[]>();
  /** Holds undefined for a type without a router. */
  readonly #frameworksByType = new Map<string, GoRouterFramework | undefined>();

  constructor(project: GoProject, resolver: GoResolver) {
    this.#project = project;
    this.#resolver = resolver;
    this.#methodsById = new Map(project.methods.map((method) => [method.id, method]));
    project.calls.forEach(({ ownerId }, callIndex) => append(this.#callsByOwner, ownerId, callIndex));
  }

  /** The framework whose router a repository type holds, directly, in a list or map, or through another struct. */
  findHeldFramework(type: GoType): GoRouterFramework | undefined {
    const visited = new Set<string>();
    const pending: HeldType[] = [{ type }];
    for (let next = pending.pop(); next; next = pending.pop()) {
      const typeKey = toTypeKey(next.type);
      const framework = findFrameworkOfType(next.type) ?? this.#frameworksByType.get(typeKey ?? "");
      if (framework) return this.#rememberHolders(next, framework);
      // Only a named type can hold itself.
      if (typeKey && (visited.has(typeKey) || this.#frameworksByType.has(typeKey))) continue;
      if (typeKey) visited.add(typeKey);
      const holder = next;
      pending.push(...this.#listHeldTypes(next.type).map((held) => ({ type: held, holder })));
    }
    // Everything these types hold was visited, so none of them holds a router.
    for (const typeKey of visited) this.#frameworksByType.set(typeKey, undefined);
    return undefined;
  }

  #rememberHolders(found: HeldType, framework: GoRouterFramework): GoRouterFramework {
    for (let held: HeldType | undefined = found; held; held = held.holder) {
      const typeKey = toTypeKey(held.type);
      if (typeKey) this.#frameworksByType.set(typeKey, framework);
    }
    return framework;
  }

  #listHeldTypes(type: GoType): readonly GoType[] {
    const element = this.#resolver.findElementType(type);
    const struct = this.#resolver.findStruct(type);
    const fieldTypes = struct?.fields.map((field) => this.#resolver.resolveType({ ...struct.scope, text: field.type }));
    return [...(element ? [element] : []), ...(fieldTypes ?? [])];
  }

  /** Whether a wrapper makes this registration for its callers. One with a path of its own is a route. */
  isBodyOfWrapper(callIndex: number, path: GoValueId): boolean {
    const method = this.#methodsById.get(this.#project.calls[callIndex]?.ownerId ?? "");
    if (!method || method.parameters.length < 2 || this.#project.flow.values[path]?.kind === "text") return false;
    const receiver = this.#resolver.resolveType({ text: method.receiverType, file: method.file, localTypes: [] });
    return this.findHeldFramework(receiver)?.routeMethods.has(method.name.split(".").at(-1) ?? "") ?? false;
  }

  /** The calls to which a wrapper passes its first parameter, the path, as it is. */
  listPassingCalls(methodId: string): readonly number[] {
    return (this.#callsByOwner.get(methodId) ?? []).filter((callIndex) =>
      this.#project.flow.calls[callIndex]?.arguments.some((argument) => {
        const parameter = findParameter(this.#project, argument);
        return parameter?.owner === methodId && parameter.index === 0;
      }));
  }
}

function toTypeKey(type: GoType): string | undefined {
  return type.kind === "named" ? `${type.package.id}\0${type.name}` : undefined;
}

export function findFrameworkOfType(type: GoType): GoRouterFramework | undefined {
  const framework = type.kind === "external" ? findRouterFramework(type.path) : undefined;
  return type.kind === "external" && framework?.routerTypes.has(type.name) ? framework : undefined;
}

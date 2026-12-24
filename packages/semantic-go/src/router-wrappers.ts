import type { GoMethod, GoProject, GoValueId } from "@0xsarwagya/ontoly-go";
import type { GoResolver, GoType } from "./resolution";
import { findRouterFramework, type GoRouterFramework } from "./router-paths";
import { append, findParameter } from "./value-index";

/**
 * Methods such as `func (s *Server) GET(path string, handler gin.HandlerFunc)` on types that hold a router. Their calls
 * are the routes, whatever the body does with the path.
 */
export class GoRouterWrappers {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;
  readonly #methodsById: ReadonlyMap<string, GoMethod>;
  readonly #callsByOwner = new Map<string, number[]>();

  constructor(project: GoProject, resolver: GoResolver) {
    this.#project = project;
    this.#resolver = resolver;
    this.#methodsById = new Map(project.methods.map((method) => [method.id, method]));
    project.calls.forEach(({ ownerId }, callIndex) => append(this.#callsByOwner, ownerId, callIndex));
  }

  /** The framework whose router a repository type holds, directly, in a list or map, or through another struct. */
  findHeldFramework(type: GoType): GoRouterFramework | undefined {
    const visited = new Set<string>();
    const pending = [type];
    for (let next = pending.pop(); next; next = pending.pop()) {
      const framework = findFrameworkOfType(next);
      if (framework) return framework;
      // Only a named type can hold itself.
      const typeKey = next.kind === "named" ? `${next.package.id}\0${next.name}` : undefined;
      if (typeKey && visited.has(typeKey)) continue;
      if (typeKey) visited.add(typeKey);
      const element = this.#resolver.findElementType(next);
      if (element) pending.push(element);
      const struct = this.#resolver.findStruct(next);
      if (struct) pending.push(...struct.fields.map((field) => this.#resolver.resolveType({ ...struct.scope, text: field.type })));
    }
    return undefined;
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

export function findFrameworkOfType(type: GoType): GoRouterFramework | undefined {
  const framework = type.kind === "external" ? findRouterFramework(type.path) : undefined;
  return type.kind === "external" && framework?.routerTypes.has(type.name) ? framework : undefined;
}

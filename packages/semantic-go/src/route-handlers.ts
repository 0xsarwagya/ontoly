import { UNKNOWN_VALUE, type GoProject, type GoValueId } from "@0xsarwagya/ontoly-go";
import { BUILTIN_PATH, type GoResolver, type GoType } from "./resolution";
import type { GoRouterFramework } from "./router-paths";
import { restoreEntry, type EnteringCalls } from "./trace-outcomes";
import { findParameter } from "./value-index";

const HANDLER_TYPE_NAME = /Handler(Func)?$/;
const OTHER_VALUE_KINDS = new Set(["unknown", "nil", "concatenation"]);

/** Finds the argument of a registration that holds its handler. */
export class GoRouteHandlers {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;

  constructor(project: GoProject, resolver: GoResolver) {
    this.#project = project;
    this.#resolver = resolver;
  }

  findHandler(callIndex: number, framework: GoRouterFramework, entered: EnteringCalls): GoValueId | undefined {
    const handler = this.#listArguments(callIndex).at(framework.handlerPosition);
    return handler === undefined ? undefined : this.#findPassedValue(handler, entered);
  }

  /**
   * Wrappers take more than a handler, such as a description, so this looks on from the framework's position. It stops
   * at the first argument that may be the handler, as the next one is middleware then.
   */
  findWrappedHandler(callIndex: number, framework: GoRouterFramework, entered: EnteringCalls): GoValueId | undefined {
    const candidates = this.#listCandidates(callIndex, entered);
    const isLastFirst = framework.handlerPosition < 0;
    return (isLastFirst ? candidates.reverse() : candidates).find((candidate) => !this.#isOtherValue(candidate));
  }

  /** Whether a call to a wrapper passes a function, or something of which the source does not tell the type. */
  passesHandler(callIndex: number, entered: EnteringCalls): boolean {
    return this.#listCandidates(callIndex, entered).some((candidate) => {
      if (this.#isOtherValue(candidate)) return false;
      const type = this.#resolver.typeOf(this.#resolver.resolve(candidate));
      return type.kind === "unknown"
        || (type.kind === "external" && HANDLER_TYPE_NAME.test(type.name))
        || this.#resolver.findUnderlyingType(type).kind === "function"
        || this.#resolver.hasMethod(type, "ServeHTTP");
    });
  }

  #listCandidates(callIndex: number, entered: EnteringCalls): GoValueId[] {
    return this.#listArguments(callIndex).slice(1).map((argument) => this.#findPassedValue(argument, entered));
  }

  #listArguments(callIndex: number): readonly GoValueId[] {
    return this.#project.flow.calls[callIndex]?.arguments ?? [];
  }

  /** What a value is for these callers: the argument they pass, when it is a parameter. */
  #findPassedValue(valueId: GoValueId, entered: EnteringCalls): GoValueId {
    const parameter = findParameter(this.#project, valueId);
    const caller = parameter && entered.get(parameter.owner);
    if (parameter === undefined || caller === undefined) return valueId;
    return this.#findPassedValue(
      this.#listArguments(caller)[parameter.index] ?? UNKNOWN_VALUE,
      restoreEntry(entered, parameter.owner, undefined),
    );
  }

  #isOtherValue(valueId: GoValueId): boolean {
    const type = this.#resolver.typeOf(this.#resolver.resolve(valueId));
    if (type.kind !== "unknown") return this.#isOtherType(type);
    // Numbers, `true` and what is calculated from them are unknown values; a name or call without a type is not.
    return OTHER_VALUE_KINDS.has(this.#project.flow.values[valueId]?.kind ?? "unknown");
  }

  /** Whether values of a type are certainly no handlers. */
  #isOtherType(type: GoType): boolean {
    if (this.#resolver.hasMethod(type, "ServeHTTP")) return false;
    const underlying = this.#resolver.findUnderlyingType(type);
    switch (underlying.kind) {
      case "external":
        return underlying.path === BUILTIN_PATH && underlying.name !== "any";
      case "map":
      case "channel":
        return true;
      case "list":
        return this.#isOtherType(this.#resolver.resolveType(underlying.element));
      default:
        return this.#isStructWithoutMethods(type);
    }
  }

  // The wrapper can register a method of an object it is passed, such as `endpoint.Serve`.
  #isStructWithoutMethods(type: GoType): boolean {
    const underlying = this.#resolver.findUnderlyingType(type);
    const fields = underlying.kind === "struct" ? underlying.fields : this.#resolver.findStruct(type)?.fields;
    const hasMethods = type.kind === "named" && (type.package.methodsByType.get(type.name)?.size ?? 0) > 0;
    return fields !== undefined && !hasMethods && !fields.some((field) => field.embedded);
  }
}

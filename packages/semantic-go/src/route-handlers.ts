import { UNKNOWN_VALUE, type GoProject, type GoValueId } from "@0xsarwagya/ontoly-go";
import type { GoResolver } from "./resolution";
import type { GoRouterFramework } from "./router-paths";
import { restoreEntry, type EnteringCalls } from "./trace-outcomes";
import { findParameter } from "./value-index";

const HANDLER_TYPE_NAME = /Handler(Func)?$/;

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

  /** Wrappers take more than a handler, such as a description, so this looks on from the framework's position. */
  findWrappedHandler(callIndex: number, framework: GoRouterFramework, entered: EnteringCalls): GoValueId | undefined {
    const candidates = this.#listArguments(callIndex).slice(1).map((argument) => this.#findPassedValue(argument, entered));
    const isLastFirst = framework.handlerPosition < 0;
    return (isLastFirst ? candidates.reverse() : candidates).find((candidate) => this.#canBeHandler(candidate));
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

  #canBeHandler(valueId: GoValueId): boolean {
    const type = this.#resolver.typeOf(this.#resolver.resolve(valueId));
    if (type.kind === "external") return HANDLER_TYPE_NAME.test(type.name);
    if (type.kind !== "unknown") return this.#resolver.isFunction(type) || this.#resolver.hasMethod(type, "ServeHTTP");
    const valueKind = this.#project.flow.values[valueId]?.kind;
    // A bare name without a declaration is `true`, `false` or `iota`.
    return valueKind !== undefined && !["unknown", "nil", "name"].includes(valueKind);
  }
}

import { UNKNOWN_VALUE, type GoProject, type GoValue, type GoValueId } from "@0xsarwagya/ontoly-go";
import type { GoResolver } from "./resolution";
import type { GoPathText } from "./router-paths";
import {
  restoreEntries,
  restoreEntry,
  TraceBudget,
  type EnteringCalls,
  type Outcome,
} from "./trace-outcomes";
import { findFunctionDeclaration, type GoValueIndex } from "./value-index";

const MAX_VALUE_HOPS = 64;
const UNNAMED_VALUE = "…";

export type GoParameterValue = Extract<GoValue, { kind: "parameter" }>;
export type ReadValue<T> = (valueId: GoValueId, entered: EnteringCalls) => readonly Outcome<T>[];

interface Creation {
  readonly entered: EnteringCalls;
  /** False when the object could be any of several that the same code makes. */
  readonly isKnown: boolean;
}

/** Follows values from where they are used to where they come from, across functions and objects. */
export class GoValueTracer {
  readonly budget = new TraceBudget();
  readonly index: GoValueIndex;
  readonly resolver: GoResolver;
  readonly #project: GoProject;

  constructor(project: GoProject, resolver: GoResolver, index: GoValueIndex) {
    this.#project = project;
    this.resolver = resolver;
    this.index = index;
  }

  findValue(valueId: GoValueId): GoValue | undefined {
    return this.#project.flow.values[valueId];
  }

  findReceiver(callIndex: number): GoValueId | undefined {
    const callee = this.findValue(this.#project.flow.calls[callIndex]?.callee ?? UNKNOWN_VALUE);
    return callee?.kind === "selection" ? callee.operand : undefined;
  }

  findArgument(callIndex: number, position: number): GoValueId | undefined {
    return this.#project.flow.calls[callIndex]?.arguments[position];
  }

  isTooFar(hops: number): boolean {
    if (hops <= MAX_VALUE_HOPS) return false;
    this.budget.markCutOff();
    return true;
  }

  /** Reads the argument each caller passes for a parameter, keeping one caller for all parameters of a function. */
  readArguments<T>(parameter: GoParameterValue, entered: EnteringCalls, read: ReadValue<T>): readonly Outcome<T>[] {
    const { owner, index } = parameter;
    const enteringCall = entered.get(owner);
    const readCaller = (callIndex: number) =>
      read(this.findArgument(callIndex, index) ?? UNKNOWN_VALUE, restoreEntry(entered, owner, undefined))
        .map((outcome) => ({ ...outcome, entered: restoreEntry(outcome.entered, owner, callIndex) }));
    return enteringCall === undefined
      ? this.budget.followOnce(`${owner}:${index}`, () => this.index.listCallers(owner).flatMap(readCaller))
      : readCaller(enteringCall);
  }

  /** Reads what a field of an object holds, given the value that every such object gets. */
  readField<T>(
    object: GoValueId,
    fieldValue: GoValueId,
    entered: EnteringCalls,
    read: ReadValue<T>,
  ): readonly Outcome<T>[] {
    const creation = this.#findCreation(object, entered);
    const outcomes = read(fieldValue, creation.entered);
    if (!creation.isKnown && outcomes.length > 1) return [];
    return outcomes.map((outcome) => ({
      ...outcome,
      entered: restoreEntries(outcome.entered, creation.entered, entered),
    }));
  }

  // Follows an object to the literal that makes it. A method's receiver stands for every object of its type.
  #findCreation(object: GoValueId, entered: EnteringCalls): Creation {
    let current = object;
    let inside = entered;
    for (let hops = 0; hops < MAX_VALUE_HOPS; hops += 1) {
      const value = this.findValue(current);
      if (value?.kind === "typed" || (value?.kind === "variable" && value.assigned.length === 0)) {
        return { entered: inside, isKnown: true };
      }
      const returned = this.#findReturned(value);
      if (returned) inside = restoreEntry(inside, returned.functionId, returned.callIndex);
      const next = returned?.valueId ?? this.index.findObject(current);
      if (next === undefined) break;
      current = next;
    }
    return { entered, isKnown: false };
  }

  #findReturned(value: GoValue | undefined):
    { readonly functionId: string; readonly callIndex: number; readonly valueId: GoValueId | undefined } | undefined {
    const call = value?.kind === "result" ? this.findValue(value.operand) : value;
    if (call?.kind !== "call") return undefined;
    const declaration = findFunctionDeclaration(this.resolver.resolveCallee(call.callIndex));
    if (!declaration) return undefined;
    const valueId = this.index.findReturnedValue(declaration.id, value?.kind === "result" ? value.index : 0);
    return { functionId: declaration.id, callIndex: call.callIndex, valueId };
  }

  nameUnresolved(valueId: GoValueId): GoPathText {
    return { text: "", unresolvedPrefix: `{${this.#describe(valueId)}}` };
  }

  #describe(valueId: GoValueId): string {
    const fields: string[] = [];
    let current = valueId;
    for (let hops = 0; hops < MAX_VALUE_HOPS; hops += 1) {
      const value = this.findValue(current);
      switch (value?.kind) {
        case "selection":
          fields.unshift(value.name);
          current = value.operand;
          break;
        case "result":
        case "element":
          current = value.operand;
          break;
        default:
          return [this.#describeRoot(value), ...fields].join(".");
      }
    }
    return UNNAMED_VALUE;
  }

  #describeRoot(value: GoValue | undefined): string {
    switch (value?.kind) {
      case "name":
      case "variable":
      case "parameter":
        return value.name;
      case "call":
        return `${this.#project.calls[value.callIndex]?.calleeName ?? UNNAMED_VALUE}()`;
      default:
        return UNNAMED_VALUE;
    }
  }
}

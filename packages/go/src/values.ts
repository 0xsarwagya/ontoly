/** Index into `GoValueFlow.values`. */
export type GoValueId = number;

/** What an expression refers to, recorded per file and resolved once every file is known. */
export type GoValue =
  | { readonly kind: "unknown" }
  | { readonly kind: "nil" }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "concatenation"; readonly left: GoValueId; readonly right: GoValueId }
  /** A value whose static type is written in the source. */
  | { readonly kind: "typed"; readonly type: GoTypeReference }
  /** A type used as an expression, such as the argument of `new`. */
  | { readonly kind: "type"; readonly type: GoTypeReference }
  /** An identifier that no function scope declares: an import, a package-level name or a built-in. */
  | { readonly kind: "name"; readonly file: string; readonly name: string }
  | GoVariableValue
  | {
    readonly kind: "parameter";
    readonly owner: string;
    readonly index: number;
    readonly name: string;
    readonly type: GoTypeReference;
  }
  | { readonly kind: "selection"; readonly operand: GoValueId; readonly name: string }
  | { readonly kind: "call"; readonly callIndex: number }
  /** One value of an expression that yields several. */
  | { readonly kind: "result"; readonly operand: GoValueId; readonly index: number }
  | { readonly kind: "element"; readonly operand: GoValueId }
  | { readonly kind: "key"; readonly operand: GoValueId }
  | { readonly kind: "function"; readonly owner: string; readonly type: GoTypeReference };

export interface GoVariableValue {
  readonly kind: "variable";
  readonly name: string;
  readonly type?: GoTypeReference | undefined;
  /**
   * Every value the source gives the variable, its declaration first. Holds nil for a declaration without a value
   * when a nested block assigns the first one, and an unknown value when the variable's address is taken.
   */
  readonly assigned: GoValueId[];
}

/** Type source text and the file whose imports and package give it meaning. */
export interface GoTypeReference {
  readonly text: string;
  readonly file: string;
  /** Type parameters and function-local types in scope, innermost last, which hide package types of the same name. */
  readonly localTypes: readonly GoLocalType[];
}

export interface GoLocalType {
  readonly name: string;
  /** The type a local declaration gives the name; a type parameter has none. */
  readonly underlying?: string | undefined;
}

export interface GoCallValues {
  readonly callee: GoValueId;
  readonly arguments: readonly GoValueId[];
}

export interface GoPackageValue {
  readonly file: string;
  readonly name: string;
  readonly value: GoValueId;
}

export interface GoAssignment {
  readonly file: string;
  readonly target: GoValueId;
  readonly value: GoValueId;
}

export interface GoFieldValue {
  /** Absent in a literal that lists its fields by position. */
  readonly name?: string | undefined;
  readonly value: GoValueId;
}

/** A composite literal that is not a list or a map. */
export interface GoStructLiteral {
  /** How many lists or maps deep in `structType` the struct is: 1 for `{1, 2}` in `Points{{1, 2}}`. */
  readonly depth: number;
  readonly structType: GoTypeReference;
  readonly fields: readonly GoFieldValue[];
}

export interface GoReturn {
  /** Id of the function or method, or of the function literal, that returns. */
  readonly owner: string;
  readonly values: readonly GoValueId[];
}

/** How values move through the project. Call values are parallel to `GoProject.calls`. */
export interface GoValueFlow {
  readonly values: readonly GoValue[];
  readonly calls: readonly GoCallValues[];
  readonly packageValues: readonly GoPackageValue[];
  /** Assignments to package-level variables and struct fields; an unknown value when their address is taken. */
  readonly assignments: readonly GoAssignment[];
  readonly structLiterals: readonly GoStructLiteral[];
  readonly returns: readonly GoReturn[];
}

export const UNKNOWN_VALUE: GoValueId = 0;
export const NIL_VALUE: GoValueId = 1;

export interface MutableGoValueFlow extends GoValueFlow {
  readonly values: GoValue[];
  readonly calls: GoCallValues[];
  readonly packageValues: GoPackageValue[];
  readonly assignments: GoAssignment[];
  readonly structLiterals: GoStructLiteral[];
  readonly returns: GoReturn[];
}

export function createGoValueFlow(): MutableGoValueFlow {
  return {
    values: [{ kind: "unknown" }, { kind: "nil" }],
    calls: [],
    packageValues: [],
    assignments: [],
    structLiterals: [],
    returns: [],
  };
}

export function addValue(flow: MutableGoValueFlow, value: GoValue): GoValueId {
  flow.values.push(value);
  return flow.values.length - 1;
}

/** Names declared in one block of a function, and the blocks around it. */
export class GoScope {
  readonly #valueIds = new Map<string, GoValueId>();
  readonly #parent: GoScope | undefined;
  #localTypes: readonly GoLocalType[];

  constructor(parent?: GoScope, localTypes: readonly GoLocalType[] = parent?.localTypes ?? []) {
    this.#parent = parent;
    this.#localTypes = localTypes;
  }

  get localTypes(): readonly GoLocalType[] {
    return this.#localTypes;
  }

  declareValue(name: string, valueId: GoValueId): void {
    this.#valueIds.set(name, valueId);
  }

  declareType(name: string, underlying: string): void {
    this.#localTypes = [...this.#localTypes, { name, underlying }];
  }

  findOwnValue(name: string): GoValueId | undefined {
    return this.#valueIds.get(name);
  }

  findValue(name: string): GoValueId | undefined {
    for (let scope: GoScope | undefined = this; scope; scope = scope.#parent) {
      const valueId = scope.#valueIds.get(name);
      if (valueId !== undefined) return valueId;
    }
    return undefined;
  }
}

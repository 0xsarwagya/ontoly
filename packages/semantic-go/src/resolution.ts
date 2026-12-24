import {
  UNKNOWN_VALUE,
  type GoFunction,
  type GoInterface,
  type GoLocalType,
  type GoMethod,
  type GoParameter,
  type GoProject,
  type GoTypeAlias,
  type GoTypeReference,
  type GoValue,
  type GoValueId,
} from "@0xsarwagya/ontoly-go";
import { GoPackageIndex, type GoDeclaration, type GoImportTarget, type GoPackage, type GoTypeDeclaration } from "./packages";
import { parseGoType, type GoFieldText } from "./type-text";

const MAX_TYPE_HOPS = 16;
export const BUILTIN_PATH = "builtin";
const BUILTIN_TYPES = new Set([
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64", "int", "int8", "int16",
  "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr",
]);
const BUILTIN_FUNCTIONS = new Set([
  "append", "cap", "clear", "close", "complex", "copy", "delete", "imag", "len", "make", "max", "min", "new", "panic",
  "print", "println", "real", "recover",
]);

const EXPORTED_NAME = /^\p{Lu}/u;

export type GoType =
  | { readonly kind: "named"; readonly package: GoPackage; readonly name: string; readonly variants: readonly GoTypeDeclaration[] }
  /** Declared outside the repository, or built in. */
  | { readonly kind: "external"; readonly path: string; readonly name: string }
  | { readonly kind: "list" | "channel"; readonly element: GoTypeReference }
  | { readonly kind: "map"; readonly key: GoTypeReference; readonly element: GoTypeReference }
  | { readonly kind: "function"; readonly results: readonly GoTypeReference[] }
  /** A struct type written in place. */
  | { readonly kind: "struct"; readonly fields: readonly GoFieldText[]; readonly scope: GoTypeReference }
  | { readonly kind: "unknown" };

/** What an expression names or yields. */
export type GoEntity =
  | { readonly kind: "value"; readonly type: GoType }
  | { readonly kind: "type"; readonly type: GoType }
  | { readonly kind: "function"; readonly declaration: GoFunction }
  | { readonly kind: "method"; readonly declaration: GoMethod }
  /** `structId` is absent for a struct type written in place. */
  | {
    readonly kind: "field";
    readonly structId?: string | undefined;
    readonly name: string;
    readonly type: GoType;
    /** A tag names the source a decoder fills the field from. */
    readonly isTagged: boolean;
  }
  | { readonly kind: "interfaceMethod"; readonly results: readonly GoTypeReference[] }
  | { readonly kind: "packageValue"; readonly package: GoPackage; readonly name: string; readonly type: GoType }
  | { readonly kind: "package"; readonly target: GoImportTarget }
  | { readonly kind: "builtin"; readonly name: string }
  /** Declared outside the repository. */
  | { readonly kind: "external"; readonly path: string }
  /** In the repository, but the source does not say which declaration it is. */
  | { readonly kind: "undecided" }
  | { readonly kind: "unknown" };

const UNKNOWN_TYPE: GoType = { kind: "unknown" };
const UNKNOWN: GoEntity = { kind: "unknown" };
const UNDECIDED: GoEntity = { kind: "undecided" };

/** Resolves expressions to declarations across files, packages and modules, and never guesses one. */
export class GoResolver {
  readonly #project: GoProject;
  readonly #packages: GoPackageIndex;
  readonly #entities = new Map<GoValueId, GoEntity>();
  /** How many type names are being looked up inside each other. */
  #typeDepth = 0;

  constructor(project: GoProject) {
    this.#project = project;
    this.#packages = new GoPackageIndex(project);
  }

  findPackageId(file: string): string | undefined {
    return this.#packages.findPackage(file)?.id;
  }

  /** The struct a type is or is defined as; undefined for one written in place. */
  findStruct(type: GoType): GoDeclaredStruct | undefined {
    const shape = this.#findShape(type);
    if (shape.kind !== "struct" || !shape.structId) return undefined;
    return { ...shape, structId: shape.structId, name: type.kind === "named" ? type.name : "" };
  }

  findElementType(type: GoType): GoType | undefined {
    const underlying = this.#underlyingType(type);
    const hasElements = underlying.kind === "list" || underlying.kind === "channel" || underlying.kind === "map";
    return hasElements ? this.resolveType(underlying.element) : undefined;
  }

  hasMethod(type: GoType, name: string): boolean {
    return type.kind === "named" && (type.package.methodsByType.get(type.name)?.has(name) ?? false);
  }

  /** What the call calls. */
  resolveCallee(callIndex: number): GoEntity {
    return this.resolve(this.#project.flow.calls[callIndex]?.callee ?? UNKNOWN_VALUE);
  }

  /** Whether a call is written on another repository's package, as in `exec.Command("ls").Run()`. */
  startsOutside(callIndex: number): boolean {
    let current = this.#project.flow.calls[callIndex]?.callee;
    while (current !== undefined) {
      const entity = this.resolve(current);
      if (entity.kind === "package") return entity.target.kind === "external";
      const kind = this.#project.flow.values[current]?.kind;
      current = kind === "variable" || kind === "name" ? undefined : this.#findOperand(current);
    }
    return false;
  }

  hasDotImports(file: string): boolean {
    return this.#packages.listDotImports(file).length > 0;
  }

  resolve(valueId: GoValueId): GoEntity {
    // Operands go first, so a chain of a thousand calls does not nest as deep.
    const pending: GoValueId[] = [];
    for (let next: GoValueId | undefined = valueId; next !== undefined && !this.#entities.has(next);) {
      this.#entities.set(next, UNKNOWN);
      pending.push(next);
      next = this.#findOperand(next);
    }
    for (const next of pending.reverse()) {
      this.#entities.set(next, this.#resolveValue(this.#project.flow.values[next] ?? { kind: "unknown" }));
    }
    return this.#entities.get(valueId) ?? UNKNOWN;
  }

  #findOperand(valueId: GoValueId): GoValueId | undefined {
    const value = this.#project.flow.values[valueId];
    switch (value?.kind) {
      case "selection":
      case "result":
      case "element":
      case "key":
        return value.operand;
      case "call":
        return this.#project.flow.calls[value.callIndex]?.callee;
      case "variable":
        return value.type ? undefined : value.assigned[0];
      case "name": {
        const declared = this.#packages.findPackage(value.file)?.declarations.get(value.name);
        return declared?.kind === "value" && !declared.type ? declared.initial?.value : undefined;
      }
      default:
        return undefined;
    }
  }

  resolveType(reference: GoTypeReference): GoType {
    const shape = parseGoType(reference.text);
    switch (shape.kind) {
      case "list":
      case "channel":
        return { kind: shape.kind, element: { ...reference, text: shape.element } };
      case "map":
        return { kind: "map", key: { ...reference, text: shape.key }, element: { ...reference, text: shape.element } };
      case "function":
        return { kind: "function", results: shape.results.map((text) => ({ ...reference, text })) };
      case "named":
        return this.#resolveNamedType(reference, shape.qualifier, shape.name);
      case "struct":
        return { kind: "struct", fields: shape.fields, scope: reference };
      case "other":
        return UNKNOWN_TYPE;
    }
  }

  typeOf(entity: GoEntity): GoType {
    switch (entity.kind) {
      case "value":
      case "field":
      case "packageValue":
        return entity.type;
      case "function":
      case "method":
        return {
          kind: "function",
          results: toResultTypes(entity.declaration.results, entity.declaration.file, entity.declaration.typeParameters),
        };
      case "interfaceMethod":
        return { kind: "function", results: entity.results };
      default:
        return UNKNOWN_TYPE;
    }
  }

  // Invalid code can name a type by itself, directly or through variables; every such walk comes back here.
  #resolveNamedType(reference: GoTypeReference, qualifier: string | undefined, name: string): GoType {
    if (this.#typeDepth > MAX_TYPE_HOPS) return UNKNOWN_TYPE;
    this.#typeDepth += 1;
    try {
      return this.#findNamedType(reference, qualifier, name);
    } finally {
      this.#typeDepth -= 1;
    }
  }

  #findNamedType(reference: GoTypeReference, qualifier: string | undefined, name: string): GoType {
    const localType = qualifier ? undefined : reference.localTypes.filter((type) => type.name === name).at(-1);
    if (localType) {
      return localType.underlying ? this.resolveType({ ...reference, text: localType.underlying }) : UNKNOWN_TYPE;
    }
    const entity = qualifier
      ? this.#selectExported(this.#packages.findImport(reference.file, qualifier), name, reference.file)
      : this.#resolveName(reference.file, name);
    if (entity.kind === "type") return entity.type;
    return entity.kind === "external" ? { kind: "external", path: entity.path, name } : UNKNOWN_TYPE;
  }

  #resolveValue(value: GoValue): GoEntity {
    switch (value.kind) {
      case "typed":
      case "parameter":
      case "function":
        return { kind: "value", type: this.resolveType(value.type) };
      case "type":
        return { kind: "type", type: this.resolveType(value.type) };
      case "text":
        return { kind: "value", type: { kind: "external", path: BUILTIN_PATH, name: "string" } };
      case "name":
        return this.#resolveName(value.file, value.name);
      case "variable":
        return this.#resolveVariable(value.type, value.assigned[0]);
      case "selection":
        return this.#resolveSelection(value.operand, value.name);
      case "call":
        return this.#resolveCallResult(value.callIndex, 0);
      case "result":
        return this.#resolveResult(value.operand, value.index);
      case "element":
        return this.#resolveElement(value.operand);
      case "key": {
        const type = this.#underlyingType(this.typeOf(this.resolve(value.operand)));
        if (type.kind === "map") return { kind: "value", type: this.resolveType(type.key) };
        // Ranging over a channel gives its elements first.
        return type.kind === "channel" ? { kind: "value", type: this.resolveType(type.element) } : UNKNOWN;
      }
      default:
        return UNKNOWN;
    }
  }

  // Assignments keep a variable's type, so its first value tells it. A variable holding a function is not that function.
  #resolveVariable(type: GoTypeReference | undefined, firstValue: GoValueId | undefined): GoEntity {
    if (type) return { kind: "value", type: this.resolveType(type) };
    return firstValue === undefined ? UNKNOWN : { kind: "value", type: this.typeOf(this.resolve(firstValue)) };
  }

  #resolveName(file: string, name: string): GoEntity {
    const own = this.#packages.findPackage(file);
    const declared = own?.declarations.get(name);
    if (own && declared) return this.#toEntity(own, name, declared);

    const imported = this.#packages.findImport(file, name);
    if (imported) return { kind: "package", target: imported };

    if (EXPORTED_NAME.test(name)) return this.#resolveDotImported(file, name);
    if (BUILTIN_TYPES.has(name)) return { kind: "type", type: { kind: "external", path: BUILTIN_PATH, name } };
    return BUILTIN_FUNCTIONS.has(name) ? { kind: "builtin", name } : UNKNOWN;
  }

  #resolveDotImported(file: string, name: string): GoEntity {
    return this.#packages.listDotImports(file)
      .map((target) => this.#selectExported(target, name, file))
      .find((entity) => entity.kind !== "external" && entity.kind !== "undecided") ?? UNKNOWN;
  }

  #toEntity(declaringPackage: GoPackage, name: string, declaration: GoDeclaration): GoEntity {
    switch (declaration.kind) {
      case "function":
        return { kind: "function", declaration: declaration.declaration };
      case "type":
        return { kind: "type", type: this.#resolveDeclaredType(declaringPackage, name, declaration.variants) };
      case "value": {
        const type = this.typeOf(this.#resolveVariable(declaration.type, declaration.initial?.value));
        return { kind: "packageValue", package: declaringPackage, name, type };
      }
      case "ambiguous":
        return UNDECIDED;
    }
  }

  #resolveDeclaredType(declaringPackage: GoPackage, name: string, variants: readonly GoTypeDeclaration[]): GoType {
    const isAlias = variants.some((variant) => variant.kind === "definition" && variant.declaration.isAlias);
    if (!isAlias) return { kind: "named", package: declaringPackage, name, variants };
    const [only, ...others] = variants;
    return only?.kind === "definition" && others.length === 0
      ? this.resolveType(toUnderlyingReference(only.declaration))
      : UNKNOWN_TYPE;
  }

  #selectExported(target: GoImportTarget | undefined, name: string, file: string): GoEntity {
    if (!target) return UNKNOWN;
    if (target.kind === "external") return { kind: "external", path: target.path };
    if (target.kind === "missing") return UNDECIDED;
    const declared = this.#packages.findExported(target.package, name, file);
    return declared ? this.#toEntity(target.package, name, declared) : UNDECIDED;
  }

  #resolveSelection(operandId: GoValueId, name: string): GoEntity {
    const operandValue = this.#project.flow.values[operandId];
    const operand = this.resolve(operandId);
    if (operand.kind === "package") {
      const file = operandValue?.kind === "name" ? operandValue.file : "";
      return this.#selectExported(operand.target, name, file);
    }
    const type = operand.kind === "type" ? operand.type : this.typeOf(operand);
    return this.#findMember(type, name);
  }

  // Go picks the shallowest member through embedded types. An embedded type that cannot be read may hold a shallower one.
  #findMember(type: GoType, name: string): GoEntity {
    const visited = new Set<string>();
    let level = takeUnvisited([type], visited);
    for (let depth = 0; depth <= MAX_TYPE_HOPS && level.length > 0; depth += 1) {
      const members = level.flatMap((candidate) => this.#listOwnMembers(candidate, name));
      // Interfaces that declare one method alike can be embedded together.
      const isSameMethod = members.every((member) => member.kind === "interfaceMethod");
      if (members[0] && (members.length === 1 || isSameMethod)) return members[0];
      if (members.length > 1) return UNDECIDED;

      const [external] = level.filter((candidate) => candidate.kind === "external");
      if (external?.kind === "external") return level.length === 1 && depth === 0 ? { kind: "external", path: external.path } : UNKNOWN;
      if (level.some((candidate) => candidate.kind === "unknown")) return UNKNOWN;
      level = takeUnvisited(level.flatMap((candidate) => this.#listEmbeddedTypes(candidate)), visited);
    }
    return UNKNOWN;
  }

  #listOwnMembers(type: GoType, name: string): readonly GoEntity[] {
    if (type.kind === "named") {
      const methods = type.package.methodsByType.get(type.name)?.get(name) ?? [];
      if (methods.length > 0) return methods.map((declaration) => ({ kind: "method", declaration }));
    }

    const shape = this.#findShape(type);
    if (shape.kind === "interface") {
      const { methods, file, typeParameters } = shape.declaration;
      return methods
        .filter((method) => method.name === name)
        .map(({ results }) => ({ kind: "interfaceMethod", results: toResultTypes(results, file, typeParameters) }));
    }
    return shape.fields
      .filter((field) => field.name === name)
      .map((field) => ({
        kind: "field",
        structId: shape.structId,
        name,
        type: this.resolveType({ ...shape.scope, text: field.type }),
        isTagged: field.tag !== undefined,
      }));
  }

  #listEmbeddedTypes(type: GoType): readonly GoType[] {
    const shape = this.#findShape(type);
    if (shape.kind === "interface") {
      const { embeds, file, typeParameters } = shape.declaration;
      return embeds.map((text) => this.resolveType({ text, file, localTypes: toLocalTypes(typeParameters) }));
    }
    if (shape.isPartial) return [UNKNOWN_TYPE];
    return shape.fields
      .filter((field) => field.embedded)
      .map((field) => this.resolveType({ ...shape.scope, text: field.type }));
  }

  // `type A B` has the fields of B, and its interface methods, but not the methods declared on B.
  #findShape(type: GoType): StructShape | InterfaceShape {
    const underlying = this.#underlyingType(type);
    if (underlying.kind === "struct") return underlying;
    if (underlying.kind !== "named") return EMPTY_SHAPE;
    const [first, ...others] = underlying.variants;
    if (first?.kind === "interface" && others.length === 0) return first;
    if (first?.kind !== "struct") return { ...EMPTY_SHAPE, isPartial: true };

    const { id, fields, file, typeParameters } = first.declaration;
    const commonFields = fields.filter((field) => others.every((other) => hasField(other, field)));
    const isPartial = others.some((other) => other.kind !== "struct" || other.declaration.fields.length !== commonFields.length)
      || commonFields.length !== fields.length;
    const scope = { text: "", file, localTypes: toLocalTypes(typeParameters) };
    return { kind: "struct", structId: id, fields: commonFields, scope, isPartial };
  }

  #underlyingType(type: GoType): GoType {
    let current = type;
    for (let hops = 0; hops < MAX_TYPE_HOPS; hops += 1) {
      if (current.kind !== "named") return current;
      const [first, ...others] = current.variants;
      if (first?.kind !== "definition") return current;
      if (others.some((other) => !isSameDefinition(first, other))) return UNKNOWN_TYPE;
      current = this.resolveType(toUnderlyingReference(first.declaration));
    }
    return UNKNOWN_TYPE;
  }

  #resolveResult(operandId: GoValueId, index: number): GoEntity {
    const operand = this.#project.flow.values[operandId];
    if (operand?.kind === "call") return this.#resolveCallResult(operand.callIndex, index);
    return index === 0 ? this.resolve(operandId) : UNKNOWN;
  }

  #resolveCallResult(callIndex: number, index: number): GoEntity {
    const callee = this.resolveCallee(callIndex);
    if (callee.kind === "type") return { kind: "value", type: callee.type };
    if (callee.kind === "builtin") return this.#resolveBuiltinResult(callee.name, callIndex);
    const type = this.#underlyingType(this.typeOf(callee));
    const result = type.kind === "function" ? type.results[index] : undefined;
    return result ? { kind: "value", type: this.resolveType(result) } : UNKNOWN;
  }

  #resolveBuiltinResult(name: string, callIndex: number): GoEntity {
    const first = this.resolve(this.#project.flow.calls[callIndex]?.arguments[0] ?? UNKNOWN_VALUE);
    if ((name === "new" || name === "make") && first.kind === "type") return { kind: "value", type: first.type };
    return name === "append" ? { kind: "value", type: this.typeOf(first) } : UNKNOWN;
  }

  #resolveElement(operandId: GoValueId): GoEntity {
    const operand = this.resolve(operandId);
    // `Func[T]` and `Type[T]` read as an index expression.
    if (operand.kind === "function" || operand.kind === "type" || operand.kind === "external") return operand;
    const elementType = this.findElementType(this.typeOf(operand));
    return elementType ? { kind: "value", type: elementType } : UNKNOWN;
  }
}

interface StructShape {
  readonly kind: "struct";
  readonly structId?: string | undefined;
  readonly fields: readonly GoFieldText[];
  readonly scope: GoTypeReference;
  /** Some build tags give the struct other fields. */
  readonly isPartial?: boolean | undefined;
}

export interface GoDeclaredStruct {
  readonly structId: string;
  readonly name: string;
  readonly fields: readonly GoFieldText[];
  /** Gives meaning to the types of the fields. */
  readonly scope: GoTypeReference;
}

interface InterfaceShape {
  readonly kind: "interface";
  readonly declaration: GoInterface;
}

const EMPTY_SHAPE: StructShape = { kind: "struct", fields: [], scope: { text: "", file: "", localTypes: [] } };

function toUnderlyingReference({ underlyingType, file, typeParameters }: GoTypeAlias): GoTypeReference {
  return { text: underlyingType, file, localTypes: toLocalTypes(typeParameters) };
}

function isSameDefinition(definition: GoTypeDeclaration, other: GoTypeDeclaration): boolean {
  return definition.kind === "definition"
    && other.kind === "definition"
    && definition.declaration.underlyingType === other.declaration.underlyingType;
}

function hasField(type: GoTypeDeclaration, { name, type: fieldType, embedded }: GoFieldText): boolean {
  return type.kind === "struct" && type.declaration.fields.some((field) =>
    field.name === name && field.type === fieldType && field.embedded === embedded);
}

/** A type that embeds itself, or is embedded along many paths, is looked at once. */
function takeUnvisited(types: readonly GoType[], visited: Set<string>): readonly GoType[] {
  return types.filter((type) => {
    if (type.kind !== "named" && type.kind !== "struct") return true;
    const key = type.kind === "named" ? `${type.package.id}\0${type.name}` : `${type.scope.file}\0${type.scope.text}`;
    const isFirst = !visited.has(key);
    visited.add(key);
    return isFirst;
  });
}

function toLocalTypes(typeParameters: readonly string[]): readonly GoLocalType[] {
  return typeParameters.map((name) => ({ name }));
}

function toResultTypes(
  results: readonly GoParameter[],
  file: string,
  typeParameters: readonly string[],
): readonly GoTypeReference[] {
  return results.map((result) => ({ text: result.type, file, localTypes: toLocalTypes(typeParameters) }));
}

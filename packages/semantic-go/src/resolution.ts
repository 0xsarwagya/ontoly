import {
  UNKNOWN_VALUE,
  type GoFunction,
  type GoInterface,
  type GoLocalType,
  type GoMethod,
  type GoParameter,
  type GoProject,
  type GoTypeReference,
  type GoValue,
  type GoValueId,
} from "@0xsarwagya/ontoly-go";
import { GoPackageIndex, type GoDeclaration, type GoImportTarget, type GoPackage, type GoTypeDeclaration } from "./packages";
import { parseGoType, type GoFieldText } from "./type-text";

const MAX_TYPE_HOPS = 16;
const BUILTIN_PATH = "builtin";
const BUILTIN_TYPES = new Set([
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64", "int", "int8", "int16",
  "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr",
]);
const BUILTIN_FUNCTIONS = new Set([
  "append", "cap", "clear", "close", "complex", "copy", "delete", "imag", "len", "make", "max", "min", "new", "panic",
  "print", "println", "real", "recover",
]);

export type GoType =
  | { readonly kind: "named"; readonly package: GoPackage; readonly type: GoTypeDeclaration }
  /** Declared outside the repository, or built in. */
  | { readonly kind: "external"; readonly path: string; readonly name: string }
  | { readonly kind: "list"; readonly element: GoTypeReference }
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
  | { readonly kind: "field"; readonly structId?: string | undefined; readonly name: string; readonly type: GoType }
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

  constructor(project: GoProject) {
    this.#project = project;
    this.#packages = new GoPackageIndex(project);
  }

  findPackageId(file: string): string | undefined {
    return this.#packages.findPackage(file)?.id;
  }

  findStructId(reference: GoTypeReference): string | undefined {
    const shape = this.#findShape(this.resolveType(reference));
    return shape.kind === "struct" ? shape.structId : undefined;
  }

  /** What the call calls. */
  resolveCallee(callIndex: number): GoEntity {
    return this.resolve(this.#project.flow.calls[callIndex]?.callee ?? UNKNOWN_VALUE);
  }

  resolve(valueId: GoValueId): GoEntity {
    const known = this.#entities.get(valueId);
    if (known) return known;
    this.#entities.set(valueId, UNKNOWN);
    const entity = this.#resolveValue(this.#project.flow.values[valueId] ?? { kind: "unknown" });
    this.#entities.set(valueId, entity);
    return entity;
  }

  resolveType(reference: GoTypeReference, hops = 0): GoType {
    const shape = parseGoType(reference.text);
    switch (shape.kind) {
      case "list":
        return { kind: "list", element: { ...reference, text: shape.element } };
      case "map":
        return { kind: "map", key: { ...reference, text: shape.key }, element: { ...reference, text: shape.element } };
      case "function":
        return { kind: "function", results: shape.results.map((text) => ({ ...reference, text })) };
      case "named":
        return this.#resolveNamedType(reference, shape.qualifier, shape.name, hops);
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

  #resolveNamedType(reference: GoTypeReference, qualifier: string | undefined, name: string, hops: number): GoType {
    if (hops > MAX_TYPE_HOPS) return UNKNOWN_TYPE;
    const localType = qualifier ? undefined : reference.localTypes.filter((type) => type.name === name).at(-1);
    if (localType) {
      return localType.underlying
        ? this.resolveType({ ...reference, text: localType.underlying }, hops + 1)
        : UNKNOWN_TYPE;
    }
    const entity = qualifier
      ? this.#selectExported(this.#packages.findImport(reference.file, qualifier), name, reference.file, hops)
      : this.#resolveName(reference.file, name, hops);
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
        return this.#resolveName(value.file, value.name, 0);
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
        return type.kind === "map" ? { kind: "value", type: this.resolveType(type.key) } : UNKNOWN;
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

  #resolveName(file: string, name: string, hops: number): GoEntity {
    const own = this.#packages.findPackage(file);
    const declared = own?.declarations.get(name);
    if (own && declared) return this.#toEntity(own, name, declared, hops);

    const imported = this.#packages.findImport(file, name);
    if (imported) return { kind: "package", target: imported };

    const dotImports = this.#packages.listDotImports(file);
    const dotImported = dotImports
      .map((target) => this.#selectExported(target, name, file, hops))
      .find((entity) => entity.kind !== "external" && entity.kind !== "undecided");
    if (dotImported) return dotImported;
    if (dotImports.length > 0) return UNKNOWN;
    if (BUILTIN_TYPES.has(name)) return { kind: "type", type: { kind: "external", path: BUILTIN_PATH, name } };
    return BUILTIN_FUNCTIONS.has(name) ? { kind: "builtin", name } : UNKNOWN;
  }

  #toEntity(declaringPackage: GoPackage, name: string, declaration: GoDeclaration, hops: number): GoEntity {
    switch (declaration.kind) {
      case "function":
        return { kind: "function", declaration: declaration.declaration };
      case "type":
        return { kind: "type", type: this.#resolveDeclaredType(declaringPackage, declaration.declaration, hops) };
      case "value": {
        const type = this.typeOf(this.#resolveVariable(declaration.type, declaration.initial?.value));
        return { kind: "packageValue", package: declaringPackage, name, type };
      }
      case "ambiguous":
        return UNDECIDED;
    }
  }

  #resolveDeclaredType(declaringPackage: GoPackage, type: GoTypeDeclaration, hops: number): GoType {
    if (type.kind === "definition" && type.declaration.isAlias) {
      return this.resolveType(toReference(type.declaration.underlyingType, type.declaration.file), hops + 1);
    }
    return { kind: "named", package: declaringPackage, type };
  }

  #selectExported(target: GoImportTarget | undefined, name: string, file: string, hops: number): GoEntity {
    if (!target) return UNKNOWN;
    if (target.kind === "external") return { kind: "external", path: target.path };
    if (target.kind === "missing") return UNDECIDED;
    const declared = this.#packages.findExported(target.package, name, file);
    return declared ? this.#toEntity(target.package, name, declared, hops) : UNDECIDED;
  }

  #resolveSelection(operandId: GoValueId, name: string): GoEntity {
    const operandValue = this.#project.flow.values[operandId];
    const operand = this.resolve(operandId);
    if (operand.kind === "package") {
      const file = operandValue?.kind === "name" ? operandValue.file : "";
      return this.#selectExported(operand.target, name, file, 0);
    }
    const type = operand.kind === "type" ? operand.type : this.typeOf(operand);
    return this.#findMember(type, name);
  }

  // Go picks the shallowest member through embedded types. An embedded type that cannot be read may hold a shallower one.
  #findMember(type: GoType, name: string): GoEntity {
    let level: readonly GoType[] = [type];
    for (let depth = 0; depth <= MAX_TYPE_HOPS && level.length > 0; depth += 1) {
      const members = level.flatMap((candidate) => this.#listOwnMembers(candidate, name));
      if (members.length === 1) return members[0] ?? UNKNOWN;
      if (members.length > 1) return UNDECIDED;

      const [external] = level.filter((candidate) => candidate.kind === "external");
      if (external?.kind === "external") return level.length === 1 && depth === 0 ? { kind: "external", path: external.path } : UNKNOWN;
      if (level.some((candidate) => candidate.kind === "unknown")) return UNKNOWN;
      level = level.flatMap((candidate) => this.#listEmbeddedTypes(candidate));
    }
    return UNKNOWN;
  }

  #listOwnMembers(type: GoType, name: string): readonly GoEntity[] {
    if (type.kind === "named") {
      const methods = type.package.methodsByType.get(type.type.declaration.name)?.get(name) ?? [];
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
      }));
  }

  #listEmbeddedTypes(type: GoType): readonly GoType[] {
    const shape = this.#findShape(type);
    if (shape.kind === "interface") {
      const { embeds, file, typeParameters } = shape.declaration;
      return embeds.map((text) => this.resolveType({ text, file, localTypes: toLocalTypes(typeParameters) }));
    }
    return shape.fields
      .filter((field) => field.embedded)
      .map((field) => this.resolveType({ ...shape.scope, text: field.type }));
  }

  // `type A B` has the fields of B, and its interface methods, but not the methods declared on B.
  #findShape(type: GoType): StructShape | InterfaceShape {
    const underlying = this.#underlyingType(type);
    if (underlying.kind === "struct") return underlying;
    if (underlying.kind !== "named" || underlying.type.kind === "definition") return EMPTY_SHAPE;
    if (underlying.type.kind === "interface") return underlying.type;
    const { id, fields, file, typeParameters } = underlying.type.declaration;
    return { kind: "struct", structId: id, fields, scope: { text: "", file, localTypes: toLocalTypes(typeParameters) } };
  }

  #underlyingType(type: GoType): GoType {
    let current = type;
    for (let hops = 0; hops < MAX_TYPE_HOPS; hops += 1) {
      if (current.kind !== "named" || current.type.kind !== "definition") return current;
      const { underlyingType, file } = current.type.declaration;
      current = this.resolveType(toReference(underlyingType, file));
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
    const type = this.#underlyingType(this.typeOf(operand));
    const hasElements = type.kind === "list" || type.kind === "map";
    return hasElements ? { kind: "value", type: this.resolveType(type.element) } : UNKNOWN;
  }
}

interface StructShape {
  readonly kind: "struct";
  readonly structId?: string | undefined;
  readonly fields: readonly GoFieldText[];
  readonly scope: GoTypeReference;
}

interface InterfaceShape {
  readonly kind: "interface";
  readonly declaration: GoInterface;
}

const EMPTY_SHAPE: StructShape = { kind: "struct", fields: [], scope: { text: "", file: "", localTypes: [] } };

function toReference(text: string, file: string): GoTypeReference {
  return { text, file, localTypes: [] };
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

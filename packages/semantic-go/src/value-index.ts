import {
  NIL_VALUE,
  UNKNOWN_VALUE,
  type GoFunction,
  type GoMethod,
  type GoProject,
  type GoStructLiteral,
  type GoValue,
  type GoValueId,
} from "@0xsarwagya/ontoly-go";
import type { GoEntity, GoResolver, GoType } from "./resolution";

export type GoParameterValue = Extract<GoValue, { kind: "parameter" }>;

export interface ArgumentUse {
  readonly callIndex: number;
  readonly position: number;
}

/** Where the values of variables, fields and parameters come from, in the files it includes. */
export class GoValueIndex {
  readonly #project: GoProject;
  readonly #resolver: GoResolver;
  readonly #includesFile: (file: string) => boolean;
  readonly #callers = new Map<string, number[]>();
  /** Where a function or function literal is passed as an argument. */
  readonly #usesAsArgument = new Map<string, ArgumentUse[]>();
  readonly #returnedValues = new Map<string, (readonly GoValueId[])[]>();
  readonly #parameterCounts = new Map<string, number>();
  /** Values of package-level variables and of struct fields. */
  readonly #storedValues = new Map<string, GoValueId[]>();
  /** Variables and fields that code sets after their declaration or literal, or whose address it takes. */
  readonly #reassigned = new Set<string>();
  readonly #literalCounts = new Map<string, number>();
  /** Structs that code outside the repository, such as a decoder, can fill in. */
  readonly #filledStructs = new Set<string>();

  constructor(project: GoProject, resolver: GoResolver, includesFile: (file: string) => boolean) {
    this.#project = project;
    this.#resolver = resolver;
    this.#includesFile = includesFile;
    this.#indexCalls();
    this.#indexStoredValues();
    for (const literal of project.flow.structLiterals) this.#indexLiteral(literal);
    for (const { owner, values } of project.flow.returns) append(this.#returnedValues, owner, values);
    for (const value of project.flow.values) {
      if (value.kind !== "parameter") continue;
      this.#parameterCounts.set(value.owner, Math.max(value.index + 1, this.#parameterCounts.get(value.owner) ?? 0));
    }
  }

  listCallers(functionId: string): readonly number[] {
    return this.#callers.get(functionId) ?? [];
  }

  listUsesAsArgument(functionId: string): readonly ArgumentUse[] {
    return this.#usesAsArgument.get(functionId) ?? [];
  }

  countParameters(functionId: string): number {
    return this.#parameterCounts.get(functionId) ?? 0;
  }

  findReturnedValue(functionId: string, resultIndex: number): GoValueId | undefined {
    return findOnlyObject((this.#returnedValues.get(functionId) ?? []).map((values) => values[resultIndex] ?? UNKNOWN_VALUE));
  }

  /** The one object a variable or field ever holds. Until it is set it holds nil, which no router call survives. */
  findObject(valueId: GoValueId): GoValueId | undefined {
    const value = this.#project.flow.values[valueId];
    if (value?.kind === "variable") return findOnlyObject(value.assigned);
    const key = this.#findStorageKey(valueId);
    return key === undefined ? undefined : findOnlyObject(this.#storedValues.get(key) ?? []);
  }

  findFieldObject(structId: string, field: string): GoValueId | undefined {
    return findOnlyObject(this.#storedValues.get(toFieldKey(structId, field)) ?? []);
  }

  /** The one text a variable, constant or field holds at every moment. An unset text is empty, not nil. */
  findText(valueId: GoValueId): GoValueId | undefined {
    const value = this.#project.flow.values[valueId];
    if (value?.kind === "variable") return findOnly(value.assigned);
    const key = this.#findStorageKey(valueId);
    if (key === undefined || this.#reassigned.has(key) || !this.#isAlwaysSet(valueId)) return undefined;
    return findOnly(this.#storedValues.get(key) ?? []);
  }

  // A field has one text when the struct has one literal and nothing outside the repository fills it in.
  #isAlwaysSet(valueId: GoValueId): boolean {
    const entity = this.#resolver.resolve(valueId);
    if (entity.kind !== "field" || !entity.structId) return true;
    return this.#literalCounts.get(entity.structId) === 1 && !this.#filledStructs.has(entity.structId) && !entity.isTagged;
  }

  #findStorageKey(valueId: GoValueId): string | undefined {
    const value = this.#project.flow.values[valueId];
    if (value?.kind !== "name" && value?.kind !== "selection") return undefined;
    const entity = this.#resolver.resolve(valueId);
    if (entity.kind === "packageValue") return toPackageKey(entity.package.id, entity.name);
    return entity.kind === "field" && entity.structId ? toFieldKey(entity.structId, entity.name) : undefined;
  }

  #indexCalls(): void {
    this.#project.flow.calls.forEach((call, callIndex) => {
      if (!this.#includesFile(this.#project.calls[callIndex]?.file ?? "")) return;
      const callee = this.#resolver.resolveCallee(callIndex);
      const declaration = findFunctionDeclaration(callee);
      if (declaration) append(this.#callers, declaration.id, callIndex);
      call.arguments.forEach((argument, position) => {
        const value = this.#project.flow.values[argument];
        const entity = this.#resolver.resolve(argument);
        const passedId = value?.kind === "function" ? value.owner : findFunctionDeclaration(entity)?.id;
        if (passedId) append(this.#usesAsArgument, passedId, { callIndex, position });
        if (!this.#keepsStruct(callee, declaration, position)) this.#markFilled(this.#resolver.typeOf(entity));
      });
    });
  }

  // A repository function that takes the struct as itself changes it in code that is indexed.
  #keepsStruct(callee: GoEntity, declaration: GoFunction | GoMethod | undefined, position: number): boolean {
    if (callee.kind === "builtin" || callee.kind === "type") return true;
    const parameter = declaration?.parameters[position];
    if (!declaration || !parameter) return false;
    const localTypes = declaration.typeParameters.map((name) => ({ name }));
    const type = this.#resolver.resolveType({ text: parameter.type, file: declaration.file, localTypes });
    return this.#resolver.findStruct(type) !== undefined;
  }

  #markFilled(type: GoType): void {
    const pending = [type];
    for (let next = pending.pop(); next; next = pending.pop()) {
      if (next.kind === "list" || next.kind === "map") pending.push(this.#resolver.resolveType(next.element));
      const struct = this.#resolver.findStruct(next);
      if (!struct || this.#filledStructs.has(struct.structId)) continue;
      this.#filledStructs.add(struct.structId);
      for (const field of struct.fields) pending.push(this.#resolver.resolveType({ ...struct.scope, text: field.type }));
    }
  }

  #indexStoredValues(): void {
    const { packageValues, assignments } = this.#project.flow;
    for (const { file, name, value } of packageValues) {
      const packageId = this.#resolver.findPackageId(file);
      if (packageId && this.#includesFile(file)) append(this.#storedValues, toPackageKey(packageId, name), value);
    }
    for (const { file, target, value } of assignments) {
      const key = this.#includesFile(file) ? this.#findStorageKey(target) : undefined;
      if (key === undefined) continue;
      append(this.#storedValues, key, value);
      this.#reassigned.add(key);
    }
  }

  #indexLiteral({ structType, depth, fields }: GoStructLiteral): void {
    if (!this.#includesFile(structType.file)) return;
    let type: GoType | undefined = this.#resolver.resolveType(structType);
    for (let level = 0; level < depth && type; level += 1) type = this.#resolver.findElementType(type);
    const struct = type && this.#resolver.findStruct(type);
    if (!struct) return;
    this.#literalCounts.set(struct.structId, (this.#literalCounts.get(struct.structId) ?? 0) + 1);
    fields.forEach(({ name, value }, position) => {
      const field = name ?? struct.fields[position]?.name;
      if (field) append(this.#storedValues, toFieldKey(struct.structId, field), value);
    });
  }
}

export function findFunctionDeclaration(entity: GoEntity): GoFunction | GoMethod | undefined {
  return entity.kind === "function" || entity.kind === "method" ? entity.declaration : undefined;
}

/** The parameter a value reads, unless the function also gives it another value. */
export function findParameter(project: GoProject, valueId: GoValueId): GoParameterValue | undefined {
  const value = project.flow.values[valueId];
  const [only, ...others] = value?.kind === "variable" ? value.assigned : [valueId];
  const source = only === undefined || others.length > 0 ? undefined : project.flow.values[only];
  return source?.kind === "parameter" ? source : undefined;
}

export function append<K, V>(lists: Map<K, V[]>, key: K, entry: V): void {
  const list = lists.get(key);
  if (list) list.push(entry);
  else lists.set(key, [entry]);
}

function findOnlyObject(valueIds: readonly GoValueId[]): GoValueId | undefined {
  return findOnly([...new Set(valueIds)].filter((valueId) => valueId !== NIL_VALUE));
}

function findOnly(valueIds: readonly GoValueId[]): GoValueId | undefined {
  const only = valueIds.length === 1 ? valueIds[0] : undefined;
  return only === UNKNOWN_VALUE || only === NIL_VALUE ? undefined : only;
}

function toPackageKey(packageId: string, name: string): string {
  return `package\0${packageId}\0${name}`;
}

function toFieldKey(structId: string, field: string): string {
  return `field\0${structId}\0${field}`;
}

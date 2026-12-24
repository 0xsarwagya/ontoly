import { isTestFile } from "@0xsarwagya/ontoly-core";
import {
  AWAIT_STEP,
  CALL_STEP,
  NONE_ROOT,
  SUBSCRIPT_STEP,
  type PythonBinding,
  type PythonClass,
  type PythonExpression,
  type PythonFunction,
  type PythonInstanceAttribute,
  type PythonMethod,
  type PythonMutation,
  type PythonProject,
  type PythonReference,
  type PythonScope,
} from "@0xsarwagya/ontoly-python";
import { locationKey, PythonNameResolver, type Location } from "./resolution";

export type PythonCallable = PythonFunction | PythonMethod;

export type PythonType =
  | { readonly kind: "module"; readonly file: string }
  | { readonly kind: "class" | "instance"; readonly cls: PythonClass }
  | { readonly kind: "callable"; readonly callable: PythonCallable; readonly receiver?: PythonClass | undefined }
  | { readonly kind: "awaitable"; readonly result: TypeCandidates };

/** Every repository type a value may have; incomplete when it may also be something else. */
export interface TypeCandidates {
  readonly types: readonly PythonType[];
  readonly isComplete: boolean;
}

export interface EvaluationContext {
  readonly scope: PythonScope;
  readonly receiver?: PythonClass | undefined;
}

export type ClassMember =
  | { readonly kind: "method"; readonly method: PythonMethod }
  | { readonly kind: "attribute"; readonly candidates: TypeCandidates };

const UNKNOWN: TypeCandidates = { types: [], isComplete: false };
const NONE: TypeCandidates = { types: [], isComplete: true };

const RECEIVER_KINDS: ReadonlyMap<string, "instance" | "class"> = new Map([["self", "instance"], ["cls", "class"]]);
// What needs more steps than this is unknown, so generated code cannot exhaust the stack.
const MAX_TEXT_DEPTH = 8;
const MAX_TEXT_LENGTH = 2_000;
const MAX_INFERENCE_DEPTH = 100;
const MAX_ANNOTATION_LENGTH = 1_000;
const RECEIVER_ROOT = "self";
const PROPERTY_DECORATORS = new Set(["property", "cached_property", "functools.cached_property"]);
const IDENTIFIER = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const CLASS_OBJECT = /^(?:type|Type|typing\.Type)\[([^]+)\]$/;
const PROPERTY_REDEFINITION = /\.(?:setter|deleter|getter)$/;
// Decorators after which a call still returns what the function returns.
const TRANSPARENT_DECORATORS = new Set([
  ...PROPERTY_DECORATORS,
  "staticmethod", "classmethod", "abstractmethod", "abc.abstractmethod", "override", "typing.override", "final",
  "cache", "lru_cache", "functools.cache", "functools.lru_cache",
]);

export interface PythonTypeAnalysis {
  readonly names: PythonNameResolver;
  readonly types: PythonTypeInference;
}

const analyses = new WeakMap<PythonProject, PythonTypeAnalysis>();

/** One shared analysis per project, because inference reuses what it already worked out. */
export function analyzeTypes(project: PythonProject): PythonTypeAnalysis {
  const known = analyses.get(project);
  if (known) return known;
  const names = new PythonNameResolver(project);
  const analysis = { names, types: new PythonTypeInference(project, names) };
  analyses.set(project, analysis);
  return analysis;
}

/** Infers the repository class, function or module an expression stands for, from annotations and assignments. */
export class PythonTypeInference {
  private readonly scopes: ReadonlyMap<string, PythonScope>;
  private readonly moduleScopes: ReadonlyMap<string, PythonScope>;
  private readonly bindings: ReadonlyMap<string, readonly PythonBinding[]>;
  private readonly attributes: ReadonlyMap<string, readonly PythonInstanceAttribute[]>;
  private readonly definitions: ReadonlyMap<string, readonly PythonCallable[]>;
  private readonly classesById: ReadonlyMap<string, PythonClass>;
  private readonly methodClassIds: ReadonlyMap<string, string>;
  private readonly inferred = new Map<string, TypeCandidates>();
  private readonly texts = new Map<PythonBinding, string | undefined>();
  private mutatedMembers: ReadonlySet<string> = new Set();
  private inferenceDepth = 0;

  constructor(project: PythonProject, private readonly names: PythonNameResolver) {
    this.scopes = new Map(project.scopes.map((scope) => [scope.id, scope]));
    this.moduleScopes = new Map(project.scopes
      .filter((scope) => scope.parentId === undefined)
      .map((scope) => [scope.file, scope]));
    this.bindings = groupBy(project.bindings, (binding) => locationKey(binding.scopeId, binding.name));
    this.attributes = groupBy(project.instanceAttributes, (item) => locationKey(item.classId, item.name));
    this.definitions = groupBy<PythonCallable>(
      [...project.functions, ...project.methods],
      (item) => locationKey(item.file, item.name),
    );
    this.classesById = new Map(project.classes.map((cls) => [cls.id, cls]));
    this.methodClassIds = new Map(project.methods.map((method) => [method.id, method.classId]));
    this.mutatedMembers = this.collectMutatedMembers(project.mutations);
    // Types inferred while collecting did not know the mutated members yet.
    this.inferred.clear();
  }

  contextOf(scopeId: string): EvaluationContext | undefined {
    const scope = this.scopes.get(scopeId);
    const receiver = this.classesById.get(this.methodClassIds.get(scope?.ownerId ?? "") ?? "");
    return scope && { scope, receiver };
  }

  evaluate(reference: PythonReference, context: EvaluationContext): TypeCandidates {
    const { candidates, path } = this.evaluateRoot(reference, context);
    return path.reduce((current, step) => this.applyStep(current, step), candidates);
  }

  /** The method or attribute `name` reaches on a class; undefined when it is missing or a base may supply it. */
  findMember(cls: PythonClass, name: string, receiver: PythonClass = cls): ClassMember | undefined {
    for (const ancestor of this.names.linearizeAncestors(cls)) {
      if (!ancestor) return undefined;
      const method = this.definitions.get(locationKey(ancestor.file, `${ancestor.name}.${name}`))?.[0];
      if (method) return { kind: "method", method: method as PythonMethod };
      const assigned = this.attributes.get(locationKey(ancestor.id, name));
      if (assigned) return { kind: "attribute", candidates: this.attributeType(ancestor, assigned, receiver) };
    }
    return undefined;
  }

  /** The bindings of the variable a reference such as `router` or `users.router` names; none when it names no variable. */
  resolveVariable({ root, path }: PythonReference, scope: PythonScope): readonly PythonBinding[] {
    const member = path.at(-1);
    if (member === undefined) {
      return this.findLocalBindings(scope, root) ?? this.moduleBindings(this.names.locate(scope.file, root));
    }
    const { types, isComplete } = this.evaluate({ root, path: path.slice(0, -1) }, { scope });
    const [owner] = types;
    if (!isComplete || types.length !== 1 || owner?.kind !== "module") return [];
    return this.moduleBindings(this.names.locateMember(owner.file, member));
  }

  /** Whether code assigns to `variable.member`. */
  isMemberReassigned([binding]: readonly PythonBinding[], member: string): boolean {
    return binding !== undefined && this.mutatedMembers.has(memberKey(binding, member));
  }

  /** The text an expression always has: literals and variables that are assigned one literal. */
  resolveText(expression: PythonExpression | undefined, scope: PythonScope, depth = 0): string | undefined {
    if (!expression || depth > MAX_TEXT_DEPTH) return undefined;
    let text = "";
    for (const part of expression) {
      const partText = typeof part === "string" ? part : this.variableText(part, scope, depth);
      if (partText === undefined || text.length + partText.length > MAX_TEXT_LENGTH) return undefined;
      text += partText;
    }
    return text;
  }

  private variableText(reference: PythonReference, scope: PythonScope, depth: number): string | undefined {
    const [binding, ...others] = this.resolveVariable(reference, scope);
    if (!binding || binding.isParameter || others.length > 0 || this.isReassignedFromOutside(binding)) return undefined;
    if (!this.texts.has(binding)) {
      this.texts.set(binding, undefined);
      this.texts.set(binding, this.resolveText(binding.value, this.scopeOf(binding), depth + 1));
    }
    return this.texts.get(binding);
  }

  // `settings.PREFIX = value` in another module.
  private isReassignedFromOutside(binding: PythonBinding): boolean {
    return this.mutatedMembers.has(locationKey(binding.scopeId, binding.name));
  }

  /** Whether the first member of `variable.member` is assigned to anywhere, such as `client.send = stub`. */
  isReplacedMember({ root, path: [member] }: PythonReference, scope: PythonScope): boolean {
    return member !== undefined && this.isMemberReassigned(this.resolveVariable({ root, path: [] }, scope), member);
  }

  // What a test assigns to the application's variables does not change the application.
  private collectMutatedMembers(mutations: readonly PythonMutation[]): ReadonlySet<string> {
    return new Set(mutations.flatMap(({ scopeId, target: { root, path } }) => {
      const scope = this.scopes.get(scopeId);
      const member = path.at(-1);
      if (!scope || member === undefined || root === RECEIVER_ROOT) return [];
      const findChanged = (reference: PythonReference) => this.resolveVariable(reference, scope)
        .find((binding) => !isTestFile(scope.file) || isTestFile(this.scopeOf(binding).file));
      const owner = findChanged({ root, path: path.slice(0, -1) });
      const moduleMember = findChanged({ root, path });
      return [
        ...owner ? [memberKey(owner, member)] : [],
        ...moduleMember ? [locationKey(moduleMember.scopeId, moduleMember.name)] : [],
      ];
    }));
  }

  evaluateClass(reference: PythonReference, scope: PythonScope): PythonClass | undefined {
    const { types: [type, ...others], isComplete } = this.evaluate(reference, { scope });
    return isComplete && others.length === 0 && type?.kind === "class" ? type.cls : undefined;
  }

  evaluateCallable(reference: PythonReference, scope: PythonScope): PythonCallable | undefined {
    const { types: [type, ...others], isComplete } = this.evaluate(reference, { scope });
    return isComplete && others.length === 0 && type?.kind === "callable" ? type.callable : undefined;
  }

  repositoryAncestors(cls: PythonClass): readonly PythonClass[] {
    return this.names.linearizeAncestors(cls).filter((ancestor) => ancestor !== undefined);
  }

  private moduleBindings(location: Location | undefined): readonly PythonBinding[] {
    const scope = this.moduleScopes.get(location?.file ?? "");
    return scope && location?.name ? this.bindings.get(locationKey(scope.id, location.name)) ?? [] : [];
  }

  scopeOf(binding: PythonBinding): PythonScope {
    const scope = this.scopes.get(binding.scopeId);
    if (!scope) throw new Error(`Python binding "${binding.name}" names an unknown scope.`);
    return scope;
  }

  private findLocalBindings(scope: PythonScope, name: string): readonly PythonBinding[] | undefined {
    for (let current: PythonScope | undefined = scope; current?.parentId; current = this.scopes.get(current.parentId)) {
      const bindings = this.bindings.get(locationKey(current.id, name));
      if (bindings) return bindings;
    }
    return undefined;
  }

  private evaluateRoot(
    { root, path }: PythonReference,
    context: EvaluationContext,
  ): { readonly candidates: TypeCandidates; readonly path: readonly string[] } {
    if (root === NONE_ROOT) return { candidates: path.length === 0 ? NONE : UNKNOWN, path: [] };
    if (this.isReplacedMember({ root, path }, context.scope)) return { candidates: UNKNOWN, path: [] };
    const local = this.findLocalBindings(context.scope, root);
    const receiverKind = RECEIVER_KINDS.get(root);
    const receiver = receiverKind && context.receiver ? certain({ kind: receiverKind, cls: context.receiver }) : undefined;
    if (local) {
      const bound = this.bindingsType(local, context.receiver);
      // `self = None` ends a method without changing what the calls before it reach.
      return { candidates: receiver && isOnlyNone(bound) ? receiver : bound, path };
    }
    if (receiver) return { candidates: receiver, path };
    const importedSteps = this.countImportedSteps(root, path, context.scope.file);
    const location = this.names.locate(context.scope.file, [root, ...path.slice(0, importedSteps)].join("."));
    return { candidates: this.locationType(location), path: path.slice(importedSteps) };
  }

  // `import package.module` binds the dotted name, so its attributes belong to the name.
  private countImportedSteps(root: string, path: readonly string[], file: string): number {
    const firstOperation = path.findIndex((step) => !IDENTIFIER.test(step));
    for (let count = firstOperation < 0 ? path.length : firstOperation; count > 0; count--) {
      const location = this.names.locate(file, [root, ...path.slice(0, count)].join("."));
      if (location && location.name === undefined) return count;
    }
    return 0;
  }

  private applyStep(candidates: TypeCandidates, step: string): TypeCandidates {
    if (candidates.types.length === 0) return UNKNOWN;
    const results = merge(candidates.types.map((type) => this.applyStepToType(type, step)));
    return { types: results.types, isComplete: results.isComplete && candidates.isComplete };
  }

  private applyStepToType(type: PythonType, step: string): TypeCandidates {
    switch (step) {
      case CALL_STEP:
        return this.callType(type);
      case AWAIT_STEP:
        return type.kind === "awaitable" ? type.result : UNKNOWN;
      case SUBSCRIPT_STEP:
        return type.kind === "class" ? certain(type) : UNKNOWN;
      default:
        return this.memberType(type, step);
    }
  }

  private callType(type: PythonType): TypeCandidates {
    if (type.kind === "class") return certain({ kind: "instance", cls: type.cls });
    if (type.kind !== "callable") return UNKNOWN;
    const result = this.returnType(type.callable, type.receiver);
    return type.callable.async ? certain({ kind: "awaitable", result }) : result;
  }

  private memberType(type: PythonType, name: string): TypeCandidates {
    if (type.kind === "module") return this.locationType(this.names.locateMember(type.file, name));
    if (type.kind !== "class" && type.kind !== "instance") return UNKNOWN;
    const member = this.findMember(type.cls, name);
    if (member?.kind !== "method") return member?.candidates ?? UNKNOWN;
    const isProperty = member.method.decorators.some((decorator) => PROPERTY_DECORATORS.has(decorator.name));
    if (!isProperty) return certain({ kind: "callable", callable: member.method, receiver: type.cls });
    return type.kind === "instance" ? this.returnType(member.method, type.cls) : UNKNOWN;
  }

  private locationType(location: Location | undefined): TypeCandidates {
    if (!location) return UNKNOWN;
    if (location.name === undefined) return certain({ kind: "module", file: location.file });
    const cls = this.names.findClass(location);
    if (cls) return certain({ kind: "class", cls });
    const callable = this.definitions.get(locationKey(location.file, location.name))?.[0];
    return callable ? certain({ kind: "callable", callable }) : this.bindingsType(this.moduleBindings(location));
  }

  private bindingsType(bindings: readonly PythonBinding[], receiver?: PythonClass): TypeCandidates {
    const [first] = bindings;
    if (!first) return UNKNOWN;
    const scope = this.scopeOf(first);
    return this.inferOnce([scope.id, first.name, receiver?.id], () =>
      merge(bindings.map((binding) => this.assignedType(binding, { scope, receiver }))));
  }

  private attributeType(
    cls: PythonClass,
    assigned: readonly PythonInstanceAttribute[],
    receiver: PythonClass,
  ): TypeCandidates {
    const moduleScope = this.moduleScopes.get(cls.file);
    if (!moduleScope) return UNKNOWN;
    return this.inferOnce([cls.id, assigned[0]?.name, receiver.id], () => {
      const candidates = assigned.map((attribute) => ({
        ...this.assignedType(attribute, { scope: this.scopes.get(attribute.scopeId ?? "") ?? moduleScope, receiver }),
        isDeclared: attribute.annotation !== undefined,
      }));
      const declared = candidates.filter((item) => item.isDeclared);
      // A declared attribute holds its declared type; an assigned value of another known class contradicts it.
      return { types: merge(candidates).types, isComplete: merge(declared.length > 0 ? declared : candidates).isComplete };
    });
  }

  // An annotation holds for the value assigned with it, not for what the name is bound to elsewhere.
  private assignedType(binding: PythonBinding | PythonInstanceAttribute, context: EvaluationContext): TypeCandidates {
    const { annotation, value } = binding;
    if ("isParameter" in binding && binding.isParameter) return this.parameterType(binding, context);
    const valueType = this.expressionType(value, context);
    if (annotation === undefined) return valueType;
    const annotated = this.annotationType(annotation, context);
    return { types: merge([annotated, valueType]).types, isComplete: annotated.isComplete };
  }

  // A default is only one of the values an unannotated parameter may have.
  private parameterType({ annotation, value }: PythonBinding, { scope, receiver }: EvaluationContext): TypeCandidates {
    const context = { scope: this.definingScope(scope), receiver };
    if (annotation !== undefined) return this.annotationType(annotation, context);
    return { types: this.expressionType(value, context).types, isComplete: false };
  }

  // Annotations and defaults are evaluated around the function, not in its body.
  private definingScope(scope: PythonScope): PythonScope {
    return this.scopes.get(scope.classScopeId ?? scope.parentId ?? "") ?? scope;
  }

  private expressionType(expression: PythonExpression | undefined, context: EvaluationContext): TypeCandidates {
    const [reference] = expression ?? [];
    const isReference = expression?.length === 1 && typeof reference === "object";
    return isReference ? this.evaluate(reference, context) : UNKNOWN;
  }

  private returnType(callable: PythonCallable, receiver: PythonClass | undefined): TypeCandidates {
    const definitions = this.definitions.get(locationKey(callable.file, callable.name)) ?? [];
    const readable = definitions.filter((item) =>
      !item.decorators.some((decorator) => PROPERTY_REDEFINITION.test(decorator.name)));
    const [definition] = readable;
    const isTransparent = definition?.decorators.every((decorator) => TRANSPARENT_DECORATORS.has(decorator.name));
    if (!definition || readable.length > 1 || !isTransparent) return UNKNOWN;
    const scope = this.scopes.get(definition.scopeId ?? "");
    if (!scope) return UNKNOWN;
    if (definition.returnAnnotation !== undefined) {
      return this.annotationType(definition.returnAnnotation, { scope: this.definingScope(scope), receiver });
    }
    return this.inferOnce([scope.id, CALL_STEP, receiver?.id], () =>
      merge((definition.returnValues ?? []).map((value) => this.expressionType(value, { scope, receiver }))));
  }

  // `type[T]` is the class `T` itself.
  // `T`, `"T"`, `T | None`, `Optional[T]`, `Annotated[T, ...]` and `T[Args]` are instances of the class `T`.
  private annotationType(annotation: string, { scope, receiver }: EvaluationContext): TypeCandidates {
    const members = splitAnnotation(annotation).filter((member) => member !== NONE_ROOT);
    return merge(members.map((member) => {
      if (receiver && /^(?:typing\.)?Self$/.test(member)) return certain({ kind: "instance", cls: receiver });
      const classObject = CLASS_OBJECT.exec(member)?.[1];
      if (classObject) return asClassObject(this.annotationType(classObject, { scope, receiver }));
      const className = /^([A-Za-z_][\w.]*)(?:\[[^]*\])?$/.exec(member)?.[1];
      if (!className || this.isShadowed(className.split(".")[0] ?? "", scope)) return UNKNOWN;
      const cls = this.names.findClass(this.names.locateDotted(scope.file, className));
      return cls ? certain({ kind: "instance", cls }) : UNKNOWN;
    }));
  }

  // A function or class body may bind the name of a module-level class to something else.
  private isShadowed(name: string, scope: PythonScope): boolean {
    const isInClassBody = this.bindings.has(locationKey(scope.classScopeId ?? "", name));
    return isInClassBody || this.findLocalBindings(scope, name) !== undefined;
  }

  // A value defined through itself is unknown while it is being inferred.
  private inferOnce(keyParts: readonly (string | undefined)[], infer: () => TypeCandidates): TypeCandidates {
    const key = keyParts.join("\0");
    const known = this.inferred.get(key);
    if (known) return known;
    if (this.inferenceDepth >= MAX_INFERENCE_DEPTH) return UNKNOWN;
    this.inferred.set(key, UNKNOWN);
    this.inferenceDepth++;
    const candidates = infer();
    this.inferenceDepth--;
    this.inferred.set(key, candidates);
    return candidates;
  }
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

function memberKey(binding: PythonBinding, member: string): string {
  return `${locationKey(binding.scopeId, binding.name)}\0${member}`;
}

function certain(type: PythonType): TypeCandidates {
  return { types: [type], isComplete: true };
}

function isOnlyNone({ types, isComplete }: TypeCandidates): boolean {
  return isComplete && types.length === 0;
}

function asClassObject({ types, isComplete }: TypeCandidates): TypeCandidates {
  return { types: types.map((type) => type.kind === "instance" ? { kind: "class", cls: type.cls } : type), isComplete };
}

function merge(candidates: readonly TypeCandidates[]): TypeCandidates {
  const types = new Map(candidates.flatMap((item) => item.types).map((type) => [typeKey(type), type]));
  return { types: [...types.values()], isComplete: candidates.every((item) => item.isComplete) };
}

function typeKey(type: PythonType): string {
  switch (type.kind) {
    case "module":
      return `module\0${type.file}`;
    case "callable":
      return `callable\0${type.callable.id}`;
    case "awaitable":
      return `awaitable\0${type.result.isComplete}\0${type.result.types.map(typeKey).join("\0")}`;
    default:
      return `${type.kind}\0${type.cls.id}`;
  }
}

function splitAnnotation(annotation: string): readonly string[] {
  const expression = annotation.trim();
  if (expression.length > MAX_ANNOTATION_LENGTH) return [expression];
  const quoted = /^(["'])([^"']+)\1$/.exec(expression);
  if (quoted?.[2]) return splitAnnotation(quoted[2]);
  const wrapped = /^(?:typing\.)?(Optional|Union|Annotated|ClassVar|Final)\[([^]+)\]$/.exec(expression);
  if (wrapped?.[2]) {
    const wrappedMembers = splitTopLevel(wrapped[2], ",");
    const members = wrapped[1] === "Annotated" ? wrappedMembers.slice(0, 1) : wrappedMembers;
    return members.flatMap(splitAnnotation);
  }
  const members = splitTopLevel(expression, "|");
  return members.length > 1 ? members.flatMap(splitAnnotation) : [expression];
}

function splitTopLevel(expression: string, separator: string): readonly string[] {
  const members = [""];
  let depth = 0;
  for (const character of expression) {
    if (character === "[" || character === "(") depth++;
    if (character === "]" || character === ")") depth--;
    if (character === separator && depth === 0) members.push("");
    else members[members.length - 1] += character;
  }
  return members.map((member) => member.trim()).filter((member) => member !== "");
}

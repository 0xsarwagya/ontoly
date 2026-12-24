import { posix } from "node:path";
import { compareCodeUnits, type CallResolution } from "@0xsarwagya/ontoly-core";
import type {
  PythonCall,
  PythonClass,
  PythonImport,
  PythonInstanceAttribute,
  PythonProject,
} from "@0xsarwagya/ontoly-python";

const MAX_REEXPORT_HOPS = 8;
const WILDCARD_IMPORT = "*";
const CLASS_RECEIVERS = new Set(["self", "cls"]);

// A module (name undefined) or a top-level name declared in a source file.
interface Location {
  readonly file: string;
  readonly name?: string | undefined;
}

type ImportBinding = readonly [localName: string, location: Location];

interface AttributeBindings {
  readonly cls: PythonClass;
  readonly bindings: readonly PythonInstanceAttribute[];
}

export class PythonNameResolver {
  private readonly fileIds: ReadonlyMap<string, string>;
  private readonly roots: readonly string[];
  private readonly classIds: ReadonlyMap<string, string>;
  private readonly classesById: ReadonlyMap<string, PythonClass>;
  private readonly callableIds: ReadonlyMap<string, string>;
  private readonly methodClassIds: ReadonlyMap<string, string>;
  private readonly instanceAttributes: ReadonlyMap<string, readonly PythonInstanceAttribute[]>;
  private readonly bindings: ReadonlyMap<string, Location>;
  private readonly callableNames: ReadonlySet<string>;
  private readonly externalNames: ReadonlySet<string>;
  private readonly importedNames: ReadonlySet<string>;

  constructor(project: PythonProject) {
    this.fileIds = new Map(project.files.map((file) => [file.file, file.id]));
    this.roots = sourceRoots(new Set(this.fileIds.keys()));
    this.classIds = idsByLocation(project.classes);
    this.classesById = new Map(project.classes.map((cls) => [cls.id, cls]));
    this.callableIds = idsByLocation([...project.functions, ...project.methods]);
    this.methodClassIds = new Map(project.methods.map((method) => [method.id, method.classId]));
    this.instanceAttributes = groupBindingsByAttribute(project.instanceAttributes);
    const bindings = project.imports.flatMap((imp) =>
      this.importBindings(imp).map(([name, location]) => [locationKey(imp.file, name), location] as const));
    this.bindings = unambiguousBindings(bindings);
    this.callableNames = new Set([...project.functions, ...project.methods].map((callable) => unqualifiedName(callable.name)));
    this.importedNames = new Set(project.imports.flatMap(boundNameKeys));
    const modulePaths = listModulePathSuffixes(this.fileIds.keys());
    const repositoryNames = new Set([
      ...bindings.map(([key]) => key),
      ...project.imports.filter((imp) => mayImportRepository(imp, modulePaths)).flatMap(boundNameKeys),
    ]);
    this.externalNames = new Set([...this.importedNames].filter((key) => !repositoryNames.has(key)));
  }

  // Script ids of the in-repository modules an import loads; empty for third-party modules.
  importedFileIds(imp: PythonImport): readonly string[] {
    const files = new Set(this.importBindings(imp).map(([, location]) => location.file));
    return [...files].map((file) => this.fileIds.get(file)!);
  }

  callTargetId(call: PythonCall): string | undefined {
    const [receiver = "", ...attributePath] = call.receiverName?.split(".") ?? [];
    if (call.methodName && CLASS_RECEIVERS.has(receiver)) {
      const receiverClassId = attributePath.reduce<string | undefined>(
        (classId, attribute) => classId && this.resolveAttributeClassId(classId, attribute),
        this.methodClassIds.get(call.ownerId),
      );
      return receiverClassId && this.findMethodId(receiverClassId, call.methodName);
    }
    return call.calleeName ? this.idAt(this.callableIds, this.locateDotted(call.file, call.calleeName)) : undefined;
  }

  classifyCall(call: PythonCall): CallResolution | undefined {
    if (this.callTargetId(call)) return "resolved";
    if (this.isRepositoryCall(call)) return "unresolved";
    return this.mayCallRepository(call) ? "possible" : undefined;
  }

  // A declared name called on a value of unknown type, or bound by an import that does not resolve to one module.
  private mayCallRepository(call: PythonCall): boolean {
    if (!call.calleeName || !this.callableNames.has(unqualifiedName(call.calleeName))) return false;
    const root = /^\(*([\p{ID_Start}_]\p{ID_Continue}*)(?!\p{ID_Continue}*["'])/u.exec(call.calleeName)?.[1];
    if (!root || this.externalNames.has(locationKey(call.file, root))) return false;
    return call.methodName !== undefined
      || this.importedNames.has(locationKey(call.file, root))
      || this.importsRepositoryWildcard(call.file);
  }

  private importsRepositoryWildcard(file: string): boolean {
    const key = locationKey(file, WILDCARD_IMPORT);
    return this.importedNames.has(key) && !this.externalNames.has(key);
  }

  // True when the callee is reached through `self`/`cls` or named from the repository, so a missing edge is a gap.
  isRepositoryCall(call: PythonCall): boolean {
    if (this.callTargetId(call)) return true;
    const [receiver = "", ...attributePath] = call.receiverName?.split(".") ?? [];
    if (call.methodName && CLASS_RECEIVERS.has(receiver)) {
      return this.reachesRepositoryClass(this.methodClassIds.get(call.ownerId), attributePath, call.methodName);
    }
    return call.calleeName !== undefined && this.namesRepositoryCallable(call.file, call.calleeName);
  }

  baseClassId(cls: PythonClass, base: string): string | undefined {
    const baseId = this.idAt(this.classIds, this.locateDotted(cls.file, base));
    // `class User(User):` extends an imported User, which the local declaration shadows here.
    return baseId === cls.id ? undefined : baseId;
  }

  private findMethodId(classId: string, methodName: string): string | undefined {
    for (const cls of this.walkLinearAncestry(classId)) {
      const methodId = this.callableIds.get(locationKey(cls.file, `${cls.name}.${methodName}`));
      if (methodId) return methodId;
    }
    return undefined;
  }

  // Each attribute in `self.a.b.m()` must name a repository class; the method then is not inherited from outside.
  private reachesRepositoryClass(
    classId: string | undefined,
    attributePath: readonly string[],
    methodName: string,
  ): boolean {
    let receiverClassId = classId;
    for (const attribute of attributePath) {
      if (!receiverClassId || !this.attributeNamesRepositoryClass(receiverClassId, attribute)) return false;
      receiverClassId = this.resolveAttributeClassId(receiverClassId, attribute);
      if (!receiverClassId) return true;
    }
    if (!receiverClassId) return false;
    // `self._clock()` calls whatever the attribute holds, which is in the repository only when it names a class there.
    if (this.attributeBindings(receiverClassId, methodName)) {
      return this.attributeNamesRepositoryClass(receiverClassId, methodName);
    }
    return !this.inheritsFromOutsideRepository(receiverClassId);
  }

  // `f()`, `module.f()` or `Class.m()` whose name or qualifier is in the repository; `Class()` creates, not calls.
  private namesRepositoryCallable(file: string, calleeName: string): boolean {
    const target = this.locateDotted(file, calleeName);
    if (target?.name !== undefined && this.classIds.has(locationKey(target.file, target.name))) return false;
    const dot = calleeName.lastIndexOf(".");
    if (dot < 0) return target?.name !== undefined;
    const owner = this.locateDotted(file, calleeName.slice(0, dot));
    return owner !== undefined && (owner.name === undefined || this.classIds.has(locationKey(owner.file, owner.name)));
  }

  // Annotations decide an attribute's class; without one, every assigned value must name the same class.
  private resolveAttributeClassId(classId: string, attribute: string): string | undefined {
    const assigned = this.attributeBindings(classId, attribute);
    if (!assigned) return undefined;
    const annotated = assigned.bindings.filter((binding) => binding.annotation !== undefined);
    const typeExpressions = annotated.length > 0
      ? annotated.map((binding) => binding.annotation)
      : assigned.bindings.map((binding) => binding.valueType);
    const candidateClassIds = new Set(typeExpressions.map((typeExpression) =>
      typeExpression && this.resolveTypeClassId(assigned.cls.file, typeExpression)));
    return candidateClassIds.size === 1 ? [...candidateClassIds][0] : undefined;
  }

  private attributeNamesRepositoryClass(classId: string, attribute: string): boolean {
    const assigned = this.attributeBindings(classId, attribute);
    if (!assigned) return false;
    return assigned.bindings.some((binding) => [binding.annotation, binding.valueType].some((typeExpression) =>
      typeExpression !== undefined && this.resolveTypeClassId(assigned.cls.file, typeExpression) !== undefined));
  }

  // The bindings of the nearest class in the linear ancestry that assigns the attribute.
  private attributeBindings(classId: string, attribute: string): AttributeBindings | undefined {
    for (const cls of this.walkLinearAncestry(classId)) {
      const bindings = this.instanceAttributes.get(formatAttributeKey(cls.id, attribute));
      if (bindings) return { cls, bindings };
    }
    return undefined;
  }

  // A base outside the repository may supply the method.
  private inheritsFromOutsideRepository(classId: string, visited = new Set<string>()): boolean {
    const cls = this.classesById.get(classId);
    if (!cls || visited.has(classId)) return false;
    visited.add(classId);
    return cls.bases.some((base) => {
      const baseId = this.baseClassId(cls, base);
      return baseId === undefined || this.inheritsFromOutsideRepository(baseId, visited);
    });
  }

  private resolveTypeClassId(file: string, typeExpression: string): string | undefined {
    const className = parseAnnotatedClassName(typeExpression);
    return className ? this.idAt(this.classIds, this.locateDotted(file, className)) : undefined;
  }

  // The class and its ancestors while each has exactly one base, so the method resolution order is that chain.
  private *walkLinearAncestry(classId: string): Generator<PythonClass> {
    const visited = new Set<string>();
    let cls = this.classesById.get(classId);
    while (cls && !visited.has(cls.id)) {
      visited.add(cls.id);
      yield cls;
      const baseId = cls.bases.length === 1 ? this.baseClassId(cls, cls.bases[0]!) : undefined;
      cls = baseId ? this.classesById.get(baseId) : undefined;
    }
  }

  private importBindings(imp: PythonImport): readonly ImportBinding[] {
    const moduleFile = this.moduleFile(imp, imp.module);
    if (imp.form === "import") {
      return moduleFile ? imp.names.map((name) => [name.alias ?? name.name, { file: moduleFile }]) : [];
    }
    return imp.names.flatMap((name): ImportBinding[] => {
      const submoduleFile = this.moduleFile(imp, joinModule(imp.module, name.name));
      const location = submoduleFile ? { file: submoduleFile } : moduleFile && { file: moduleFile, name: name.name };
      return location ? [[name.alias ?? name.name, location]] : [];
    });
  }

  private moduleFile(imp: PythonImport, dottedModule: string): string | undefined {
    const modulePath = dottedModule.replaceAll(".", "/");
    if (imp.relative) {
      return this.findModule(posix.join(packageDirectory(imp), modulePath));
    }
    const matches = this.roots.flatMap((root) => {
      const file = this.findModule(posix.join(root, modulePath));
      return file ? [{ root, file }] : [];
    });
    const fromOwnRoot = matches.find((match) => isWithin(imp.file, match.root));
    return fromOwnRoot?.file ?? (matches.length === 1 ? matches[0]!.file : undefined);
  }

  // A package directory wins over a same-named module file, as in CPython's path finder.
  private findModule(path: string): string | undefined {
    return [posix.join(path, "__init__.py"), `${path}.py`].find((file) => this.fileIds.has(file));
  }

  // Resolves `name` or `owner.member` (module attribute or class member) to its declaration.
  private locateDotted(file: string, dotted: string): Location | undefined {
    const dot = dotted.lastIndexOf(".");
    if (dot < 0) return this.locate(file, dotted);
    const owner = this.locate(file, dotted.slice(0, dot));
    const member = dotted.slice(dot + 1);
    if (!owner) return undefined;
    return owner.name === undefined
      ? this.locate(owner.file, member)
      : { file: owner.file, name: `${owner.name}.${member}` };
  }

  // Follows imports, including package re-exports, to the file that declares `name`.
  private locate(file: string, name: string, hops = 0): Location | undefined {
    const key = locationKey(file, name);
    if (this.classIds.has(key) || this.callableIds.has(key)) return { file, name };
    const imported = this.bindings.get(key);
    if (imported?.name === undefined || hops === MAX_REEXPORT_HOPS) return imported;
    return this.locate(imported.file, imported.name, hops + 1);
  }

  private idAt(ids: ReadonlyMap<string, string>, location: Location | undefined): string | undefined {
    return location?.name === undefined ? undefined : ids.get(locationKey(location.file, location.name));
  }
}

function unqualifiedName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

// `import a.b` binds `a`.
function boundNameKeys(imp: PythonImport): readonly string[] {
  return imp.names.map((name) => locationKey(imp.file, name.alias ?? name.name.split(".")[0]!));
}

// `src/shop/billing.py` can be imported as `billing`, `shop.billing` or `src.shop.billing`, depending on sys.path.
function listModulePathSuffixes(files: Iterable<string>): ReadonlySet<string> {
  const suffixes = new Set<string>();
  for (const file of files) {
    const segments = file.replace(/(\/__init__)?\.pyi?$/, "").split("/");
    for (let end = segments.length; end > 0; end -= 1) {
      for (let start = 0; start < end; start += 1) suffixes.add(segments.slice(start, end).join("."));
    }
  }
  return suffixes;
}

function mayImportRepository(imp: PythonImport, modulePaths: ReadonlySet<string>): boolean {
  return imp.relative || modulePaths.has(imp.module);
}

function locationKey(file: string, name: string): string {
  return `${file}\0${name}`;
}

function formatAttributeKey(classId: string, attribute: string): string {
  return `${classId}\0${attribute}`;
}

function groupBindingsByAttribute(
  attributes: readonly PythonInstanceAttribute[],
): ReadonlyMap<string, readonly PythonInstanceAttribute[]> {
  const bindings = new Map<string, PythonInstanceAttribute[]>();
  for (const attribute of attributes) {
    const key = formatAttributeKey(attribute.classId, attribute.name);
    const group = bindings.get(key);
    if (group) group.push(attribute);
    else bindings.set(key, [attribute]);
  }
  return bindings;
}

// `T`, `"T"`, `Optional[T]`, `T | None`, `Union[T, None]` and `T[Args]` name the class `T`; other types name none.
function parseAnnotatedClassName(typeExpression: string): string | undefined {
  const expression = typeExpression.trim();
  const quoted = /^(["'])(.+)\1$/.exec(expression);
  if (quoted) return parseAnnotatedClassName(quoted[2]!);
  const members = splitNonNoneMembers(expression);
  if (members.length !== 1) return undefined;
  if (members[0] !== expression) return parseAnnotatedClassName(members[0]!);
  return /^([A-Za-z_][\w.]*)(?:\[.*\])?$/.exec(expression)?.[1];
}

function splitNonNoneMembers(expression: string): string[] {
  const optional = /^(?:typing\.)?Optional\[(.+)\]$/.exec(expression);
  if (optional) return [optional[1]!];
  const union = /^(?:typing\.)?Union\[(.+)\]$/.exec(expression);
  const members = union ? union[1]!.split(",") : expression.split("|");
  return members.map((member) => member.trim()).filter((member) => member !== "None");
}

function idsByLocation(
  declarations: readonly { readonly id: string; readonly file: string; readonly name: string }[],
): ReadonlyMap<string, string> {
  return new Map(declarations.map((declaration) => [locationKey(declaration.file, declaration.name), declaration.id]));
}

// A name bound to different targets (e.g. try/except import fallbacks) resolves to neither.
function unambiguousBindings(entries: readonly (readonly [string, Location])[]): ReadonlyMap<string, Location> {
  const bindings = new Map<string, Location>();
  const ambiguous = new Set<string>();
  for (const [key, location] of entries) {
    const bound = bindings.get(key);
    if (bound && (bound.file !== location.file || bound.name !== location.name)) ambiguous.add(key);
    bindings.set(key, location);
  }
  for (const key of ambiguous) bindings.delete(key);
  return bindings;
}

// The repository root plus each directory that holds a top-level package (e.g. `src`), deepest first.
function sourceRoots(files: ReadonlySet<string>): readonly string[] {
  const roots = new Set(["."]);
  for (const file of files) {
    if (posix.basename(file) !== "__init__.py") continue;
    const parent = posix.dirname(posix.dirname(file));
    if (!files.has(posix.join(parent, "__init__.py"))) roots.add(parent);
  }
  return [...roots].sort((a, b) => depth(b) - depth(a) || compareCodeUnits(a, b));
}

function depth(directory: string): number {
  return directory === "." ? 0 : directory.split("/").length;
}

function isWithin(file: string, directory: string): boolean {
  return directory === "." || file.startsWith(`${directory}/`);
}

function packageDirectory(imp: PythonImport): string {
  const parentHops = Array.from({ length: imp.relativeLevel - 1 }, () => "..");
  return posix.join(posix.dirname(imp.file), ...parentHops);
}

function joinModule(module: string, name: string): string {
  return module ? `${module}.${name}` : name;
}

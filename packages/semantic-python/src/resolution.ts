import { posix } from "node:path";
import { compareCodeUnits } from "@0xsarwagya/ontoly-core";
import type {
  PythonCall,
  PythonClass,
  PythonImport,
  PythonProject,
} from "@0xsarwagya/ontoly-python";

const WILDCARD_IMPORT = "*";
const MAX_SEARCHED_MODULES = 1_000;

// Bases that supply no methods or attributes a subclass could call.
const INERT_BASES = new Set(["object", "ABC", "abc.ABC", "Generic", "typing.Generic", "Protocol", "typing.Protocol"]);

// A module (name undefined) or a top-level name declared in a source file.
export interface Location {
  readonly file: string;
  readonly name?: string | undefined;
}

// `from package import name` reads the package's own `name` first, then its submodule.
interface ImportedLocation extends Location {
  readonly packageFile?: string | undefined;
}

type ImportBinding = readonly [localName: string, location: ImportedLocation];

// A class in method resolution order; undefined stands for a base outside the repository.
type Ancestor = PythonClass | undefined;

/** Finds the file and declaration a module-level name or import stands for. */
export class PythonNameResolver {
  private readonly fileIds: ReadonlyMap<string, string>;
  private readonly roots: readonly string[];
  private readonly classes: ReadonlyMap<string, PythonClass>;
  private readonly callableKeys: ReadonlySet<string>;
  private readonly variableKeys: ReadonlySet<string>;
  private readonly importedKeys: ReadonlySet<string>;
  private readonly bindings: ReadonlyMap<string, ImportedLocation>;
  private readonly wildcardImports: ReadonlyMap<string, readonly (string | undefined)[]>;
  private readonly exportedNames: ReadonlyMap<string, ReadonlySet<string>>;
  private readonly ancestors = new Map<string, readonly Ancestor[]>();
  private readonly locations = new Map<string, Location | undefined>();

  constructor(project: PythonProject) {
    this.fileIds = new Map(project.files.map((file) => [file.file, file.id]));
    this.roots = sourceRoots(new Set(this.fileIds.keys()));
    this.classes = new Map(project.classes.map((cls) => [locationKey(cls.file, cls.name), cls]));
    this.callableKeys = new Set([...project.functions, ...project.methods].map((item) => locationKey(item.file, item.name)));
    this.variableKeys = new Set(project.variables.map((variable) => locationKey(variable.file, variable.name)));
    this.importedKeys = new Set(project.imports.flatMap((imp) =>
      imp.names.map((name) => locationKey(imp.file, name.alias ?? name.name))));
    this.bindings = unambiguousBindings(project.imports.flatMap((imp) =>
      this.importBindings(imp).map(([name, location]) => [locationKey(imp.file, name), location] as const),
    ));
    this.wildcardImports = this.groupWildcardImports(project.imports);
    this.exportedNames = readExportedNames(project);
  }

  // Script ids of the in-repository modules an import loads; empty for third-party modules.
  importedFileIds(imp: PythonImport): readonly string[] {
    const files = new Set(this.importBindings(imp).map(([, location]) => location.file));
    return [...files].flatMap((file) => this.fileIds.get(file) ?? []);
  }

  /** Where the repository declares or passes on a name that this import binds; undefined for third-party modules. */
  importedLocation(imp: PythonImport, name: string): Location | undefined {
    const binding = this.importBindings(imp).find(([localName]) => localName === name);
    if (binding) return binding[1];
    const wildcardFile = imp.names.some((item) => item.name === WILDCARD_IMPORT) ? this.moduleFile(imp, imp.module) : undefined;
    return wildcardFile ? { file: wildcardFile, name } : undefined;
  }

  baseClassId(cls: PythonClass, base: string): string | undefined {
    return this.findBaseClass(cls, base)?.id;
  }

  findClass(location: Location | undefined): PythonClass | undefined {
    return location?.name === undefined ? undefined : this.classes.get(locationKey(location.file, location.name));
  }

  /** The class and its ancestors in method resolution order, up to the first base outside the repository. */
  linearizeAncestors(cls: PythonClass): readonly Ancestor[] {
    const parentsOfOpened = new Map<string, readonly Ancestor[]>();
    const pending = [cls];
    for (let current = pending.at(-1); current; current = pending.at(-1)) {
      const parents = parentsOfOpened.get(current.id);
      if (parents) {
        this.ancestors.set(current.id, [current, ...this.mergeParents(parents)]);
        parentsOfOpened.delete(current.id);
      }
      if (this.ancestors.has(current.id)) {
        pending.pop();
        continue;
      }
      // A class that inherits from itself has no certain order.
      this.ancestors.set(current.id, [current, undefined]);
      const foundParents = this.findParents(current);
      parentsOfOpened.set(current.id, foundParents);
      pending.push(...foundParents.flatMap((parent) => parent && !this.ancestors.has(parent.id) ? [parent] : []));
    }
    return this.ancestors.get(cls.id) ?? [cls, undefined];
  }

  private findParents(cls: PythonClass): readonly Ancestor[] {
    const bases = cls.bases
      .map((base) => ({ base, baseClass: this.findBaseClass(cls, base) }))
      .filter(({ base, baseClass }) => baseClass || !INERT_BASES.has(base))
      .map(({ baseClass }) => baseClass);
    return cls.hasComputedBase ? [undefined, ...bases] : bases;
  }

  private mergeParents(parents: readonly Ancestor[]): readonly Ancestor[] {
    const sequences = parents.map((parent) => parent ? this.ancestors.get(parent.id) ?? [undefined] : [undefined]);
    const [onlySequence] = sequences;
    return sequences.length === 1 && onlySequence ? onlySequence : mergeAncestors([...sequences, parents]);
  }

  /** Resolves `name` or `owner.member` (module attribute or class member) to its declaration. */
  locateDotted(file: string, dotted: string): Location | undefined {
    const dot = dotted.lastIndexOf(".");
    if (dot < 0) return this.locate(file, dotted);
    const owner = this.locate(file, dotted.slice(0, dot));
    const member = dotted.slice(dot + 1);
    if (!owner) return undefined;
    return owner.name === undefined
      ? this.locateMember(owner.file, member)
      : { file: owner.file, name: `${owner.name}.${member}` };
  }

  /** A name declared in or imported by a module, or a submodule of a package. */
  locateMember(moduleFile: string, member: string): Location | undefined {
    const location = this.locate(moduleFile, member);
    if (location || this.importedKeys.has(locationKey(moduleFile, member))) return location;
    const isPackage = posix.basename(moduleFile) === "__init__.py";
    const submodule = isPackage ? this.findModule(posix.join(posix.dirname(moduleFile), member)) : undefined;
    return submodule ? { file: submodule } : undefined;
  }

  /** Follows imports, including package and wildcard re-exports, to the file that declares `name`. */
  locate(file: string, name: string): Location | undefined {
    const key = locationKey(file, name);
    if (!this.locations.has(key)) this.locations.set(key, this.search(file, name, new Set()));
    return this.locations.get(key);
  }

  private search(file: string, name: string, visited: Set<string>): Location | undefined {
    const key = locationKey(file, name);
    if (this.classes.has(key) || this.callableKeys.has(key)) return { file, name };
    if (visited.has(key) || visited.size >= MAX_SEARCHED_MODULES) return undefined;
    visited.add(key);
    if (this.importedKeys.has(key)) {
      const imported = this.bindings.get(key);
      return imported && this.followImport(imported, visited);
    }
    return this.variableKeys.has(key) ? { file, name } : this.searchWildcardImports(file, name, visited);
  }

  private followImport(imported: ImportedLocation, visited: Set<string>): Location | undefined {
    if (imported.name !== undefined) return this.search(imported.file, imported.name, visited);
    const module = { file: imported.file };
    if (!imported.packageFile) return module;
    return this.search(imported.packageFile, submoduleName(imported.file), visited) ?? module;
  }

  // A name that two wildcard imports, or one from outside the repository, could supply resolves to neither.
  private searchWildcardImports(file: string, name: string, visited: Set<string>): Location | undefined {
    const modules = this.wildcardImports.get(file) ?? [];
    if (modules.includes(undefined)) return undefined;
    const matches = new Map(modules
      .filter((module) => module !== undefined)
      .filter((module) => this.isExported(module, name))
      .map((module) => this.search(module, name, visited))
      .filter((location) => location !== undefined)
      .map((location) => [locationKey(location.file, location.name ?? ""), location]));
    return matches.size === 1 ? [...matches.values()][0] : undefined;
  }

  private isExported(moduleFile: string, name: string): boolean {
    return this.exportedNames.get(moduleFile)?.has(name) ?? !name.startsWith("_");
  }

  private groupWildcardImports(imports: readonly PythonImport[]): ReadonlyMap<string, readonly (string | undefined)[]> {
    const modulesByFile = new Map<string, (string | undefined)[]>();
    for (const imp of imports) {
      if (!imp.names.some((name) => name.name === WILDCARD_IMPORT)) continue;
      modulesByFile.set(imp.file, [...modulesByFile.get(imp.file) ?? [], this.moduleFile(imp, imp.module)]);
    }
    return modulesByFile;
  }

  private findBaseClass(cls: PythonClass, base: string): PythonClass | undefined {
    const baseClass = this.findClass(this.locateDotted(cls.file, base));
    // `class User(User):` extends an imported User, which the local declaration shadows here.
    return baseClass?.id === cls.id ? undefined : baseClass;
  }

  private importBindings(imp: PythonImport): readonly ImportBinding[] {
    const moduleFile = this.moduleFile(imp, imp.module);
    if (imp.form === "import") {
      return moduleFile ? imp.names.map((name) => [name.alias ?? name.name, { file: moduleFile }]) : [];
    }
    return imp.names.flatMap((name): ImportBinding[] => {
      const submoduleFile = this.moduleFile(imp, joinModule(imp.module, name.name));
      const location = submoduleFile
        ? { file: submoduleFile, packageFile: moduleFile }
        : moduleFile && { file: moduleFile, name: name.name };
      return location ? [[name.alias ?? name.name, location]] : [];
    });
  }

  private moduleFile(imp: PythonImport, dottedModule: string): string | undefined {
    const modulePath = dottedModule.replaceAll(".", "/");
    if (imp.relative) {
      return this.findModule(posix.join(packageDirectory(imp), modulePath));
    }
    const [match, ...others] = this.moduleMatches(modulePath, imp.file);
    return others.length === 0 ? match : undefined;
  }

  // The file under the importer's own source root, or else every root that has the module.
  private moduleMatches(modulePath: string, importer: string): readonly string[] {
    const matches = this.roots.flatMap((root) => {
      const file = this.findModule(posix.join(root, modulePath));
      return file ? [{ root, file }] : [];
    });
    const fromOwnRoot = matches.find((match) => isWithin(importer, match.root));
    return fromOwnRoot ? [fromOwnRoot.file] : matches.map((match) => match.file);
  }

  // A package directory wins over a same-named module file, as in CPython's path finder.
  private findModule(path: string): string | undefined {
    return [posix.join(path, "__init__.py"), `${path}.py`].find((file) => this.fileIds.has(file));
  }
}

export function locationKey(file: string, name: string): string {
  return `${file}\0${name}`;
}

// C3 linearization, cut at the first base outside the repository because its own methods are unknown.
function mergeAncestors(sequences: readonly (readonly Ancestor[])[]): readonly Ancestor[] {
  const merged: Ancestor[] = [];
  let pending = sequences.filter((sequence) => sequence.length > 0);
  while (pending.length > 0) {
    const next = pending.map((sequence) => sequence[0])
      .find((head) => head === undefined || !pending.some((sequence) => sequence.indexOf(head, 1) > 0));
    merged.push(next);
    if (next === undefined) return merged;
    pending = pending
      .map((sequence) => sequence[0] === next ? sequence.slice(1) : sequence)
      .filter((sequence) => sequence.length > 0);
  }
  return merged;
}

/** The words in a literal list, tuple or set of strings; undefined for any other expression. */
export function readStringList(expression: string): readonly string[] | undefined {
  const text = expression.replace(/#[^\n]*/g, "").trim();
  if (!["[]", "()", "{}"].includes(`${text.at(0)}${text.at(-1)}`)) return undefined;
  const elements = text.slice(1, -1).split(",").map((element) => element.trim());
  if (elements.at(-1) === "") elements.pop();
  const words = elements.map((element) => /^(["'])(\w+)\1$/.exec(element)?.[2]);
  return words.every((word) => word !== undefined) ? words : undefined;
}

// Names in a literal `__all__`; a computed one exports nothing that is certain.
function readExportedNames(project: PythonProject): ReadonlyMap<string, ReadonlySet<string>> {
  const exportedNames = new Map<string, ReadonlySet<string>>();
  for (const assignment of project.assignments) {
    if (assignment.target !== "__all__") continue;
    const { valueExpression = "" } = assignment;
    const isReassigned = exportedNames.has(assignment.file);
    const names = isReassigned ? [] : readStringList(valueExpression) ?? [];
    exportedNames.set(assignment.file, new Set(names));
  }
  return exportedNames;
}

// A name bound to different targets (e.g. try/except import fallbacks) resolves to neither.
function unambiguousBindings(
  entries: readonly (readonly [string, ImportedLocation])[],
): ReadonlyMap<string, ImportedLocation> {
  const bindings = new Map<string, ImportedLocation>();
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

// `tasks/purge.py` and `purge/__init__.py` are both the submodule `purge`.
function submoduleName(file: string): string {
  const name = posix.basename(file, ".py");
  return name === "__init__" ? posix.basename(posix.dirname(file)) : name;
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

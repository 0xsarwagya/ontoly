import { posix } from "node:path";
import type {
  GoFunction,
  GoImport,
  GoInterface,
  GoMethod,
  GoModule,
  GoPackageValue,
  GoProject,
  GoStruct,
  GoTypeAlias,
  GoTypeReference,
} from "@0xsarwagya/ontoly-go";

export type GoTypeDeclaration =
  | { readonly kind: "struct"; readonly declaration: GoStruct }
  | { readonly kind: "interface"; readonly declaration: GoInterface }
  | { readonly kind: "definition"; readonly declaration: GoTypeAlias };

export type GoDeclaration =
  | { readonly kind: "function"; readonly file: string; readonly declaration: GoFunction }
  /** Several when each build tag has its own declaration of the type. */
  | { readonly kind: "type"; readonly file: string; readonly variants: readonly GoTypeDeclaration[] }
  | {
    readonly kind: "value";
    readonly file: string;
    readonly type?: GoTypeReference | undefined;
    readonly initial?: GoPackageValue | undefined;
  }
  /** A function or value declared more than once, for example under different build tags. */
  | { readonly kind: "ambiguous"; readonly file: string };

/** One Go package: the files of a directory that share a package name. */
export interface GoPackage {
  readonly id: string;
  readonly directory: string;
  readonly name: string;
  readonly declarations: ReadonlyMap<string, GoDeclaration>;
  readonly methodsByType: ReadonlyMap<string, ReadonlyMap<string, readonly GoMethod[]>>;
}

export type GoImportTarget =
  | { readonly kind: "package"; readonly package: GoPackage }
  /** Inside a module of the repository, but no single package was found there. */
  | { readonly kind: "missing" }
  | { readonly kind: "external"; readonly path: string };

interface MutableGoPackage extends GoPackage {
  readonly declarations: Map<string, GoDeclaration>;
  readonly methodsByType: Map<string, Map<string, GoMethod[]>>;
}

/** Finds the packages of a project and what each file's imports name. */
export class GoPackageIndex {
  readonly #packageIdByFile: ReadonlyMap<string, string>;
  readonly #packages = new Map<string, MutableGoPackage>();
  readonly #packagesByDirectory = new Map<string, GoPackage[]>();
  readonly #modules: readonly GoModule[];
  readonly #importsByFile = new Map<string, Map<string, GoImportTarget>>();
  readonly #dotImportsByFile = new Map<string, GoImportTarget[]>();

  constructor(project: GoProject) {
    this.#modules = project.modules;
    this.#packageIdByFile = new Map(project.files.map((file) =>
      [file.file, `${posix.dirname(file.file)}\0${file.packageName}`]));
    this.#addPackages(project);
    this.#addDeclarations(project);
    for (const method of project.methods) this.#addMethod(method);
    for (const imported of project.imports) this.#addImport(imported);
  }

  findPackage(file: string): GoPackage | undefined {
    return this.#packages.get(this.#packageIdByFile.get(file) ?? "");
  }

  findImport(file: string, name: string): GoImportTarget | undefined {
    return this.#importsByFile.get(file)?.get(name);
  }

  listDotImports(file: string): readonly GoImportTarget[] {
    return this.#dotImportsByFile.get(file) ?? [];
  }

  /** A name another package exports. Tests of a package also see what its test files declare. */
  findExported(target: GoPackage, name: string, importingFile: string): GoDeclaration | undefined {
    const declared = target.declarations.get(name);
    const isHidden = declared !== undefined
      && isTestFile(declared.file)
      && posix.dirname(importingFile) !== target.directory;
    return isHidden ? undefined : declared;
  }

  #addPackages(project: GoProject): void {
    for (const file of project.files) {
      const id = this.#packageIdByFile.get(file.file) ?? "";
      if (this.#packages.has(id)) continue;
      const directory = posix.dirname(file.file);
      const added = { id, directory, name: file.packageName, declarations: new Map(), methodsByType: new Map() };
      this.#packages.set(id, added);
      this.#packagesByDirectory.set(directory, [...(this.#packagesByDirectory.get(directory) ?? []), added]);
    }
  }

  #addDeclarations(project: GoProject): void {
    const initialValues = new Map(project.flow.packageValues.map((value) => [`${value.file}\0${value.name}`, value]));

    for (const declaration of project.functions) {
      this.#declare(declaration.name, { kind: "function", file: declaration.file, declaration });
    }
    for (const declaration of project.structs) this.#declareType({ kind: "struct", declaration });
    for (const declaration of project.interfaces) this.#declareType({ kind: "interface", declaration });
    for (const declaration of project.typeAliases) this.#declareType({ kind: "definition", declaration });
    for (const { name, file, type } of [...project.constants, ...project.variables]) {
      this.#declare(name, {
        kind: "value",
        file,
        type: type === undefined ? undefined : { text: type, file, localTypes: [] },
        initial: initialValues.get(`${file}\0${name}`),
      });
    }
  }

  #declareType(declaration: GoTypeDeclaration): void {
    const { name, file } = declaration.declaration;
    const declared = this.#findDeclarations(file)?.get(name);
    if (declared?.kind === "type") {
      this.#findDeclarations(file)?.set(name, { ...declared, variants: [...declared.variants, declaration] });
    } else {
      this.#declare(name, { kind: "type", file, variants: [declaration] });
    }
  }

  #declare(name: string, declaration: GoDeclaration): void {
    const declarations = this.#findDeclarations(declaration.file);
    const isRepeated = declarations?.has(name) ?? false;
    declarations?.set(name, isRepeated ? { kind: "ambiguous", file: declaration.file } : declaration);
  }

  #findDeclarations(file: string): Map<string, GoDeclaration> | undefined {
    return this.#packages.get(this.#packageIdByFile.get(file) ?? "")?.declarations;
  }

  #addMethod(method: GoMethod): void {
    const methodsByType = this.#packages.get(this.#packageIdByFile.get(method.file) ?? "")?.methodsByType;
    const methods = methodsByType?.get(method.receiverType) ?? new Map<string, GoMethod[]>();
    const name = method.name.slice(method.name.lastIndexOf(".") + 1);
    methods.set(name, [...(methods.get(name) ?? []), method]);
    methodsByType?.set(method.receiverType, methods);
  }

  #addImport(imported: GoImport): void {
    if (imported.sideEffect) return;
    const target = this.#resolveImport(imported);
    if (imported.dot) {
      this.#dotImportsByFile.set(imported.file, [...this.listDotImports(imported.file), target]);
      return;
    }
    const names = this.#importsByFile.get(imported.file) ?? new Map<string, GoImportTarget>();
    names.set(imported.alias ?? defaultImportName(imported.path, target), target);
    this.#importsByFile.set(imported.file, names);
  }

  #resolveImport(imported: GoImport): GoImportTarget {
    const module = this.#findModule(imported);
    if (module === "external") return { kind: "external", path: imported.path };
    if (module === "ambiguous") return { kind: "missing" };
    const directory = posix.join(module.directory, imported.path.slice(module.path.length));
    const importable = findImportablePackage(this.#packagesByDirectory.get(directory) ?? []);
    return importable ? { kind: "package", package: importable } : { kind: "missing" };
  }

  // The longest module path wins. Two modules with one path are told apart by which holds the importing file.
  #findModule(imported: GoImport): GoModule | "external" | "ambiguous" {
    const containing = this.#modules.filter((module) => isWithinPath(imported.path, module.path));
    const longestPath = Math.max(...containing.map((module) => module.path.length));
    const candidates = containing.filter((module) => module.path.length === longestPath);
    if (candidates.length === 0) return "external";
    const around = candidates.filter((module) => module.directory === "." || isWithinPath(imported.file, module.directory));
    const narrowest = around.sort((left, right) => right.directory.length - left.directory.length)[0];
    return (candidates.length === 1 ? candidates[0] : narrowest) ?? "ambiguous";
  }
}

export function isTestFile(file: string): boolean {
  return file.endsWith("_test.go");
}

// A directory can also hold its external tests and `package main` files left out by a build tag.
function findImportablePackage(packages: readonly GoPackage[]): GoPackage | undefined {
  const importable = packages.filter((candidate) => !candidate.name.endsWith("_test") && candidate.name !== "main");
  return importable.length === 1 ? importable[0] : undefined;
}

function isWithinPath(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

// The last path segment is only a guess for packages outside the repository.
function defaultImportName(path: string, target: GoImportTarget): string {
  if (target.kind === "package") return target.package.name;
  const segments = path.split("/");
  const last = segments.at(-1) ?? path;
  const isMajorVersion = segments.length > 1 && /^v\d+$/.test(last);
  return (isMajorVersion ? segments.at(-2) ?? last : last).replace(/\.v\d+$/, "");
}
